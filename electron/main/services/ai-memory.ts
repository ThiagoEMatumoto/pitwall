import { constants } from 'node:fs'
import { open, realpath } from 'node:fs/promises'
import { request } from 'node:http'
import { isAbsolute, join, resolve } from 'node:path'
import { app, ipcMain } from 'electron'
import { z } from 'zod'
import type { MemoryHit, MemoryResult } from '../../../shared/ai-memory'
import { scrubHistory } from './baton/local-briefing'
import { createSecretRedactor } from './custom-env'
import { getDb } from './db'
import { resolveRepoPath } from './repo-path'

const scopeName = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}$/)
const project = z.strictObject({
  path: z.string().refine(isAbsolute),
  workspace: scopeName,
  project: scopeName,
})
const config = z.strictObject({
  enabled: z.literal(true),
  port: z.number().int().min(1).max(65535),
  token: z.string().regex(/^[!-~]{16,512}$/),
  projects: z.array(project).min(1).max(100),
})
type Config = z.infer<typeof config>
type Scope = Pick<z.infer<typeof project>, 'workspace' | 'project'>

async function readConfig(): Promise<Config | undefined> {
  const file = await open(
    join(app.getPath('userData'), 'ai-memory.json'),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  )
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.size > 65536) return
    if (process.getuid && (stat.uid !== process.getuid() || stat.mode & 0o077)) return
    return config.parse(JSON.parse(await file.readFile('utf8')))
  } finally {
    await file.close()
  }
}

// HTTP stateless com duplo controle. O serviço deve exigir autenticação e anunciar
// a versão verificada antes de receber uma consulta. Sem proxy ou redirect.
function post(
  { port, token }: Config,
  body: string,
  signal: AbortSignal,
  anonymous = false,
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        agent: false,
        hostname: '127.0.0.1',
        port,
        method: 'POST',
        path: '/mcp',
        signal,
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          ...(anonymous ? {} : { Authorization: `Bearer ${token}` }),
        },
      },
      (res) => {
        res.on('error', reject)
        if (anonymous || res.statusCode !== 200 || res.headers['mcp-session-id']) {
          if (anonymous && res.statusCode === 401) resolve(null)
          else reject(new Error('MCP'))
          res.destroy()
          return
        }
        let bytes = 0
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => {
          bytes += chunk.length
          if (bytes > 128 * 1024) res.destroy(new Error('MCP'))
          else chunks.push(chunk)
        })
        res.on('end', () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
          } catch (error) {
            reject(error)
          }
        })
      },
    )
    req.on('error', reject)
    req.end(body)
  })
}

const protocolVersion = '2025-06-18'
const initialize = JSON.stringify({
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion, capabilities: {}, clientInfo: { name: 'pitwall', version: '1' } },
})
const server = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.literal(1),
  result: z.object({
    protocolVersion: z.literal(protocolVersion),
    serverInfo: z.object({ name: z.literal('ai-memory'), version: z.literal('3.7.5') }),
  }),
})
const response = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.literal(2),
  result: z.object({
    isError: z.literal(false),
    content: z.tuple([z.object({ type: z.literal('text'), text: z.string() })]),
  }),
})
const hit = z.object({
  path: z
    .string()
    .max(240)
    .regex(/^notes\/(?:[\p{L}\d_-]+\/)*[\p{L}\d_.-]+\.md$/u),
  snippet: z.string().min(1).max(1500),
  trust_class: z.literal('operator_authored'),
  workspace: scopeName.optional(),
  project: scopeName.optional(),
  scope: z.literal('project').optional(),
})

function safeTextFilter(token: string) {
  const redact = createSecretRedactor()
  return (text: string) =>
    !text.includes(token) && scrubHistory(redact(text)) === text && !/PRIVATE KEY/i.test(text)
}

async function lookup(
  cfg: Config,
  scope: Scope,
  query: string,
  safe: (text: string) => boolean,
): Promise<MemoryHit[]> {
  const signal = AbortSignal.timeout(4000)
  await post(cfg, initialize, signal, true)
  server.parse(await post(cfg, initialize, signal))
  // Em 3.7.5, scopes explícito exclui a união com _global e path_prefix
  // impede o fallback para observações brutas. Nunca use cwd ou sessão implícita.
  const call = JSON.stringify({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: {
      name: 'memory_query',
      arguments: { scopes: [scope], path_prefix: 'notes/', query, limit: 5 },
    },
  })
  const { result } = response.parse(await post(cfg, call, signal))
  const { hits } = z
    .object({ hits: z.array(z.unknown()).max(5) })
    .parse(JSON.parse(result.content[0].text))
  const selected: MemoryHit[] = []
  for (const raw of hits) {
    const { data } = hit.safeParse(raw)
    if (!data) continue
    // O servidor omite ambos os rótulos quando há um único projeto.
    if (
      (data.workspace !== undefined || data.project !== undefined) &&
      (data.workspace !== scope.workspace || data.project !== scope.project)
    )
      continue
    const snippet = data.snippet
      .replace(/<\/?mark>/g, '')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;|&#x27;/g, "'")
      .replace(/&amp;/g, '&')
      .replace(/\s+/g, ' ')
      .trim()
    const source = `${scope.workspace}/${scope.project}/${data.path}`
    if (!snippet || !safe(snippet) || !safe(source)) continue
    selected.push({ source, snippet: snippet.slice(0, 600) })
  }
  return selected
}

export async function queryMemory(sessionId: string, input: string): Promise<MemoryResult> {
  const cfg = await readConfig().catch(() => undefined)
  if (!cfg) return { status: 'disabled' }
  try {
    const safe = safeTextFilter(cfg.token)
    if (
      typeof sessionId !== 'string' ||
      typeof input !== 'string' ||
      !input.trim() ||
      input.length > 200 ||
      /[\r\n]/.test(input) ||
      !safe(input)
    )
      return { status: 'invalid' }
    const row = getDb()
      .prepare('SELECT r.path FROM sessions s JOIN repos r ON r.id = s.repo_id WHERE s.id = ?')
      .get(sessionId) as { path: string } | undefined
    if (!row?.path) return { status: 'unauthorized' }
    const repo = await realpath(resolveRepoPath(row.path))
    // Match the local bridge: each canonical path owns exactly one private scope.
    const paths = new Set(cfg.projects.map((entry) => resolve(entry.path)))
    const scopes = new Set(cfg.projects.map((entry) => entry.workspace + '/' + entry.project))
    const match = cfg.projects.find((entry) => entry.path === repo)
    if (!match || paths.size !== cfg.projects.length || scopes.size !== cfg.projects.length)
      return { status: 'unauthorized' }
    const { workspace, project } = match
    const hits = await lookup(cfg, { workspace, project }, input.trim(), safe)
    return { status: 'ok', hits, queriedAt: new Date().toISOString() }
  } catch {
    return { status: 'unavailable' }
  }
}

export function registerAiMemoryIpc(): void {
  ipcMain.handle('ai-memory:query', (_event, sessionId, query) => queryMemory(sessionId, query))
}

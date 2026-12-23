// @vitest-environment node
import { chmod, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { queryMemory } from './ai-memory'

let dir: string
vi.mock('electron', () => ({ app: { getPath: () => dir }, ipcMain: {} }))
vi.mock('./custom-env', () => ({
  createSecretRedactor: () => (s: string) => s.replace('local-secret', '[REDACTED]'),
}))
vi.mock('./db', () => ({
  getDb: () => ({
    prepare: () => ({ get: (id: string) => (id === 's1' ? { path: dir } : undefined) }),
  }),
}))

const token = 'fake-secret-0123456789'
const scope = { workspace: 'demo', project: 'app' }
const hello = {
  protocolVersion: '2025-06-18',
  serverInfo: { name: 'ai-memory', version: '3.7.5' },
}
const entry = {
  path: 'notes/a.md',
  snippet: '<mark>Olá</mark> &amp; mundo',
  trust_class: 'operator_authored',
}
const other = { ...entry, snippet: 'oculto' }
const reply = {
  isError: false,
  content: [
    {
      type: 'text',
      text: JSON.stringify({
        hits: [
          entry,
          { ...other, project: 'other', workspace: 'demo' },
          { ...other, scope: 'global' },
          { ...other, trust_class: 'model_generated' },
          { ...other, snippet: 'senha=12345' },
        ],
        global_scope_hits: [other],
        raw_hits: [other],
        global_hits: [other],
      }),
    },
  ],
}

const requests: { auth?: string; body: ReturnType<typeof JSON.parse> }[] = []
let port: number
let server: ReturnType<typeof createServer>
let anonymousAllowed: boolean
let version: string
let result: unknown

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'pitwall-memory-')))
  requests.length = 0
  anonymousAllowed = false
  version = hello.serverInfo.version
  result = reply
  server = createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = JSON.parse(raw)
    requests.push({ auth: req.headers.authorization, body })
    if (!req.headers.authorization && !anonymousAllowed) {
      res.writeHead(401).end()
      return
    }
    const data = body.id === 1 ? { ...hello, serverInfo: { ...hello.serverInfo, version } } : result
    res
      .writeHead(200, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: data }))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error()
  port = address.port
})

afterEach(async () => {
  server.close()
  await rm(dir, { recursive: true, force: true })
})

async function enable(overrides = {}) {
  await writeFile(
    join(dir, 'ai-memory.json'),
    JSON.stringify({
      enabled: true,
      token,
      port,
      projects: [{ ...scope, path: dir }],
      ...overrides,
    }),
    { mode: 0o600 },
  )
}

it('sem adesão explícita e repositório autorizado não acessa o serviço', async () => {
  expect(await queryMemory('s1', 'app')).toEqual({ status: 'disabled' })
  await enable({ enabled: false })
  expect(await queryMemory('s1', 'app')).toEqual({ status: 'disabled' })
  await enable({ projects: [{ ...scope, path: dir, project: '_global' }] })
  expect(await queryMemory('s1', 'app')).toEqual({ status: 'disabled' })
  await enable({ projects: [{ ...scope, path: join(dir, 'outro') }] })
  expect(await queryMemory('s1', 'app')).toEqual({ status: 'unauthorized' })
  await enable()
  expect(await queryMemory('s2', 'app')).toEqual({ status: 'unauthorized' })
  expect(await queryMemory('s1', 'Bearer segredo')).toEqual({ status: 'invalid' })
  expect(await queryMemory('s1', 'local-secret')).toEqual({ status: 'invalid' })
  if (process.getuid) {
    await chmod(join(dir, 'ai-memory.json'), 0o644)
    expect(await queryMemory('s1', 'app')).toEqual({ status: 'disabled' })
  }
  expect(requests).toHaveLength(0)
})

it('rejects ambiguous project mappings before querying memory', async () => {
  const local = { ...scope, path: dir }
  for (const other of [
    { ...scope, path: join(dir, 'other') },
    { ...local, project: 'another' },
    { ...local, path: dir + '/.', project: 'another' },
  ]) {
    await enable({ projects: [local, other] })
    expect(await queryMemory('s1', 'app')).toEqual({ status: 'unauthorized' })
  }
  expect(requests).toHaveLength(0)
})

it('exige autorização e versão compatível antes de enviar os termos', async () => {
  await enable()
  anonymousAllowed = true
  expect(await queryMemory('s1', 'privado')).toEqual({ status: 'unavailable' })
  expect(requests).toHaveLength(1)
  expect(requests[0].auth).toBeUndefined()
  anonymousAllowed = false
  version = '3.8.0'
  expect(await queryMemory('s1', 'privado')).toEqual({ status: 'unavailable' })
  expect(JSON.stringify(requests)).not.toContain('privado')
})

it('só chama memory_query no escopo fixado e filtra hits, segredos e procedência', async () => {
  await enable()
  expect(await queryMemory('s1', ' app ')).toEqual({
    status: 'ok',
    queriedAt: expect.any(String),
    hits: [{ source: 'demo/app/notes/a.md', snippet: 'Olá & mundo' }],
  })
  expect(requests.map(({ body }) => body.method)).toEqual([
    'initialize',
    'initialize',
    'tools/call',
  ])
  expect(requests[2].auth).toBe('Bearer ' + token)
  expect(requests[2].body.params).toEqual({
    name: 'memory_query',
    arguments: { scopes: [scope], path_prefix: 'notes/', query: 'app', limit: 5 },
  })
})

it('descarta caminhos suspeitos, credenciais e respostas malformadas sem expor o erro', async () => {
  await enable()
  const hits = [
    { ...entry, path: 'notes/../private.md' },
    { ...entry, snippet: token },
    { ...entry, path: 'sessions/raw.md' },
  ]
  result = { isError: false, content: [{ type: 'text', text: JSON.stringify({ hits }) }] }
  expect(await queryMemory('s1', 'app')).toMatchObject({ status: 'ok', hits: [] })
  result = { isError: true, content: [{ type: 'text', text: token }] }
  expect(await queryMemory('s1', 'app')).toEqual({ status: 'unavailable' })
  result = 'x'.repeat(130 * 1024)
  expect(await queryMemory('s1', 'app')).toEqual({ status: 'unavailable' })
})

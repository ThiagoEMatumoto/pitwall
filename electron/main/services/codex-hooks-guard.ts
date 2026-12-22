// Um commit ou push aceito sozinho roda os hooks do git FORA da sandbox do Codex. Uma
// sessão que pudesse editar o hook executaria código sem aprovação, por isso o aceite
// automático exige que os hooks em vigor sejam os da branch padrão.
//
// Aceito de propósito: o hook intacto que chama um script do package.json. A filha
// Claude já tem esse alcance.
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstat, readFile, readdir, realpath } from 'node:fs/promises'
import { basename, dirname, join, relative, sep } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)
const TIMEOUT_MS = 5000
const MAX_FILES = 200
const MAX_BYTES = 1024 * 1024
const UNSANDBOXED = 'Eles rodam fora da sandbox do Codex.'
const UNKNOWN = `Pitwall: não deu para conferir os hooks do git. ${UNSANDBOXED}`

export interface HookSetup {
  top: string
  common: string
  hooksDir: string
}

// Só comandos que leem config, refs e objetos: não tocam no índice (fsmonitor), não
// fazem diff (diff.external, textconv) e não buscam objeto na rede.
export async function git(cwd: string, env: NodeJS.ProcessEnv, ...args: string[]): Promise<string> {
  const { stdout } = await run('git', ['--no-pager', '-c', 'core.fsmonitor=false', ...args], {
    cwd,
    env: { ...env, GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' },
    timeout: TIMEOUT_MS,
    maxBuffer: MAX_BYTES,
  })
  return stdout.replace(/\n$/, '')
}

async function readSetup(cwd: string, env: NodeJS.ProcessEnv): Promise<HookSetup> {
  const absolute = ['rev-parse', '--path-format=absolute']
  const top = await git(cwd, env, ...absolute, '--show-toplevel')
  const common = await git(cwd, env, ...absolute, '--git-common-dir')
  // Da raiz: é contra ela que o git resolve um core.hooksPath relativo.
  const hooksDir = await git(top, env, ...absolute, '--git-path', 'hooks')
  return { top, common, hooksDir }
}

// Lida ao abrir a sessão, antes de qualquer turno. null = pasta sem git.
export function readHookSetup(cwd: string, env: NodeJS.ProcessEnv): Promise<HookSetup | null> {
  return readSetup(cwd, env).catch(() => null)
}

const inside = (path: string, root: string) => path === root || path.startsWith(root + sep)

async function realOrSame(path: string): Promise<string> {
  return realpath(path).catch(() => path)
}

async function mergeBase(top: string, env: NodeJS.ProcessEnv): Promise<string> {
  const refs = ['origin/HEAD', 'origin/main', 'origin/master'].map((ref) => `refs/remotes/${ref}`)
  for (const ref of [...refs, 'refs/heads/main', 'refs/heads/master']) {
    const base = await git(top, env, 'merge-base', 'HEAD', ref).catch(() => null)
    if (base) return base
  }
  throw new Error('no default branch')
}

async function listFiles(dir: string, found: string[] = []): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') return []
    throw err
  })
  for (const entry of entries) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) await listFiles(path, found)
    else if (entry.isFile()) found.push(path)
    // Um link pode trocar de alvo sem mudar aqui.
    else throw new Error('unexpected entry')
    if (found.length > MAX_FILES) throw new Error('too many files')
  }
  return found
}

async function readHook(path: string) {
  const info = await lstat(path)
  if (!info.isFile() || info.size > MAX_BYTES) throw new Error('unexpected file')
  return { mode: info.mode & 0o100 ? '100755' : '100644', content: await readFile(path) }
}

function blobId(content: Buffer, like: string): string {
  return createHash(like.length === 64 ? 'sha256' : 'sha1')
    .update(`blob ${content.length}\0`)
    .update(content)
    .digest('hex')
}

// Compara o disco com a árvore do merge-base, e não `git diff`/`status`: assim contam
// também o commitado, o não rastreado, o ignorado (.husky/_) e o que o índice esconde.
async function changedHook({ top, common, hooksDir }: HookSetup, env: NodeJS.ProcessEnv) {
  // .husky/_ é gerada e só chama os scripts da pasta-mãe.
  const dir = basename(hooksDir) === '_' ? dirname(hooksDir) : hooksDir
  const base = await mergeBase(top, env)
  const listed = await git(top, env, 'ls-tree', '-r', '-z', base, '--', relative(top, dir) || '.')
  const expected = new Map(
    listed
      .split('\0')
      .filter(Boolean)
      .map((line) => {
        const [meta, path] = line.split('\t')
        const [mode, , id] = meta.split(' ')
        return [path, { mode, id }] as const
      }),
  )
  const mainRoot = basename(common) === '.git' ? dirname(common) : null
  for (const path of await listFiles(dir)) {
    const name = relative(top, path)
    const hook = await readHook(path)
    const original = expected.get(name)
    expected.delete(name)
    if (original) {
      if (original.mode !== hook.mode || original.id !== blobId(hook.content, original.id))
        return name
      continue
    }
    // Gerado e fora do git: vale se for igual ao do checkout principal, onde a filha
    // não escreve.
    const copy =
      mainRoot && mainRoot !== top ? await readHook(join(mainRoot, name)).catch(() => null) : null
    if (!copy || copy.mode !== hook.mode || !copy.content.equals(hook.content)) return name
  }
  return expected.keys().next().value ?? null
}

// Pasta fora do worktree: a do checkout principal ou a que o usuário configurou para
// a máquina toda.
async function trustedOutside(setup: HookSetup, env: NodeJS.ProcessEnv): Promise<boolean> {
  if (basename(setup.common) === '.git' && inside(setup.hooksDir, dirname(setup.common))) return true
  const scope = await git(setup.top, env, 'config', '--show-scope', '--get', 'core.hooksPath')
  return /^(?:global|system)\t/.test(scope)
}

// Por que o commit/push precisa do humano; null = os hooks são os da branch padrão.
export async function hookRisk(
  start: HookSetup | null,
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<string | null> {
  try {
    if (!start) return UNKNOWN
    const now = await readSetup(cwd, env)
    // Outro repositório (submódulo, `git init` numa subpasta) tem os próprios hooks.
    if (now.top !== start.top || now.common !== start.common) return UNKNOWN
    if (now.hooksDir !== start.hooksDir) {
      return `Pitwall: a pasta de hooks do git (core.hooksPath) mudou nesta sessão. ${UNSANDBOXED}`
    }
    const real = await realOrSame(now.hooksDir)
    // A pasta do próprio .git: a sandbox não deixa editar.
    if (inside(real, await realOrSame(now.common))) return null
    const top = await realOrSame(now.top)
    if (!inside(real, top)) {
      const pointsOutside = !inside(now.hooksDir, now.top)
      return pointsOutside && (await trustedOutside(now, env)) ? null : UNKNOWN
    }
    if (real !== join(top, relative(now.top, now.hooksDir))) return UNKNOWN
    const changed = await changedHook(now, env)
    return changed ? `Pitwall: os hooks do git mudaram nesta pasta (${changed}). ${UNSANDBOXED}` : null
  } catch {
    return UNKNOWN
  }
}

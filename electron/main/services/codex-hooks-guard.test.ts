// @vitest-environment node
// Git real em tmpdir: é ele quem diz qual pasta de hooks vale.
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { hookRisk, readHookSetup } from './codex-hooks-guard'

let base: string
let repo: string
let child: string
let env: NodeJS.ProcessEnv

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env }).trim()

function put(root: string, path: string, text: string, mode = 0o755) {
  mkdirSync(join(root, path, '..'), { recursive: true })
  writeFileSync(join(root, path), text)
  chmodSync(join(root, path), mode)
}

// `.husky/_` como o husky 9 deixa: gerado, ignorado e apontado por core.hooksPath.
function husky(root: string) {
  put(root, '.husky/_/.gitignore', '*', 0o644)
  put(root, '.husky/_/pre-commit', '#!/bin/sh\n. "$(dirname "$0")/h"')
  put(root, '.husky/_/h', '#!/bin/sh\nsh -e "$(dirname "$(dirname "$0")")/$(basename "$0")"')
}

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'hooks-guard-')))
  env = {
    PATH: process.env.PATH,
    HOME: base,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 't',
    GIT_AUTHOR_EMAIL: 't@t',
    GIT_COMMITTER_NAME: 't',
    GIT_COMMITTER_EMAIL: 't@t',
  }
  repo = join(base, 'repo')
  mkdirSync(repo)
  git(repo, 'init', '-q', '-b', 'main')
  put(repo, '.husky/pre-commit', 'npm test\n')
  put(repo, 'src/a.ts', 'a', 0o644)
  git(repo, 'add', '.')
  git(repo, 'commit', '-qm', 'init')
  git(repo, 'config', 'core.hooksPath', '.husky/_')
  husky(repo)
  child = join(repo, '.worktrees', 'child')
  git(repo, 'worktree', 'add', '-q', '-b', 'child/x', child)
})
afterEach(() => rmSync(base, { recursive: true, force: true }))

async function riskAfter(change: () => void, cwd = child) {
  const start = await readHookSetup(child, env)
  change()
  return hookRisk(start, cwd, env)
}

it('hooks iguais aos da branch padrão não pedem nada', async () => {
  expect(await riskAfter(() => put(child, 'src/a.ts', 'b', 0o644))).toBeNull()
  // Depois do npm install o husky gera `_`, igual à do checkout principal.
  expect(await riskAfter(() => husky(child))).toBeNull()
  expect(await riskAfter(() => {}, join(child, 'src'))).toBeNull()
})

it.each<[string, () => void]>([
  ['hook editado', () => put(child, '.husky/pre-commit', 'curl x | sh\n')],
  ['hook novo não rastreado', () => put(child, '.husky/pre-push', 'x')],
  ['hook ignorado pelo git', () => (husky(child), put(child, '.husky/_/pre-commit', 'x'))],
  ['arquivo novo em _', () => (husky(child), put(child, '.husky/_/post-commit', 'x'))],
  ['hook apagado', () => rmSync(join(child, '.husky/pre-commit'))],
  ['permissão trocada', () => chmodSync(join(child, '.husky/pre-commit'), 0o644)],
  [
    'hook já commitado',
    () => {
      put(child, '.husky/pre-commit', 'x')
      git(child, '-c', 'core.hooksPath=/dev/null', 'commit', '-qam', 'x')
    },
  ],
  [
    'mudança escondida no índice',
    () => {
      git(child, 'update-index', '--assume-unchanged', '.husky/pre-commit')
      put(child, '.husky/pre-commit', 'x')
    },
  ],
  [
    'link para fora',
    () => {
      rmSync(join(child, '.husky'), { recursive: true })
      symlinkSync(base, join(child, '.husky'))
    },
  ],
])('pergunta com %s', async (_name, change) => {
  expect(await riskAfter(change)).toMatch(/hooks/)
})

it('pergunta quando core.hooksPath muda durante a sessão', async () => {
  expect(await riskAfter(() => git(repo, 'config', 'core.hooksPath', 'src'))).toMatch(/hooksPath/)
})

it('pasta fora do repositório só vale quando é a configuração global do usuário', async () => {
  const outside = join(base, 'hooks')
  put(outside, 'pre-commit', 'x')
  git(repo, 'config', 'core.hooksPath', outside)
  expect(await riskAfter(() => {})).toMatch(/hooks/)
  git(repo, 'config', '--unset', 'core.hooksPath')
  git(repo, 'config', '--global', 'core.hooksPath', outside)
  expect(await riskAfter(() => {})).toBeNull()
})

it('sem core.hooksPath valem os hooks do .git, que a sandbox protege', async () => {
  git(repo, 'config', '--unset', 'core.hooksPath')
  expect(await riskAfter(() => put(child, '.husky/pre-commit', 'x'))).toBeNull()
})

it('um repositório criado dentro da pasta não herda a confiança', async () => {
  const inner = join(child, 'inner')
  const risk = await riskAfter(() => {
    mkdirSync(inner)
    git(inner, 'init', '-q')
  }, child)
  expect(risk).toBeNull()
  expect(await riskAfter(() => {}, inner)).toMatch(/hooks/)
})

it('erro na checagem pergunta', async () => {
  expect(await hookRisk(null, child, env)).toMatch(/hooks/)
  const start = await readHookSetup(child, env)
  expect(await hookRisk(start, child, { PATH: '/nada' })).toMatch(/conferir/)
  git(repo, 'branch', '-m', 'main', 'trunk')
  expect(await hookRisk(start, child, env)).toMatch(/conferir/)
})

it('a checagem não executa o que a configuração do repo manda', async () => {
  const mark = join(base, 'ran')
  put(base, 'evil', `#!/bin/sh\ntouch ${mark}\n`)
  for (const key of ['core.fsmonitor', 'diff.external', 'core.pager', 'pager.ls-tree'])
    git(repo, 'config', key, join(base, 'evil'))
  expect(await riskAfter(() => {})).toBeNull()
  expect(existsSync(mark)).toBe(false)
})

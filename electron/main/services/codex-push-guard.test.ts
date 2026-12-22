// @vitest-environment node
// Git real, com um remoto em disco: quem diz para onde o push foi é ele.
import { execFileSync } from 'node:child_process'
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { pushRisk } from './codex-push-guard'

let base: string
let repo: string
let origin: string
let env: NodeJS.ProcessEnv

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env, stdio: 'pipe' }).trim()
const config = (key: string, value: string) => git(repo, 'config', key, value)
const branches = () => git(origin, 'for-each-ref', '--format=%(refname) %(objectname)')

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'push-guard-')))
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
  origin = join(base, 'origin.git')
  mkdirSync(repo)
  git(base, 'init', '-q', '--bare', '-b', 'main', origin)
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'init')
  git(repo, 'remote', 'add', 'origin', origin)
  git(repo, 'push', '-q', 'origin', 'main')
  // Como o worktree da filha nasce de origin/main: a branch pode rastreá-la.
  git(repo, 'checkout', '-q', '-b', 'child/x', '--track', 'origin/main')
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'x')
})
afterEach(() => rmSync(base, { recursive: true, force: true }))

const named = [{ branch: 'child/x', explicit: false }]
const explicit = [{ branch: 'child/x', explicit: true }]

it.each<[string, () => void]>([
  ['sem push.default', () => {}],
  ['push.default=simple', () => config('push.default', 'simple')],
  ['push.default=current', () => config('push.default', 'current')],
])('%s: o nome simples vai para a mesma branch', async (_name, change) => {
  change()
  expect(await pushRisk(named, repo, env)).toBeNull()
  const main = git(origin, 'rev-parse', 'main')
  git(repo, 'push', '-q', '-u', 'origin', 'child/x')
  expect(git(origin, 'rev-parse', 'main')).toBe(main)
  expect(git(origin, 'rev-parse', 'child/x')).toBe(git(repo, 'rev-parse', 'HEAD'))
})

it.each<[string, () => void]>([
  ['push.default=upstream', () => config('push.default', 'upstream')],
  ['push.default=tracking', () => config('push.default', 'tracking')],
  ['remote.origin.push', () => config('remote.origin.push', 'refs/heads/child/x:refs/heads/main')],
])('%s leva o nome simples para main: pergunta, e x:x segue aceito', async (_name, change) => {
  change()
  expect(await pushRisk(named, repo, env)).toMatch(/mesma branch/)
  const before = branches()
  git(repo, 'push', '-q', 'origin', 'child/x')
  expect(branches()).not.toBe(before)
  expect(git(origin, 'rev-parse', 'main')).toBe(git(repo, 'rev-parse', 'HEAD'))

  expect(await pushRisk(explicit, repo, env)).toBeNull()
  git(repo, 'push', '-q', 'origin', 'child/x:child/x')
  expect(git(origin, 'rev-parse', 'child/x')).toBe(git(repo, 'rev-parse', 'HEAD'))
})

it.each<[string, () => void]>([
  ['push.default desconhecido', () => config('push.default', 'matching')],
  ['push.default global', () => git(repo, 'config', '--global', 'push.default', 'upstream')],
])('pergunta no nome simples com %s', async (_name, change) => {
  change()
  expect(await pushRisk(named, repo, env)).toMatch(/mesma branch/)
  expect(await pushRisk(explicit, repo, env)).toBeNull()
})

it.each<[string, () => void]>([
  ['pushurl', () => config('remote.origin.pushurl', '/outro.git')],
  ['pushInsteadOf', () => config(`url./outro.git.pushInsteadOf`, origin)],
  ['duas urls', () => void git(repo, 'config', '--add', 'remote.origin.url', '/outro.git')],
  ['push.followTags', () => config('push.followTags', 'true')],
  ['push.followTags sem valor', () => appendFileSync(join(repo, '.git/config'), '[push]\n\tfollowTags\n')],
  ['push.recurseSubmodules', () => config('push.recurseSubmodules', 'on-demand')],
  ['submodule.recurse', () => config('submodule.recurse', 'true')],
  ['mirror', () => config('remote.origin.mirror', 'true')],
  ['origin removido', () => void git(repo, 'remote', 'remove', 'origin')],
  ['branch que aponta para main', () => void git(repo, 'symbolic-ref', 'refs/heads/child/x', 'refs/heads/main')],
  ['pasta sem git', () => rmSync(join(repo, '.git'), { recursive: true })],
])('pergunta sempre com %s', async (_name, change) => {
  change()
  expect(await pushRisk(named, repo, env)).toMatch(/mesma branch/)
  expect(await pushRisk(explicit, repo, env)).toMatch(/mesma branch/)
})

it('push.followTags desligado não atrapalha', async () => {
  config('push.followTags', 'false')
  expect(await pushRisk(named, repo, env)).toBeNull()
})

it('pergunta quando a branch não existe, e não confere nada sem push', async () => {
  expect(await pushRisk([{ branch: 'child/y', explicit: true }], repo, env)).toMatch(/mesma branch/)
  expect(await pushRisk([], '/nada', env)).toBeNull()
})

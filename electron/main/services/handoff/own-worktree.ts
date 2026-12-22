// Prova, no main, de que um diretório é o worktree EXCLUSIVO de uma filha. É o que
// libera edição autônoma ao Codex (assertAutonomousSpawnGuarded): num checkout
// compartilhado, um `rm` dentro da sandbox atingiria o trabalho de outra pessoa.
import { readFileSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { getDb } from '../db'
import * as handoffStore from '../handoff-store'
import { resolveRepoPath } from '../repo-path'
import { canonicalDir } from '../work-dir'

// Worktree ligado tem `.git` como arquivo, e o git guarda o caminho de volta. Um
// submódulo não tem esse retorno.
function isLinkedWorktree(dir: string): boolean {
  try {
    const link = /^gitdir: (.+)$/m.exec(readFileSync(join(dir, '.git'), 'utf8'))?.[1]
    if (!link) return false
    const back = readFileSync(join(resolve(dir, link), 'gitdir'), 'utf8').trim()
    return realpathSync(back) === realpathSync(join(dir, '.git'))
  } catch {
    return false
  }
}

// Raiz de repo cadastrado e worktree de feature são de todos: a mãe e o usuário
// abrem sessões neles.
function isSharedCheckout(workDir: string): boolean {
  const rows = getDb()
    .prepare(
      `SELECT path FROM repos
       UNION SELECT worktree_path FROM feature_repos WHERE trim(worktree_path) <> ''`,
    )
    .all() as { path: string }[]
  return rows.some(({ path }) => canonicalDir(resolveRepoPath(path.trim())) === workDir)
}

export function isOwnWorktree(dir: string, handoffId: string | null): boolean {
  const workDir = canonicalDir(dir)
  const writer = handoffStore.findActiveWriterByWorkDir(workDir)
  return (
    isLinkedWorktree(workDir) &&
    !isSharedCheckout(workDir) &&
    (!writer || writer.id === handoffId)
  )
}

export function handoffHasOwnWorktree(handoffId: string): boolean {
  const workDir = handoffStore.workDirOf(handoffId)
  return workDir !== null && isOwnWorktree(workDir, handoffId)
}

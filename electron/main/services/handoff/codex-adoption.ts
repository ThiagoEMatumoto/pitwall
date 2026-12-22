// O que precisa ser verdade ANTES de matar uma sessão Codex viva para relançá-la como
// filha: a conversa existe para retomar e, se a filha edita, a pasta é um worktree
// que só ela usa. Falhar depois do kill custaria a sessão do usuário.
import { codexResumeTarget } from '../codex-thread'
import { canonicalDir } from '../work-dir'
import { assertAutonomousSpawnGuarded, permissionModeForHandoffMode } from '../spawn-flags'
import { isOwnWorktree } from './own-worktree'
import type { HandoffMode } from '../../../../shared/types/ipc'

export async function codexAdoptionTarget(
  sessionId: string,
  mode: HandoffMode,
  handoffId: string | null,
): Promise<{ workDir: string }> {
  // Viva é o esperado aqui: quem chama vai encerrá-la.
  const target = await codexResumeTarget(sessionId, () => false)
  if (target.empty) {
    throw new Error(
      'Esta conversa do Codex ainda não tem nenhum turno. Envie a primeira mensagem antes de torná-la filha.',
    )
  }
  const workDir = canonicalDir(target.cwd)
  assertAutonomousSpawnGuarded('codex', permissionModeForHandoffMode(mode), true, {
    native: true,
    ownWorktree: isOwnWorktree(workDir, handoffId),
  })
  return { workDir }
}

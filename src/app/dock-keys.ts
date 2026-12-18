import { matchCombo, resolveCombo, type Combo } from '@/lib/keybindings'

// Tecla vinda de um terminal (o textarea auxiliar do xterm ou qualquer nó dele)
// é do PTY: lá o Ctrl+J é o ^J (nova linha) que a TUI lê.
export function isTerminalTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('.xterm') !== null
}

export interface DockKeyActions {
  togglePista: () => void
  // Ausente sem equipe: não há o que focar.
  focusCrew?: () => void
}

// Ctrl+J (Pista) e Ctrl+Shift+J (equipe) no keydown global, em captura. Fora do
// terminal, engole a tecla e age; dentro dele não toca no evento (nem
// preventDefault nem stopPropagation), para o ^J chegar ao PTY. O Pista vem
// antes: os dois já dividiram o Ctrl+J, e um override antigo da equipe não pode
// roubar a tecla dele. true = a tecla era de um dos dois e o handler para aqui.
export function handleDockKeys(
  e: KeyboardEvent,
  overrides: Record<string, Combo>,
  actions: DockKeyActions,
): boolean {
  if (isTerminalTarget(e.target)) return false
  if (matchCombo(e, resolveCombo('pista.toggle', overrides))) {
    e.preventDefault()
    e.stopPropagation()
    actions.togglePista()
    return true
  }
  if (!matchCombo(e, resolveCombo('crew.focus', overrides))) return false
  // Sem equipe a tecla segue adiante em vez de abrir um painel vazio.
  if (!actions.focusCrew) return true
  e.preventDefault()
  e.stopPropagation()
  actions.focusCrew()
  return true
}

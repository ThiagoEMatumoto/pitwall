// O Codex não tem um transcript endereçável no Pitwall. Na volta, ofereça a
// última passagem aprovada para ESTA sessão, sem misturar peers no mesmo repo.
// O texto permanece apenas na memória da janela por até 24 h, como o contexto
// temporário da CLI. Fechar a janela descarta o histórico de passagem.
const briefings = new Map<string, { text: string; timer: ReturnType<typeof setTimeout> }>()

function forget(id: string) {
  clearTimeout(briefings.get(id)?.timer)
  briefings.delete(id)
}

export function rememberBriefing(id: string, text: string) {
  forget(id)
  if (briefings.size >= 16) forget(briefings.keys().next().value!)
  briefings.set(id, { text, timer: setTimeout(() => forget(id), 24 * 60 * 60 * 1000) })
}

export function priorBriefing(id: string) {
  return briefings.get(id)?.text
}

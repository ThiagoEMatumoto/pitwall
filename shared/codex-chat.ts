// Única projeção pública do rollout. IDs nativos, caminho, ferramentas e
// raciocínio não fazem parte da resposta IPC.
export interface CodexMessage {
  role: 'user' | 'assistant'
  text: string
}

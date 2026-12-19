import { memo } from 'react'
import { OctagonX, Undo2 } from 'lucide-react'
import { Icon } from '@/components/ui/Icon'
import { MarkdownViewer } from '@/components/ui/MarkdownViewer'
import { perfCount } from '@/lib/perf-probe'

interface Props {
  role: 'user' | 'assistant'
  text: string
  // Eco otimista ainda não reconciliado com o disco — renderiza esmaecido.
  pending?: boolean
  // Turno cortado por Ctrl+C: o texto abaixo está pela metade. Só assistant.
  interrupted?: boolean
  // Só user: "Voltar a este ponto" (abre o /rewind da CLI nesta mensagem). Ausente = sem
  // ação; rewindDisabled explica por que não dá agora.
  onRewind?: () => void
  rewindDisabled?: string | null
}

// Memo raso, sem comparador: a bolha do agente só tem props primitivas. A do
// usuário ainda renderiza pelo onRewind novo a cada render do chat, e precisa:
// ele fecha sobre a distância até o fim, que muda a cada mensagem.
export const MessageBubble = memo(function MessageBubble({
  role,
  text,
  pending,
  interrupted,
  onRewind,
  rewindDisabled,
}: Props) {
  perfCount('MessageBubble')
  if (role === 'user') {
    // Bolha do usuário: à direita, tinta da marca sólida e discreta, cauda
    // inferior-direita (panel com o canto de control). Mesmo corpo da prosa do
    // agente: o que diferencia os lados é a tinta, não o tamanho da letra.
    return (
      <div className="group flex flex-col items-end">
        <div
          data-chat-bubble=""
          className={`max-w-[min(80%,62ch)] [overflow-wrap:break-word] hyphens-auto rounded-panel rounded-br-control border border-[color-mix(in_srgb,var(--color-accent)_28%,transparent)] bg-[color-mix(in_srgb,var(--color-accent)_13%,var(--color-surface))] px-g3 py-g2 text-body text-[var(--color-text)] transition-opacity duration-(--duration-base) ${
            pending ? 'opacity-60' : ''
          }`}
        >
          <MarkdownViewer content={text} />
          {pending && (
            <div className="mt-g1 flex items-center justify-end gap-g1 text-caption text-[var(--color-text-dim)]">
              <span className="size-[6px] animate-pulse rounded-full bg-[var(--color-text-dim)] motion-reduce:animate-none" />
              enviando…
            </div>
          )}
        </div>
        {onRewind && !pending && (
          <button
            type="button"
            data-testid="rewind-here"
            disabled={rewindDisabled != null}
            title={rewindDisabled ?? 'Abre o rewind do Claude nesta mensagem; você escolhe o que restaurar'}
            onClick={onRewind}
            className="mt-g0h flex items-center gap-g1 rounded-control px-g1 text-caption text-[var(--color-text-dim)] opacity-0 transition hover:text-[var(--color-text)] focus:opacity-100 group-hover:opacity-100 disabled:hover:text-[var(--color-text-dim)] focus-ring"
          >
            <Icon as={Undo2} size={11} />
            Voltar a este ponto
          </button>
        )}
      </div>
    )
  }
  // Resposta do agente: texto corrido sem moldura, na medida de leitura. É o
  // conteúdo principal da tela, então ganha o maior corpo e a cor plena; o que
  // separa da telemetria ao redor é tipografia e respiro, não uma faixa lateral.
  // Interrompido fecha com um rodapé explícito — sem isso, uma resposta cortada
  // parece uma resposta que simplesmente terminou curta.
  return (
    <div className="chat-prose max-w-[70ch] text-body text-[var(--color-text)]">
      <MarkdownViewer content={text} />
      {interrupted && (
        <div className="mt-g2 flex items-center gap-g1 text-label text-[var(--color-warning)]">
          <Icon as={OctagonX} size={12} />
          Interrompido — a resposta parou aqui.
        </div>
      )}
    </div>
  )
})

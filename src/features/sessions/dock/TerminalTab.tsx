import { DockviewDefaultTab, type IDockviewPanelHeaderProps } from 'dockview'
import { Moon } from 'lucide-react'
import { Icon } from '@/components/ui/Icon'
import { useAppStore } from '@/store/appStore'
import { closeChildTab, useIsLinkedChild } from '@/features/handoffs/end-child'
import { ProviderBadge } from '../ProviderBadge'
import { SessionFeatureChip } from '../SessionFeatureChip'
import type { PaneParams } from './pane-params'

// Aba do dockview com um dot na cor do projeto e o badge do provider antes do
// título/close padrão.
// Reusa DockviewDefaultTab pra herdar o título dinâmico (api.title via setTitle) e o X.
export function TerminalTab(props: IDockviewPanelHeaderProps<PaneParams>) {
  // Mesma regra do TerminalPanel: a pane vem do STORE pelo id do painel
  // (= paneId). Os params serializados podem estar stale depois do fromJSON — e
  // ali a sessão é OUTRA (recriada pelo resume), então o id de params levaria a
  // marca da feature errada (ou a nenhuma).
  const pane = useAppStore((s) => s.panes.find((p) => p.paneId === props.api.id))
  const color = (pane ?? props.params.pane)?.projectColor ?? null
  // O X (e o clique do meio) da aba de uma FILHA encerra o processo; o das outras
  // só tira a aba da tela. Ctrl+W e fechar o grupo seguem minimizando sempre.
  const isChild = useIsLinkedChild(pane?.session.id)
  const paneId = props.api.id
  return (
    <div className="flex items-center">
      <span
        className="ml-g2 mr-g1 size-g2 shrink-0 rounded-full"
        style={{ background: color ?? 'var(--color-border)' }}
      />
      {/* Antes do título: depois dele o badge ficava do lado de fora do X. */}
      <ProviderBadge provider={pane?.session.provider} className="mr-g0h" />
      <DockviewDefaultTab
        {...props}
        title={
          isChild
            ? 'Fechar (X) encerra a filha: mata o processo; ela segue vinculada à mãe e retomável. Para só tirar da tela, use Minimizar'
            : 'Fechar (X) só tira a aba da tela; não encerra a sessão'
        }
        closeActionOverride={isChild ? () => closeChildTab(paneId) : undefined}
      />
      {pane?.dormant && !pane.restoreError && (
        <span
          role="img"
          title={pane.dormantReason === 'hibernated' ? 'Hibernada' : 'Dormindo'}
          aria-label={pane.dormantReason === 'hibernated' ? 'Hibernada' : 'Dormindo'}
          className="mr-g1 flex"
        >
          <Icon as={Moon} size={11} className="text-[var(--color-text-dim)]" />
        </span>
      )}
      <SessionFeatureChip
        sessionId={pane?.session.id}
        ccSessionId={pane?.dormant ? pane.session.ccSessionId : null}
        density="dot"
        className="mr-g1"
      />
    </div>
  )
}

import { useLayoutEffect, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Dialog } from '@/components/ui/Dialog'
import { batonApi } from '@/lib/ipc'
import type { Session } from '../../../shared/types/ipc'
import { useTerminalLease } from './terminal-lease'
import { Terminal } from './Terminal'

// A autorização de pasta e o login acontecem na TUI antes do tools/list.
// Anexe a PTY em espera, sem criar outra aba nem aceitar permissões pelo usuário.
export default function BatonConnection({
  session,
  repoLabel,
  repoPath,
}: {
  session: Session
  repoLabel?: string
  repoPath?: string
}) {
  const [failed, setFailed] = useState(false)
  useLayoutEffect(() => {
    useTerminalLease.getState().acquire(session.id, 'modal')
    return () => useTerminalLease.getState().release(session.id, 'modal')
  }, [session.id])

  return (
    <Dialog
      open
      onClose={() => {}}
      showClose={false}
      title={`Conectar ${session.provider === 'codex' ? 'Codex' : 'Claude Code'} ao Pitwall`}
      widthClassName="w-[64rem]"
      footer={
        <Button
          variant="ghost"
          data-testid="baton-cancel-connection"
          onClick={() => void batonApi.cancelConnection(session.id).catch(() => setFailed(true))}
        >
          Cancelar e fechar a nova sessão
        </Button>
      }
    >
      <div data-testid="baton-connection" className="flex flex-col gap-g3">
        <p className="text-body text-text">
          Confira a pasta e responda aos pedidos de login ou confiança no terminal. Aguarde a
          conexão do MCP antes de enviar uma tarefa.
        </p>
        <p role="status" className="text-caption text-text-dim">
          {failed
            ? 'Não foi possível cancelar. Tente novamente ou saia da CLI.'
            : 'A sessão de origem mantém os vínculos até a confirmação. Tempo limite de 5 minutos.'}
        </p>
        <div className="relative h-[48vh] overflow-hidden rounded-control border border-border">
          <Terminal
            session={session}
            repoLabel={repoLabel ?? 'Avulsa'}
            repoPath={repoPath ?? ''}
            projectName=""
            mode="terminal"
            chrome="bare"
            renderer="dom"
            composer="compact"
            leaseHost="modal"
            onClose={() => {}}
          />
        </div>
      </div>
    </Dialog>
  )
}

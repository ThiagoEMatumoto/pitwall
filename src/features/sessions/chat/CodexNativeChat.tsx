import { useEffect, useRef, useState, type ComponentProps } from 'react'
import type { CodexNativeState } from '../../../../shared/codex-native'
import { preferredSessionTitle } from '../../../../shared/session-title'
import { AdoptSessionDialog } from '@/features/handoffs/AdoptSessionDialog'
import { endSessionAsked, useIsLinkedChild } from '@/features/handoffs/end-child'
import { fmtTokens, fmtInt } from '@/features/overview/usage-format'
import { sessionsApi } from '@/lib/ipc'
import { useAppStore } from '@/store/appStore'
import { BatonDialog } from '../BatonDialog'
import { Composer } from '../Composer'
import { SessionHeader } from '../SessionHeader'
import type { Terminal } from '../Terminal'
import { statusDotView } from '../status-view'
import { useSessionFeature } from '../useSessionFeature'
import { CodexMessages } from './CodexChatView'

function useCodexState(id: string) {
  const [state, setState] = useState<CodexNativeState | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let closed = false
    let reading = false
    let dirty = false
    let timer: ReturnType<typeof setTimeout>
    // Subscribe before reading. Collapse bursts of deltas into one follow-up
    // read so an old snapshot can never restore an answered approval.
    async function refresh() {
      if (reading) {
        dirty = true
        return
      }
      clearTimeout(timer)
      reading = true
      try {
        const next = await sessionsApi.codexNativeState(id)
        if (closed) return
        setFailed(false)
        setState(
          (previous) =>
            next ?? {
              status: 'ended',
              messages: previous?.messages ?? [],
              approvals: [],
              model: previous?.model ?? null,
              error: previous?.error ?? null,
              activityAt: previous?.activityAt ?? 0,
            },
        )
      } catch {
        if (!closed) {
          setFailed(true)
          timer = setTimeout(refresh, 2000)
        }
      } finally {
        reading = false
        if (!closed && dirty) {
          dirty = false
          void refresh()
        }
      }
    }
    const unsubscribe = sessionsApi.onCodexNativeChanged((changed) => {
      if (changed === id) void refresh()
    })
    void refresh()
    return () => {
      closed = true
      clearTimeout(timer)
      unsubscribe()
    }
  }, [id])
  return { state, failed }
}

export function CodexNativeChat({
  session,
  paneId,
  background,
  repoLabel,
  repoPath,
  projectName,
  projectIcon,
  projectColor,
  chrome = 'full',
  composer,
  onClose,
  onTitleChange,
}: ComponentProps<typeof Terminal>) {
  const { id } = session
  const { state, failed } = useCodexState(id)
  const [renamed, setRenamed] = useState<string | null>(null)
  const autoTitle = useAppStore((s) => s.liveSessions.find((live) => live.id === id)?.autoTitle)
  const [batonOpen, setBatonOpen] = useState(false)
  const [adoptOpen, setAdoptOpen] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const linkedChild = useIsLinkedChild(id)
  const feature = useSessionFeature(id)
  const status = state?.status ?? 'starting'
  const view = statusDotView(status)
  const exited = status === 'ended'
  const usage = state?.usage
  const approval = exited ? undefined : state?.approvals[0]
  const idle = status === 'idle' && !approval && !failed
  const alert = failed
    ? 'Não foi possível atualizar a conversa. O Pitwall tentará de novo.'
    : state?.error ??
      (exited ? 'A sessão foi encerrada. Você ainda pode copiar o rascunho.' : error)

  useEffect(() => {
    if (background && paneId) useAppStore.getState().clearPaneBackground(paneId)
  }, [background, paneId])
  useEffect(() => setRenamed(null), [session.title, session.titleSource])

  // O nome da aba. Ref: o wrapper recria onTitleChange a cada render.
  const manualTitle = renamed ?? (session.titleSource === 'manual' ? session.title : null)
  const ownTitle = preferredSessionTitle({ manualTitle, autoTitle, isChild: linkedChild })
  const title = ownTitle ?? session.title
  const displayTitle = title || repoLabel
  const onTitleChangeRef = useRef(onTitleChange)
  onTitleChangeRef.current = onTitleChange
  useEffect(() => {
    onTitleChangeRef.current?.(displayTitle)
  }, [displayTitle])

  async function run(action: () => Promise<void>, failure: string) {
    if (pending || failed) return
    setError(null)
    setPending(true)
    try {
      await action()
    } catch {
      setError(failure)
    } finally {
      setPending(false)
    }
  }

  function answer(decision: 'accept' | 'decline') {
    if (!approval) return
    void run(
      () => sessionsApi.codexAnswer(id, approval.id, decision),
      'Não foi possível responder ao pedido.',
    )
  }

  return (
    <div
      data-testid="session-pane"
      data-session-id={id}
      data-pane-mode="chat"
      className="flex h-full min-h-0 flex-col"
    >
      {chrome === 'full' && (
        <SessionHeader
          projectName={projectName}
          projectIcon={projectIcon}
          projectColor={projectColor}
          repoLabel={repoLabel}
          repoPath={repoPath}
          displayTitle={displayTitle}
          nameValue={title ?? ''}
          isNamed={!!title}
          titleHint={ownTitle && !manualTitle ? 'Título automático — clique para renomear' : null}
          canRename={!exited}
          onCommitRename={(next) => {
            void sessionsApi
              .rename(id, next)
              .then(() => setRenamed(next))
              .catch(() => setError('Não foi possível renomear a sessão.'))
          }}
          activity={{
            ccSessionId: id,
            status,
            name: title,
            title: null,
            lastText: null,
            lastActivityAt: state?.activityAt ?? null,
            model: state?.model ?? null,
          }}
          exited={exited}
          claudeNotFound={false}
          exitCode={null}
          error={null}
          mode="chat"
          onMinimize={onClose}
          onEndSession={() => endSessionAsked(id)}
          linkedChild={linkedChild}
          onPassBaton={idle ? () => setBatonOpen(true) : undefined}
          onAdopt={idle && !linkedChild ? () => setAdoptOpen(true) : undefined}
          feature={feature}
          sessionId={id}
          repoId={session.repoId}
        />
      )}
      <AdoptSessionDialog
        open={adoptOpen}
        onClose={() => setAdoptOpen(false)}
        sessionId={id}
        displayTitle={displayTitle}
        codex
        onAdopted={() => onClose()}
      />
      {batonOpen && (
        <BatonDialog
          open
          fromCodex
          onClose={() => setBatonOpen(false)}
          sessionId={id}
          ccSessionId={session.ccSessionId}
          repoLabel={repoLabel}
        />
      )}
      <div data-testid="codex-native-chat" className="flex min-h-0 flex-1 flex-col bg-bg">
        <div data-testid="codex-chat" className="flex min-h-0 flex-1 flex-col @container/chatpane">
          <CodexMessages
            messages={state?.messages ?? null}
            hint={
              exited
                ? 'Sessão encerrada.'
                : 'Envie uma mensagem para começar a conversar com o Codex.'
            }
          />
        </div>
        {alert && (
          <p role="alert" className="px-g3 py-g2 text-caption text-warning">
            {alert}
          </p>
        )}
        {approval && (
          <section
            key={approval.id}
            data-testid="codex-approval"
            className="max-h-[45%] overflow-y-auto border-t border-border bg-surface px-g3 py-g2 text-ui text-text"
          >
            <h3 className="font-medium">
              {approval.network
                ? 'Permitir acesso à rede?'
                : approval.kind === 'command'
                  ? 'Executar comando?'
                  : 'Permitir alterações em arquivos?'}
            </h3>
            {approval.network && (
              <p className="break-words">
                Destino: <span className="break-all font-mono">{approval.network.host}</span>{' '}
                <span className="text-text-dim">({approval.network.protocol})</span>
              </p>
            )}
            {approval.reason && <p className="break-words text-text-dim">{approval.reason}</p>}
            {approval.cwd && (
              <p className="break-all font-mono text-caption text-text-dim">{approval.cwd}</p>
            )}
            <pre className="my-g2 whitespace-pre-wrap break-all rounded-control bg-bg p-g2 font-mono text-caption">
              {approval.detail}
            </pre>
            <div className="flex flex-wrap justify-end gap-g2">
              <button
                type="button"
                disabled={pending || failed}
                onClick={() => answer('decline')}
                className="rounded-control border border-border px-g2 py-g1 hover:bg-fill-hover focus-ring disabled:opacity-50"
              >
                Recusar
              </button>
              <button
                type="button"
                disabled={pending || failed}
                onClick={() => answer('accept')}
                className="rounded-control border border-accent px-g2 py-g1 text-accent hover:bg-fill-hover focus-ring disabled:opacity-50"
              >
                Permitir uma vez
              </button>
            </div>
          </section>
        )}
        <Composer
          sessionId={id}
          paneId={paneId}
          inputLabel="Escreva um prompt para o Codex"
          compact={composer === 'compact'}
          sendBlockedReason={
            idle ? undefined : exited ? 'Sessão encerrada' : 'Aguarde o Codex ficar disponível'
          }
          onSend={(text) => {
            setError(null)
            return sessionsApi.codexSend(id, text)
          }}
          toolbar={
            <div className="flex min-w-0 items-center gap-g2 text-caption">
              <span role="status" className={view.className}>
                {view.label}
              </span>
              <span className="truncate text-text-dim" title={state?.model ?? undefined}>
                {state?.model}
              </span>
              {usage && (
                <span
                  className="truncate text-text-dim"
                  title={`Total de ${fmtInt(usage.total)} tokens, com ${fmtInt(
                    usage.output,
                  )} de saída`}
                >
                  {fmtTokens(usage.total)} tokens
                  {usage.limit
                    ? ` · ${Math.round((100 * usage.context) / usage.limit)}% de contexto`
                    : ''}
                </span>
              )}
              {(status === 'working' || status === 'waiting') && (
                <button
                  type="button"
                  disabled={pending || failed}
                  className="ml-auto rounded-control px-g2 py-g1 text-text hover:bg-fill-hover focus-ring disabled:opacity-50"
                  onClick={() =>
                    void run(
                      () => sessionsApi.codexInterrupt(id),
                      'Não foi possível interromper o turno.',
                    )
                  }
                >
                  Interromper
                </button>
              )}
            </div>
          }
        />
      </div>
    </div>
  )
}

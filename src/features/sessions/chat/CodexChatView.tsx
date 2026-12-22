import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowDown, SquareTerminal } from 'lucide-react'
import type { CodexMessage } from '../../../../shared/codex-chat'
import type { CodexNativeMessage } from '../../../../shared/codex-native'
import type { LiveSessionInfo } from '../../../../shared/types/ipc'
import { Icon } from '@/components/ui/Icon'
import { sessionsApi } from '@/lib/ipc'
import { ChatEmptyState } from './ChatEmptyState'
import { MessageBubble } from './MessageBubble'

interface Props {
  sessionId: string
  status?: LiveSessionInfo['status']
  paused?: boolean
  onToggleMode?: () => void
}

export const CodexChatView = memo(function CodexChatView(props: Props) {
  return <Conversation key={props.sessionId} {...props} />
})

function Conversation({ sessionId, status, paused, onToggleMode }: Props) {
  const [messages, setMessages] = useState<CodexMessage[] | null>(null)
  const [failed, setFailed] = useState(false)
  const delay = status === 'working' || status === 'starting' ? 1200 : 3000

  useEffect(() => {
    if (paused) return
    let stopped = false
    let timer: ReturnType<typeof setTimeout>
    async function refresh() {
      try {
        const next = await sessionsApi.codexMessages(sessionId)
        if (stopped) return
        setFailed(false)
        setMessages((previous) => {
          if (
            previous?.length === next.length &&
            previous.every((m, i) => m.role === next[i].role && m.text === next[i].text)
          )
            return previous
          return next
        })
      } catch {
        if (!stopped) setFailed(true)
      }
      if (!stopped) timer = setTimeout(refresh, delay)
    }
    void refresh()
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [sessionId, paused, delay])

  const hint = failed
    ? 'Não foi possível atualizar a conversa. O Pitwall tentará de novo.'
    : status === 'waiting'
      ? 'Verifique se o Codex está aguardando uma confirmação no terminal.'
      : 'Abra o terminal para enviar mensagens ou responder a permissões. Seu rascunho fica salvo.'

  return (
    <div
      data-testid="codex-chat"
      className="absolute inset-0 z-10 flex flex-col bg-bg @container/chatpane"
    >
      <div className="flex shrink-0 items-center gap-g2 border-b border-border px-g3 py-g1 text-caption">
        <span
          role="status"
          className={failed || status === 'waiting' ? 'text-warning' : 'text-text-dim'}
        >
          {hint}
        </span>
        {onToggleMode && (
          <button
            type="button"
            onClick={onToggleMode}
            className="ml-auto flex shrink-0 items-center gap-g1 rounded-control px-g2 py-g1 font-medium text-text hover:bg-fill-hover focus-ring"
          >
            <Icon as={SquareTerminal} size={14} />
            Abrir terminal
          </button>
        )}
      </div>
      <CodexMessages
        messages={failed && !messages ? [] : messages}
        paused={paused}
        hint={
          failed
            ? 'A sessão continua disponível no terminal.'
            : 'As mensagens aparecerão aqui assim que o Codex registrar a conversa.'
        }
      />
    </div>
  )
}

export function CodexMessages({
  messages,
  paused,
  hint,
}: {
  messages: CodexNativeMessage[] | null
  paused?: boolean
  hint: string
}) {
  const [atBottom, setAtBottom] = useState(true)
  const scroll = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const el = scroll.current
    if (el && atBottom && !paused) el.scrollTop = el.scrollHeight
  }, [messages, atBottom, paused])

  return (
    <div className="relative min-h-0 flex-1">
      {messages?.length ? (
        <div
          ref={scroll}
          role="log"
          aria-label="Conversa do Codex"
          className="h-full overflow-y-auto py-g4"
          onScroll={(event) => {
            const el = event.currentTarget
            setAtBottom(el.scrollHeight - el.scrollTop - el.clientHeight < 40)
          }}
        >
          <div
            data-testid="chat-rows"
            className="mx-auto flex w-full min-w-0 max-w-[780px] flex-col gap-g4 px-g2 @xs/chatpane:px-g5 @container/chat"
          >
            {messages.map((message, index) =>
              message.role === 'notice' ? (
                <p
                  key={index}
                  data-testid="codex-notice"
                  className="whitespace-pre-wrap break-words text-caption text-text-dim"
                >
                  {message.text}
                </p>
              ) : (
                <MessageBubble key={index} role={message.role} text={message.text} />
              ),
            )}
          </div>
        </div>
      ) : (
        <ChatEmptyState viewState={messages ? 'empty' : 'loading'} hint={hint} />
      )}
      {!atBottom && !!messages?.length && (
        <button
          type="button"
          aria-label="Ir para a última mensagem"
          onClick={() => setAtBottom(true)}
          className="absolute right-g4 bottom-g3 rounded-full border border-border bg-surface p-g2 text-text shadow-elevation-1 hover:text-accent focus-ring"
        >
          <Icon as={ArrowDown} size={16} />
        </button>
      )}
    </div>
  )
}

import {
  forwardRef,
  memo,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from 'react'
import { createPortal, flushSync } from 'react-dom'
import { ChevronRight, CornerDownLeft, Image as ImageIcon, Loader, TextCursorInput, X } from 'lucide-react'
import { Icon } from '@/components/ui/Icon'
import { IconButton, Surface } from '@/components/ui/primitives'
import { sendToApi, sessionsApi } from '@/lib/ipc'
import { revealChildOnUserMessage } from '@/features/handoffs/reveal-child'
import { perfCount } from '@/lib/perf-probe'
import { useSessionPrefsStore } from '@/lib/session-prefs-store'
import { navigateHistory, resolveComposerKey, resolveForwardKey } from './composer-keys'
import {
  answeredNotice,
  forwardKeyNotice,
  cliDraftBlockedNotice,
  insertBlockedNotice,
  pickerBlockedNotice,
  routeComposerSend,
  type ComposerMenuRoute,
} from './composer-menu-guard'
import type { TuiMenu } from './tui-menu-parser'
import type { TuiPicker } from './tui-picker-parser'
import { insertDictation } from './composer-insert'
import { insertPathToken, pickImageFiles, pickImageItems } from './image-paste'
import { MentionMenu, SessionPill, useMentionMenu } from './MentionMenu'
import { applyCompletion, parseSend, rewriteFileMentions, type ActiveToken } from './mention-parser'
import { useSendTargets } from '@/features/quick-composer/quick-composer-store'
import { defaultWhen, sendRefusalReason } from '@/features/quick-composer/target-search'
import {
  composerDraftKey,
  createDraftPersister,
  DRAFT_HYDRATE_LOCK_MS,
  type DraftPersister,
} from './composer-draft-persister'
import { installDraftFlushHooks } from './draft-flush-hooks'
import { noteComposerContent, noteComposerFocus } from './pane-activity'

export interface ComposerHandle {
  focus: () => void
  // Insere texto (ditado por voz) no DRAFT: na posição do cursor se o textarea
  // tem foco, senão no fim. Nunca envia — o usuário revisa e usa o submit normal.
  appendText: (text: string) => void
}

// Imagem anexada ao draft atual: `path` é o caminho temp injetado no prompt;
// `previewUrl` é um object URL (blob:) usado só pra renderizar o thumbnail —
// precisa ser revogado ao remover/desmontar pra não vazar memória. Vazio ('')
// quando o anexo foi RESTAURADO da persistência: o object URL é efêmero (não
// serializável) e não há IPC pra reler o binário, então o chip mostra um ícone.
interface Attachment {
  name: string
  path: string
  previewUrl: string
}

interface Props {
  sessionId: string
  // Identidade durável do rascunho: a pane (atravessa o restore) ou, sem pane, a
  // conversa. Sem nenhum dos dois o rascunho fica só em memória.
  paneId?: string | null
  ccSessionId?: string | null
  // Clear the draft only after the destination confirms the prompt.
  onSend: (text: string) => Promise<void>
  sendBlockedReason?: string
  inputLabel?: string
  // Injeta o texto SEM submeter (usuário revisa antes do Enter). Mesmo contrato.
  onInsert?: (text: string) => Promise<void>
  // Encaminha uma sequência ANSI crua direto pro PTY (modelo Warp: o xterm é
  // display-only e o composer dirige a TUI do claude — setas, Ctrl+C, Esc, etc).
  onForwardKey?: (seq: string) => void
  // Parse fresco do menu TUI na tela (sem o gate de status, como o deliveryVerdict).
  // Presente = o envio passa pela guarda de menu aberto (composer-menu-guard).
  readMenu?: () => TuiMenu | null
  // Parse fresco dos pickers (/model, /theme, /config, Ctrl+R) e do texto na caixa de input
  // da CLI: com qualquer um dos dois, enviar daqui misturaria o texto com a tela.
  readPicker?: () => TuiPicker | null
  readCliDraft?: () => string | null
  // Fingerprint do menu TUI aberto agora (null = nenhum). Só pra aposentar o aviso
  // de "respondido" quando o diálogo que ele respondeu dá lugar a outro.
  openMenuFp?: string | null
  // Responde o menu lido com o texto do composer (feedback do plano, Other da
  // pergunta). Mesmo contrato do onSend: rejeita se não deu pra digitar.
  onMenuAnswer?: (
    menu: TuiMenu,
    route: Extract<ComposerMenuRoute, { kind: 'plan-feedback' | 'question-other' }>,
    text: string,
  ) => Promise<void>
  // Barra de controles acima do textarea (switcher de modelo, anexar, etc).
  // Slot agnóstico: o pai compõe o conteúdo (compartilhado entre terminal e chat).
  toolbar?: ReactNode
  // Habilita o controle de recolher o dock (só faz sentido no modo terminal). O
  // valor recolhido é global e persistido (useSessionPrefsStore); este flag só
  // liga/desliga o controle — em chat o dock fica sempre expandido.
  collapsible?: boolean
  // Cartão do mapa: uma linha de input, sem "Inserir" nem a dica de teclas.
  compact?: boolean
}

// Drafts em memória por chave do rascunho (pane, ou sessão sem chave durável) —
// cache do remount sem esperar o IPC. A cópia durável vive no app.db
// (composer-draft-persister): sobrevive a kill do main, reboot e queda de energia.
const drafts = new Map<string, string>()

// Histórico de prompts despachados por sessão (em ordem cronológica). Mesma
// natureza dos drafts: memória, por sessão, sobrevive ao remount do dock mas não
// persiste em disco. Recuperável via Ctrl+↑/↓ no composer.
const histories = new Map<string, string[]>()

function pushHistory(sessionId: string, value: string) {
  const v = value.trim()
  if (!v) return
  const list = histories.get(sessionId) ?? []
  // Dedupe consecutivo (estilo shell) — não polui o histórico com repetições.
  if (list[list.length - 1] === v) return
  histories.set(sessionId, [...list, v])
}

// Anexos persistidos por sessão: só a parte serializável ({name, path}). O
// `previewUrl` (object URL) é efêmero e não viaja — ao restaurar, o chip aparece
// sem thumbnail (com ícone). Mesma natureza dos drafts/histórico: memória.
type PersistedAttachment = Pick<Attachment, 'name' | 'path'>
const attachmentsBySession = new Map<string, PersistedAttachment[]>()

// Chaves cujo rascunho salvo já chegou à memória acima neste processo. Daí em
// diante ela é a verdade, mesmo vazia: o remount não relê nem trava o campo.
// Texto na memória não basta: digitado antes da leitura, ele ainda não tem o salvo.
const hydratedKeys = new Set<string>()

// Sem chave durável não há rascunho salvo a ler: o campo nasce pronto.
function needsRead(draftKey: string | null, memKey: string): boolean {
  return draftKey != null && !hydratedKeys.has(memKey)
}

// Recolhido do dock, por sessão — mesma natureza dos drafts/histórico/anexos
// acima (memória, sobrevive ao remount, não persiste em disco). Era uma
// preferência GLOBAL em session-prefs-store; virou por-sessão pra colapsar um
// terminal não afetar os outros abertos ao lado.
const collapsedBySession = new Map<string, boolean>()

const MAX_HEIGHT = 192

// Dock de composição sempre visível abaixo do terminal. Um <textarea> de verdade
// (setas, clique, seleção, multiline) que injeta no PTY vivo via bracketed-paste,
// resolvendo a dor do Enter/Shift+Enter do input nativo do claude no xterm. É
// aditivo: o input direto na TUI continua funcionando.
const ComposerDock = forwardRef<ComposerHandle, Props>(function Composer(
  {
    sessionId,
    paneId = null,
    ccSessionId = null,
    onSend,
    sendBlockedReason,
    inputLabel,
    onInsert,
    onForwardKey,
    readMenu,
    readPicker,
    readCliDraft,
    openMenuFp = null,
    onMenuAnswer,
    toolbar,
    collapsible = false,
    compact = false,
  },
  ref,
) {
  perfCount('Composer')
  const draftKey = composerDraftKey(paneId, ccSessionId)
  const memKey = draftKey ?? sessionId
  const [text, setText] = useState(() => drafts.get(memKey) ?? '')
  // Leitura do rascunho salvo em curso: o campo fica só-leitura. Uma tecla aceita
  // antes do salvo chegar seria juntada a ele depois, trocando o valor sob o
  // cursor (a tecla seguinte ia parar no fim do texto). A tecla digitada nesse
  // intervalo não entra, e o campo diz que ainda está recuperando o rascunho.
  const [hydrating, setHydrating] = useState(() => needsRead(draftKey, memKey))
  // Navegação do histórico de prompts: `histIndex` null = editando o rascunho
  // atual (fora do histórico); >= 0 = posição no histórico da sessão. `savedDraft`
  // guarda o rascunho ao entrar no histórico pra restaurá-lo ao voltar pro fim.
  const [histIndex, setHistIndex] = useState<number | null>(null)
  const savedDraftRef = useRef('')
  // Imagens anexadas ao draft atual (thumbnail + nome). Restaura da persistência
  // por sessão — sem object URL (chip com ícone até o usuário reanexar).
  const [attached, setAttached] = useState<Attachment[]>(() =>
    (attachmentsBySession.get(memKey) ?? []).map((a) => ({
      ...a,
      previewUrl: '',
    })),
  )
  // Espelha `attached` pra revogar os object URLs no unmount sem recriar o efeito.
  const attachedRef = useRef<Attachment[]>([])
  const innerRef = useRef<HTMLTextAreaElement>(null)
  // Âncora do menu de menção, que vive num portal fora do dock.
  const surfaceRef = useRef<HTMLDivElement>(null)
  // @alias no início manda pra outra sessão; #arquivo vira @arquivo do destino.
  const [caret, setCaret] = useState(0)
  const [routeNotice, setRouteNotice] = useState<string | null>(null)
  // Aviso de "respondido" (ANSWERED_NOTICE) em tela: vale até o diálogo respondido
  // fechar e OUTRO menu abrir (o plano replanejado, a permissão da 1ª edição). Sem
  // isso ele sobrevivia à decisão seguinte. Não compara fingerprints: o do plano muda
  // enquanto o feedback é digitado no campo.
  const answeredNoticeRef = useRef<{ notice: string; closed: boolean } | null>(null)
  const openMenuFpRef = useRef(openMenuFp)
  useEffect(() => {
    openMenuFpRef.current = openMenuFp
    const answered = answeredNoticeRef.current
    if (!answered) return
    if (openMenuFp == null) {
      answeredNoticeRef.current = { ...answered, closed: true }
      return
    }
    if (!answered.closed) return
    answeredNoticeRef.current = null
    setRouteNotice((n) => (n === answered.notice ? null : n))
  }, [openMenuFp])
  // Envio em voo: o botão mostra "Enviando" e um segundo Enter não duplica o prompt.
  const [sending, setSending] = useState(false)
  // Só os #arquivos escolhidos no menu viram @arquivo; o resto do texto vai como está.
  const [pickedFiles, setPickedFiles] = useState<ReadonlySet<string>>(new Set())
  const targets = useSendTargets()
  const selfTarget = targets.find((t) => t.sessionId === sessionId) ?? null
  const parsed = parseSend(text, targets, selfTarget, pickedFiles)
  const routedTo =
    parsed.kind === 'ok' && parsed.target.sessionId !== sessionId ? parsed.target : null
  const mention = useMentionMenu({
    text,
    caret,
    targets,
    cwd: (parsed.kind === 'ok' ? parsed.target : selfTarget)?.cwd ?? null,
    strict: false,
  })
  const keyboardMode = useSessionPrefsStore((s) => s.keyboardMode)
  const loadPrefs = useSessionPrefsStore((s) => s.load)
  // Recolhido do dock, POR SESSÃO (collapsedBySession acima) — só em memória,
  // reseta ao reabrir o app. O Composer é montado uma vez por sessão (mesma
  // premissa dos drafts/histórico), então a chave é estável no ciclo de vida.
  const [composerCollapsed, setComposerCollapsedState] = useState(
    () => collapsedBySession.get(sessionId) ?? false,
  )
  function setComposerCollapsed(v: boolean) {
    collapsedBySession.set(sessionId, v)
    setComposerCollapsedState(v)
  }
  // Recolhido só vale no modo terminal (collapsible); em chat o dock é sempre completo.
  const collapsed = collapsible && composerCollapsed

  // Composição de IME ativa no textarea: inserir texto no meio de uma composição
  // muda o controlled value sob o compositor e quebra o buffer do IME. O ditado
  // que chegar nesse estado fica na fila e é aplicado no compositionend.
  const composingRef = useRef(false)
  const pendingDictationRef = useRef<string[]>([])
  // Ditado e imagem que chegam durante a leitura do rascunho esperam por ela:
  // aplicados antes, seriam juntados ao salvo e trocariam o valor sob o cursor.
  const hydratingRef = useRef(hydrating)
  const pendingImagesRef = useRef<File[]>([])

  // Ditado por voz → draft. Cursor: posição atual se o textarea tem foco,
  // fim caso contrário (ditar sem foco não pode sobrescrever o meio do texto).
  function applyDictation(dictated: string) {
    const node = innerRef.current
    const focused = node != null && document.activeElement === node
    // A transcrição chega segundos depois do clique no mic — o usuário pode já
    // estar digitando em outro input. Só puxa o foco pro textarea se ele ainda
    // está nele (reposiciona o cursor) ou se nada útil tem foco (body).
    const active = document.activeElement
    const canFocus = focused || active === document.body || active == null
    setText((cur) => {
      const start = focused ? (node.selectionStart ?? cur.length) : cur.length
      const end = focused ? (node.selectionEnd ?? cur.length) : cur.length
      const { value, cursor } = insertDictation(cur, dictated, start, end)
      if (canFocus) {
        requestAnimationFrame(() => {
          const el = innerRef.current
          if (el) {
            el.focus()
            el.setSelectionRange(cursor, cursor)
          }
        })
      }
      return value
    })
    // Ditar sobre um prompt recuperado do histórico vira um novo rascunho.
    setHistIndex(null)
  }

  useImperativeHandle(
    ref,
    () => ({
      focus: () => innerRef.current?.focus(),
      appendText: (dictated: string) => {
        // Dock recolhido esconderia o draft ditado — expande antes de inserir.
        setComposerCollapsed(false)
        if (composingRef.current || hydratingRef.current) {
          pendingDictationRef.current.push(dictated)
          return
        }
        applyDictation(dictated)
      },
    }),
    [],
  )

  useEffect(() => {
    void loadPrefs()
  }, [loadPrefs])

  // Persiste o draft em memória a cada mudança.
  useEffect(() => {
    if (text) drafts.set(memKey, text)
    else drafts.delete(memKey)
  }, [memKey, text])

  // Rascunho durável: hidrata do app.db no mount (boot/restore da pane) quando a
  // memória não tem nada mais novo, e grava cada mudança com debounce. O
  // desmonte, o blur e os flushes globais (draft-flush-hooks) gravam na hora.
  const persisterRef = useRef<DraftPersister | null>(null)
  useEffect(() => {
    installDraftFlushHooks()
    const persister = createDraftPersister({
      key: draftKey,
      ccSessionId,
      paneId,
      api: {
        get: sessionsApi.getDraft,
        getSync: sessionsApi.getDraftSync,
        save: sessionsApi.saveDraft,
        saveSync: sessionsApi.saveDraftSync,
        writeThrough: sessionsApi.writeDraft,
        clear: sessionsApi.clearDraft,
      },
    })
    persisterRef.current = persister
    let lockTimer: ReturnType<typeof setTimeout> | undefined
    // Sem chave não há o que ler; memória que já recebeu o salvo neste processo
    // (remount) é mais nova que o banco. Nos dois casos a leitura é dispensada.
    if (!needsRead(draftKey, memKey)) {
      setHydrating(false)
      persister.seed({
        text: drafts.get(memKey) ?? '',
        attachments: attachmentsBySession.get(memKey) ?? [],
      })
    } else {
      // Só-leitura até a leitura terminar; o teto destrava se o main não responder.
      // Aí o usuário pode digitar antes do salvo: o persister junta salvo +
      // digitado (nada é descartado) e avisamos. flushSync do react-dom aplica na
      // hora, para uma tecla no meio não sobrescrever o texto juntado.
      setHydrating(true)
      lockTimer = setTimeout(() => setHydrating(false), DRAFT_HYDRATE_LOCK_MS)
      void persister
        .hydrate((draft, merged) => {
          flushSync(() => {
            setText(draft.text)
            setAttached(draft.attachments.map((a) => ({ ...a, previewUrl: '' })))
            if (merged) {
              setRouteNotice('Rascunho salvo recuperado e juntado ao que você digitou.')
            }
          })
        })
        .then((read) => {
          // Leitura que falhou, ou que voltou depois do desmonte, não pôs o salvo
          // na memória: o próximo mount tem de reler.
          if (read && persisterRef.current === persister) hydratedKeys.add(memKey)
        })
        .finally(() => {
          clearTimeout(lockTimer)
          if (persisterRef.current === persister) setHydrating(false)
        })
    }
    return () => {
      clearTimeout(lockTimer)
      persisterRef.current = null
      // O desmonte leu o salvo e gravou a junção com o digitado. A memória fica
      // com ela: só com o digitado, o próximo mount regravaria por cima do salvo.
      const merged = persister.dispose()
      if (!merged) return
      if (merged.text) drafts.set(memKey, merged.text)
      else drafts.delete(memKey)
      if (merged.attachments.length > 0) attachmentsBySession.set(memKey, merged.attachments)
      else attachmentsBySession.delete(memKey)
      hydratedKeys.add(memKey)
    }
    // ccSessionId/paneId só rotulam a linha; a identidade é a chave.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftKey, memKey])

  useEffect(() => {
    hydratingRef.current = hydrating
    if (hydrating) return
    const dictated = pendingDictationRef.current
    pendingDictationRef.current = []
    for (const d of dictated) applyDictation(d)
    const images = pendingImagesRef.current
    pendingImagesRef.current = []
    if (images.length > 0) void ingestImages(images)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hydrating])

  function flushDraftNow() {
    const persister = persisterRef.current
    if (!persister) return
    persister.update({ text, attachments: attached.map(({ name, path }) => ({ name, path })) })
    void persister.flush()
  }

  useEffect(() => {
    persisterRef.current?.update({
      text,
      attachments: attached.map(({ name, path }) => ({ name, path })),
    })
  }, [text, attached])

  useEffect(() => {
    attachedRef.current = attached
  }, [attached])

  // Persiste os anexos (só {name, path}) por sessão — sobrevive à troca de sessão,
  // espelhando o draft. O previewUrl é descartado (efêmero).
  useEffect(() => {
    if (attached.length > 0) {
      attachmentsBySession.set(
        memKey,
        attached.map(({ name, path }) => ({ name, path })),
      )
    } else {
      attachmentsBySession.delete(memKey)
    }
  }, [memKey, attached])

  // O pane-check da hibernação recusa aba com rascunho ou com o Composer em foco.
  useEffect(() => {
    if (paneId) noteComposerContent(paneId, text.length > 0 || attached.length > 0)
  }, [paneId, text, attached])

  useEffect(() => {
    if (!paneId) return
    return () => noteComposerFocus(paneId, false)
  }, [paneId])

  // Revoga os object URLs ainda pendurados ao desmontar o composer.
  useEffect(() => {
    return () => {
      for (const a of attachedRef.current) if (a.previewUrl) URL.revokeObjectURL(a.previewUrl)
    }
  }, [])

  // Auto-grow do textarea até um teto; depois disso, scroll interno.
  useEffect(() => {
    const el = innerRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, MAX_HEIGHT)}px`
  }, [text])

  function refocus() {
    // onSend/onInsert focam o xterm; devolvemos o foco ao composer no próximo tick.
    requestAnimationFrame(() => innerRef.current?.focus())
  }

  // Move o cursor pro fim e foca — usado ao recuperar um prompt do histórico.
  function caretToEnd() {
    requestAnimationFrame(() => {
      const node = innerRef.current
      if (!node) return
      node.focus()
      const end = node.value.length
      node.setSelectionRange(end, end)
    })
  }

  // Ctrl+↑/↓ percorre o histórico de prompts da sessão (estilo shell). 'prev'
  // recua pros mais recentes; 'next' avança de volta até o rascunho salvo. Binding
  // distinto do ↑/↓ puro (que dirige a TUI do claude quando o composer está vazio).
  function recallHistory(dir: 'prev' | 'next') {
    const list = histories.get(sessionId) ?? []
    if (list.length === 0) return
    // Ao entrar no histórico a partir do rascunho, guarda o texto atual.
    const cur = histIndex ?? list.length
    if (histIndex === null) {
      if (dir === 'next') return // já no fim; nada mais novo
      savedDraftRef.current = text
    }
    const res = navigateHistory(list, cur, dir)
    if (res.index >= list.length) {
      setText(savedDraftRef.current)
      setHistIndex(null)
    } else {
      setText(res.value)
      setHistIndex(res.index)
    }
    caretToEnd()
  }

  // Salva cada imagem como temp (binário, via IPC) e injeta o(s) path(s) absoluto(s)
  // na posição do cursor — a CLI claude anexa a imagem a partir do caminho colado.
  // Nunca submete: o usuário revisa e aperta Enter.
  async function ingestImages(files: File[]) {
    if (hydratingRef.current) {
      pendingImagesRef.current = [...pendingImagesRef.current, ...files]
      return
    }
    const saved: Attachment[] = []
    for (const file of files) {
      try {
        const buf = await file.arrayBuffer()
        const path = await sessionsApi.saveImage(sessionId, buf, file.type)
        // Só cria o object URL após o save dar certo — evita vazar URL em erro.
        saved.push({
          path,
          name: file.name || path.split('/').pop() || 'imagem',
          previewUrl: URL.createObjectURL(file),
        })
      } catch (err) {
        console.error('[composer] falha ao salvar imagem colada/arrastada:', err)
      }
    }
    if (saved.length === 0) return
    const el = innerRef.current
    const start = el?.selectionStart ?? text.length
    const end = el?.selectionEnd ?? text.length
    const joined = saved.map((s) => s.path).join(' ')
    setText((cur) => {
      const { value, cursor } = insertPathToken(cur, joined, start, end)
      requestAnimationFrame(() => {
        const node = innerRef.current
        if (node) {
          node.focus()
          node.setSelectionRange(cursor, cursor)
        }
      })
      return value
    })
    setAttached((a) => [...a, ...saved])
  }

  function removeAttachment(i: number) {
    const target = attachedRef.current[i]
    if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl)
    setAttached((a) => a.filter((_, j) => j !== i))
  }

  function clearAttachments() {
    for (const a of attachedRef.current) if (a.previewUrl) URL.revokeObjectURL(a.previewUrl)
    setAttached([])
  }

  function handlePaste(e: React.ClipboardEvent<HTMLTextAreaElement>) {
    const dt = e.clipboardData
    if (!dt) return
    let files = pickImageItems(Array.from(dt.items))
      .map((it) => it.getAsFile())
      .filter((f): f is File => f != null)
    if (files.length === 0) files = pickImageFiles(Array.from(dt.files))
    if (files.length === 0) return // texto comum → deixa o paste nativo do textarea
    e.preventDefault()
    void ingestImages(files)
  }

  function handleDrop(e: React.DragEvent<HTMLTextAreaElement>) {
    const files = pickImageFiles(Array.from(e.dataTransfer?.files ?? []))
    if (files.length === 0) return
    e.preventDefault()
    void ingestImages(files)
  }

  function handleDragOver(e: React.DragEvent<HTMLTextAreaElement>) {
    // Sem preventDefault no dragover o onDrop nunca dispara.
    if (Array.from(e.dataTransfer?.types ?? []).includes('Files')) e.preventDefault()
  }

  function applyMention(token: ActiveToken, replacement: string) {
    const next = applyCompletion(text, token, replacement)
    if (token.kind === 'file') setPickedFiles((prev) => new Set(prev).add(replacement.slice(1)))
    // Síncrono pelo mesmo motivo do QuickComposer: rAF deixa a próxima tecla cair
    // antes do caret reposicionado.
    flushSync(() => {
      setText(next.value)
      setCaret(next.caret)
    })
    innerRef.current?.setSelectionRange(next.caret, next.caret)
  }

  // Envia por `send` e só limpa o rascunho (memória + app.db) se o envio foi
  // confirmado. Falha mantém tudo como está.
  function sendThenClear(value: string, send: () => Promise<boolean>): Promise<boolean> {
    setSending(true)
    const persister = persisterRef.current
    const done = persister
      ? persister.sendThenClear(value, send)
      : send().catch((err) => {
          console.error('[composer] envio falhou; rascunho mantido:', err)
          return false
        })
    return done.finally(() => setSending(false))
  }

  // Chamado depois do envio confirmado. Se o usuário digitou durante o envio, o
  // texto novo fica (é outro rascunho).
  function clearDraft(value: string) {
    pushHistory(sessionId, value)
    setText((cur) => (cur === value ? '' : cur))
    setPickedFiles(new Set())
    setHistIndex(null)
    clearAttachments()
    refocus()
  }

  // Destino por @alias: vai pela fila do main (agora se a sessão pode receber,
  // senão quando ela terminar) — nunca pelo PTY desta aba.
  async function sendElsewhere(value: string) {
    if (parsed.kind !== 'ok') return
    const target = parsed.target
    const body = parsed.body
    let notice = `Não deu pra enviar para @${target.alias} — tente de novo.`
    const ok = await sendThenClear(value, async () => {
      // @alias de uma filha fora da tela: a aba dela nasce em segundo plano e quem
      // escreve segue nesta pane.
      await revealChildOnUserMessage(target.sessionId, { focus: false })
      const res = await sendToApi.send({
        sessionId: target.sessionId,
        text: body,
        when: defaultWhen(target, false),
        fromSessionId: sessionId,
      })
      notice = !res.ok
        ? `Não deu pra enviar para @${target.alias} (${sendRefusalReason(res.error, res.detail)}).`
        : res.delivered
          ? `Enviado para @${target.alias}.`
          : res.queued.heldReason === 'thread-ambiguous'
            ? `Na fila de @${target.alias} — esperando o Codex abrir a conversa.`
            : `Na fila de @${target.alias} — entrega quando ela terminar o turno.`
      return res.ok
    })
    if (ok) clearDraft(value)
    setRouteNotice(notice)
  }

  function submit() {
    const value = text
    if (sendBlockedReason || sending || value.trim().length === 0) return
    // @palavra que não é sessão viva (@Makefile, @src) é menção do próprio claude.
    if (parsed.kind === 'no-match') return void sendHere(value)
    if (parsed.kind === 'ambiguous') {
      return setRouteNotice(`Mais de uma sessão chamada @${parsed.alias} — escolha pelo menu`)
    }
    if (routedTo) return void sendElsewhere(value)
    void sendHere(value)
  }

  async function sendHere(value: string) {
    setRouteNotice(null)
    const prompt = rewriteFileMentions(value, selfTarget?.cwd ?? null, pickedFiles)
    const menu = readMenu?.() ?? null
    const route = routeComposerSend(menu)
    if (route.kind === 'blocked') return setRouteNotice(route.notice)
    if (route.kind === 'deliver') {
      const held =
        pickerBlockedNotice(readPicker?.() ?? null) ?? cliDraftBlockedNotice(readCliDraft?.() ?? null)
      if (held) return setRouteNotice(held)
    }
    if (route.kind !== 'deliver') {
      const answered = await sendThenClear(value, async () => {
        if (!menu || !onMenuAnswer) return false
        await onMenuAnswer(menu, route, prompt)
        return true
      })
      if (answered) clearDraft(value)
      const notice = answered ? answeredNotice(route) : 'Não deu pra responder — o rascunho foi mantido.'
      answeredNoticeRef.current = answered ? { notice, closed: openMenuFpRef.current == null } : null
      setRouteNotice(notice)
      return
    }
    const ok = await sendThenClear(value, async () => {
      await onSend(prompt)
      return true
    })
    if (ok) clearDraft(value)
    else setRouteNotice('Não deu pra enviar — o rascunho foi mantido.')
  }

  async function insertOnly() {
    const value = text
    if (!onInsert || sendBlockedReason || sending || value.trim().length === 0) return
    const blocked =
      insertBlockedNotice(readMenu?.() ?? null) ?? pickerBlockedNotice(readPicker?.() ?? null)
    if (blocked) return setRouteNotice(blocked)
    const ok = await sendThenClear(value, async () => {
      await onInsert(value)
      return true
    })
    if (!ok) return setRouteNotice('Não deu pra inserir — o rascunho foi mantido.')
    pushHistory(sessionId, value)
    setText((cur) => (cur === value ? '' : cur))
    setHistIndex(null)
    clearAttachments()
    refocus()
  }

  const hint =
    keyboardMode === 'enter-newline'
      ? 'Enter quebra linha · Cmd/Ctrl+Enter envia'
      : 'Enter envia · Shift+Enter quebra linha'

  const collapseToggle = collapsible && (
    <button
      type="button"
      onClick={() => setComposerCollapsed(!composerCollapsed)}
      title={
        collapsed
          ? 'Expandir o compositor'
          : 'Recolher o compositor (mantém a barra de controles)'
      }
      aria-label={collapsed ? 'Expandir o compositor' : 'Recolher o compositor'}
      className="flex shrink-0 items-center rounded-control p-g0h text-[var(--color-text-dim)] hover:text-[var(--color-accent)] focus-ring"
    >
      <Icon
        as={ChevronRight}
        size={14}
        className={`transition-transform ${collapsed ? '' : 'rotate-90'}`}
      />
    </button>
  )

  return (
    <div
      data-composer-dock
      className="shrink-0 border-t border-[var(--color-border)] bg-[var(--color-surface)] px-g2 pb-g1 pt-g2"
    >
      {collapsed && (
        <div className="flex items-center gap-g1">
          {collapseToggle}
          <div className="min-w-0 flex-1">{toolbar}</div>
        </div>
      )}
      {!collapsed && attached.length > 0 && (
        <div className="mb-g1 flex flex-wrap gap-g1 px-g1">
          {attached.map((att, i) => (
            <span
              key={`${att.name}-${i}`}
              className="flex items-center gap-g1 rounded-control bg-[var(--color-surface-2)] py-g0h pl-g0h pr-g1 text-caption text-[var(--color-text-dim)]"
              title="Imagem anexada — o caminho foi inserido no prompt"
            >
              {att.previewUrl ? (
                <img
                  src={att.previewUrl}
                  alt={att.name}
                  className="h-g6 w-g6 rounded-control border border-[var(--color-border)] object-cover"
                />
              ) : (
                <span className="flex h-g6 w-g6 items-center justify-center rounded-control border border-[var(--color-border)] text-[var(--color-text-dim)]">
                  <Icon as={ImageIcon} size={14} />
                </span>
              )}
              <span className="max-w-g32 truncate">{att.name}</span>
              <button
                type="button"
                onClick={() => removeAttachment(i)}
                className="hover:text-[var(--color-text)] focus-ring"
                title="Remover indicador (não apaga o caminho do prompt)"
              >
                <Icon as={X} size={10} />
              </button>
            </span>
          ))}
        </div>
      )}
      {!collapsed && (routedTo || routeNotice) && (
        <div
          data-testid="composer-route"
          className="mb-g1 flex min-w-0 items-center gap-g2 px-g1 text-caption text-[var(--color-text-dim)]"
        >
          {routedTo && (
            <>
              <span className="shrink-0">Enviar para</span>
              <SessionPill target={routedTo} />
            </>
          )}
          {routeNotice && <span className="min-w-0 truncate">{routeNotice}</span>}
        </div>
      )}
      {!collapsed && (
        <>
          {/* Uma superfície só: o campo em cima e, na fileira de baixo, a barra de
              controles ao lado de Enviar. O anel de foco é o padrão, em outline: não
              muda a altura do dock (o xterm por baixo refaria o fit). */}
          <Surface
            ref={surfaceRef}
            material="floating"
            elevation={2}
            radius="panel"
            className="group/composer flex w-full flex-col gap-g2 px-g3 pb-g2 pt-g3 outline-offset-2 focus-within:outline-2 focus-within:outline-[var(--color-focus-ring)]"
          >
            <div className="relative min-w-0">
              {/* Placeholder da marca: texto + cursor piscante (pw-cursor). Overlay
              decorativo (pointer-events-none) mostrado só com o input vazio — não
              interfere no textarea real por baixo. */}
              {text.length === 0 && (
                <div
                  aria-hidden
                  className="pointer-events-none absolute left-0 top-0 flex items-center font-ui text-body text-[var(--color-text-dim)]"
                >
                  {hydrating ? (
                    'Recuperando rascunho…'
                  ) : (
                    <>
                      Escreva um prompt…
                      <span className="pw-cursor ml-g0h hidden h-[18px] w-[7px] bg-[var(--color-accent)] align-text-bottom group-focus-within/composer:inline-block" />
                    </>
                  )}
                </div>
              )}
              <textarea
                ref={innerRef}
                value={text}
                readOnly={hydrating}
                aria-busy={hydrating}
                onChange={(e) => {
                  setText(e.target.value)
                  setCaret(e.target.selectionStart ?? e.target.value.length)
                  setRouteNotice(null)
                  // Editar manualmente sai do modo histórico (vira um novo rascunho).
                  if (histIndex !== null) setHistIndex(null)
                }}
                onSelect={(e) => setCaret(e.currentTarget.selectionStart ?? 0)}
                onFocus={() => paneId && noteComposerFocus(paneId, true)}
                onBlur={() => {
                  if (paneId) noteComposerFocus(paneId, false)
                  flushDraftNow()
                }}
                onPaste={handlePaste}
                onDrop={handleDrop}
                onDragOver={handleDragOver}
                onCompositionStart={() => {
                  composingRef.current = true
                }}
                onCompositionEnd={() => {
                  composingRef.current = false
                  // Aplica os ditados adiados durante a composição, na ordem de chegada.
                  const pending = pendingDictationRef.current
                  pendingDictationRef.current = []
                  for (const d of pending) applyDictation(d)
                }}
                rows={compact ? 1 : 2}
                placeholder=""
                aria-label={
                  inputLabel ??
                  'Escreva um prompt — vai pro mesmo claude. Vazio: setas/Esc/Ctrl+C dirigem a TUI.'
                }
                className={`max-h-g48 ${compact ? 'min-h-[22px]' : 'min-h-[44px]'} w-full resize-none overflow-auto border-0 bg-transparent p-0 font-ui text-body text-[var(--color-text)] outline-none`}
                onKeyDown={(e) => {
                  // Não deixa atalhos globais/terminal interceptarem enquanto compõe.
                  e.stopPropagation()
                  // Rascunho ainda sendo lido: o campo parece vazio sem estar. Um Enter
                  // aqui iria cru ao PTY e confirmaria a opção padrão do claude.
                  if (hydrating) {
                    e.preventDefault()
                    return
                  }
                  // Menu de @/# aberto: setas, Enter, Tab e Esc são dele (não da TUI).
                  const m = mention.onKey(e)
                  if (m) {
                    e.preventDefault()
                    if (m.kind === 'pick') applyMention(m.pick.token, m.pick.replacement)
                    return
                  }
                  // Histórico de prompts: Ctrl+↑/↓ recupera prompts despachados na sessão.
                  // Vem ANTES do forward pro PTY pra não conflitar com o ↑/↓ puro (que
                  // dirige a TUI do claude quando o composer está vazio).
                  if (
                    (e.ctrlKey || e.altKey) &&
                    !e.metaKey &&
                    (e.key === 'ArrowUp' || e.key === 'ArrowDown')
                  ) {
                    e.preventDefault()
                    recallHistory(e.key === 'ArrowUp' ? 'prev' : 'next')
                    return
                  }
                  // Modelo Warp: teclas de controle/navegação são encaminhadas pro PTY pra
                  // dirigir a TUI do claude (menus, y/n, Shift+Tab, interrupção). O textarea
                  // vazio é "modo de controle"; com texto, as teclas editam o draft.
                  if (onForwardKey) {
                    const draftEmpty = text.trim().length === 0
                    const fwd = resolveForwardKey(
                      {
                        key: e.key,
                        ctrl: e.ctrlKey,
                        meta: e.metaKey,
                        shift: e.shiftKey,
                        alt: e.altKey,
                      },
                      draftEmpty,
                    )
                    if ('seq' in fwd) {
                      e.preventDefault()
                      const blocked = forwardKeyNotice(fwd.seq, readMenu?.() ?? null, draftEmpty)
                      if (blocked) return setRouteNotice(blocked)
                      onForwardKey(fwd.seq)
                      return
                    }
                  }
                  const action = resolveComposerKey(
                    {
                      key: e.key,
                      shift: e.shiftKey,
                      meta: e.metaKey,
                      ctrl: e.ctrlKey,
                    },
                    keyboardMode,
                  )
                  if (action === 'send') {
                    e.preventDefault()
                    submit()
                  }
                  // 'newline' e 'noop': comportamento nativo do textarea (quebra/edição).
                }}
              />
            </div>
            <div className="flex min-w-0 items-center gap-g2">
              {collapseToggle}
              <div className="min-w-0 flex-1">{toolbar}</div>
              <div className="flex shrink-0 items-center gap-g1">
              {/* Inserir é ação secundária: ícone com tooltip ao lado do Enviar,
                  não um rótulo solto embaixo dele. */}
              {!compact && onInsert && (
                <IconButton
                  variant="ghost"
                  size="sm"
                  onClick={() => void insertOnly()}
                  label="Inserir sem enviar"
                  title="Inserir sem enviar: põe o texto no terminal para você revisar e apertar Enter"
                  icon={<Icon as={TextCursorInput} size={13} />}
                />
              )}
              <IconButton
                variant="primary"
                size="sm"
                onClick={submit}
                label={sending ? 'Enviando' : 'Enviar'}
                title={sendBlockedReason ?? hint}
                disabled={!!sendBlockedReason || sending || text.trim().length === 0}
                aria-busy={sending}
                icon={
                  <Icon
                    as={sending ? Loader : CornerDownLeft}
                    size={13}
                    className={sending ? 'animate-spin motion-reduce:animate-none' : undefined}
                  />
                }
              />
              </div>
            </div>
          </Surface>
          <MentionPortal open={mention.open && !!mention.token} anchorRef={surfaceRef}>
            {(style) => (
              <MentionMenu
                menu={mention}
                style={style}
                onPick={(p) => applyMention(p.token, p.replacement)}
              />
            )}
          </MentionPortal>
        </>
      )}
    </div>
  )
})

const MENTION_W = 364 // 26rem, com o html a 14px
const EDGE = 8 // g2

// O menu de menção flutua sobre o transcript, em portal: dentro do dock o pane o
// cortava numa linha só, por cima da faixa de estado. Fica ancorado na borda de
// cima do composer e não toma o foco do campo, onde a digitação continua.
function MentionPortal({
  open,
  anchorRef,
  children,
}: {
  open: boolean
  anchorRef: RefObject<HTMLElement | null>
  children: (style: CSSProperties) => ReactNode
}) {
  const [style, setStyle] = useState<CSSProperties | null>(null)
  useLayoutEffect(() => {
    if (!open) {
      setStyle(null)
      return
    }
    const place = () => {
      const r = anchorRef.current?.getBoundingClientRect()
      if (!r) return
      const width = Math.min(MENTION_W, window.innerWidth - 2 * EDGE)
      setStyle({
        position: 'fixed',
        left: Math.max(EDGE, Math.min(r.left, window.innerWidth - width - EDGE)),
        bottom: window.innerHeight - r.top + EDGE,
        width,
        maxHeight: Math.max(0, r.top - 2 * EDGE),
      })
    }
    place()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [open, anchorRef])
  if (!open || !style) return null
  return createPortal(children(style), document.body)
}

// memo: o dono da pane re-renderiza a cada atividade da sessão; o campo de texto
// só renderiza de novo quando uma prop dele muda.
export const Composer = memo(ComposerDock)

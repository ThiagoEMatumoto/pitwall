import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { AlertTriangle, Crown, Flag } from 'lucide-react'

import { Button } from '@/components/ui/Button'
import { Dialog } from '@/components/ui/Dialog'
import { Icon } from '@/components/ui/Icon'
import { Input } from '@/components/ui/Input'
import { showToast } from '@/features/notifications/toast-store'
import { batonApi } from '@/lib/ipc'
import { useProjectsViewStore } from '@/features/session-canvas/projects-view-store'
import { useAppStore } from '@/store/appStore'
import { useLiveSessionsCore } from '@/store/live-session-selectors'
import { useHandoffsStore } from '@/store/handoffsStore'

import { PROVIDER_LABELS } from '../../../shared/agent-providers'
import type { PassBatonInput, PassBatonResult, Session } from '../../../shared/types/ipc'
import BatonMemory from './BatonMemory'
import { priorBriefing, rememberBriefing } from './baton-briefings'
import { isLedByMother } from '../../../shared/handoff-lead'

const BatonConnection = lazy(() => import('./BatonConnection'))

// Status de handoff sem volta: filha em done/rejected/failed não tem papel a
// herdar. Espelha TERMINAL_HANDOFF_STATUSES do main (código do main não é
// importável no renderer); quem DECIDE a herança segue sendo o main — aqui isso
// só governa o que a tela PROMETE ao humano antes de ele confirmar.
const TERMINAL_HANDOFF_STATUSES: ReadonlySet<string> = new Set(['done', 'rejected', 'failed'])

// 'manual': o humano desistiu de esperar a destilação e escreve o briefing à mão.
type Phase = 'distilling' | 'error' | 'manual' | 'ready' | 'passing' | 'passed'

// Onde o textarea do briefing aparece: sempre que dá pra confirmar. Destilação
// falhou ou foi pulada não pode trancar o bastão.
const EDITABLE: ReadonlySet<Phase> = new Set(['error', 'manual', 'ready', 'passing'])

// O ipcRenderer.invoke embrulha o erro do main em "Error invoking remote
// method '<canal>': Error: <msg>"; só a <msg> interessa a quem lê o diálogo.
const IPC_ERROR_PREFIX = /^Error invoking remote method '[^']*': (?:\w*Error: )?/

function messageOf(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err)
  return raw.replace(IPC_ERROR_PREFIX, '')
}

// Foca a sucessora: o PTY dela já subiu no MAIN (baton:pass spawna lá dentro),
// então aqui não há spawn nenhum — só re-attach de pane à sessão viva, o mesmo
// caminho de quem clica numa sessão no strip. Devolve false quando o snapshot
// ainda não a trouxe: nesse caso ela existe, mas quem abre é o humano.
// Com o mapa na frente o bastão fica no mapa: focar a aba tiraria o mapa da
// frente (useLeaveMapOnSessionFocus) e levaria junto a coluna da mãe fixada, que
// segue para a sucessora sozinha quando o grafo traz o fio de bastão.
async function focusSuccessor(sessionId: string): Promise<boolean> {
  await useAppStore.getState().refreshLiveSessions()
  const live = useAppStore.getState().liveSessions.find((s) => s.id === sessionId)
  if (!live) return false
  if (useProjectsViewStore.getState().view === 'map') return true
  await useAppStore.getState().focusOrOpenSession(live)
  return true
}

interface Props {
  open: boolean
  onClose: () => void
  // sessions.id interno da ANTECESSORA — é por ele que se descobre se ela é
  // filha de handoff (o vínculo mãe→filha mora em handoffs.child_session_id).
  sessionId: string
  // cc_session_id da ANTECESSORA: chave do transcript, o que os dois handlers pedem.
  // null = sessão que ainda não teve 1ª resposta (não há transcript a destilar).
  fromCodex?: boolean
  ccSessionId: string | null
  repoLabel?: string
}

// Passagem de bastão: destila o transcript da sessão cheia, deixa o humano LER e
// CORRIGIR o briefing e sobe uma sessão limpa com ele.
//
// O textarea é o coração da tela, não um detalhe: é o gate humano da feature — o
// que ele aprovar é literalmente o que a sucessora vai saber, e o main não
// re-destila (editar aqui é a única chance de corrigir uma alucinação da
// destilação antes que ela vire a verdade da sucessora).
export function BatonDialog({
  open,
  onClose,
  sessionId,
  ccSessionId,
  repoLabel,
  fromCodex = false,
}: Props) {
  const prior = fromCodex && open ? priorBriefing(sessionId) : undefined
  const [codex, setCodex] = useState(false)
  const manualStart = codex || fromCodex
  const [phase, setPhase] = useState<Phase>('distilling')
  const [briefing, setBriefing] = useState('')
  const [note, setNote] = useState('')
  const [task, setTask] = useState('')
  const [error, setError] = useState<string | null>(null)
  // Segundos desde o início da destilação: a chamada leva DEZENAS de segundos e
  // um spinner mudo dessa duração é indistinguível de travamento.
  const [elapsed, setElapsed] = useState(0)
  const [connecting, setConnecting] = useState<Session | null>(null)
  const [passed, setPassed] = useState<PassBatonResult | null>(null)

  const liveSessions = useLiveSessionsCore()
  const handoffs = useHandoffsStore((s) => s.handoffs)
  // Cada destilação ganha um número: a que chega depois de o humano ir pro
  // manual (ou de outra destilação começar) é descartada, não sobrescreve.
  const distillRun = useRef(0)

  // Modo mãe: as filhas que a sucessora vai liderar. Mesmo predicado do main
  // (listRelinkableByMother) e do badge; quem decide o relink é o main, isto é o
  // que a tela promete antes de confirmar.
  const children = handoffs.filter((h) => h.motherSessionId === sessionId && isLedByMother(h))
  const childNames = children.map(
    (h) => liveSessions.find((s) => s.id === h.childSessionId)?.title ?? h.task.slice(0, 40),
  )

  // Papel herdado: se a antecessora é filha de um handoff vivo, a sucessora
  // assume o lugar dela no Crew Dock e o endereço de peer. Vale dizer isso ANTES
  // de confirmar — é a diferença entre "abri outra sessão" e "troquei quem
  // responde à mãe".
  const inherited =
    handoffs.find(
      (h) =>
        h.childSessionId === sessionId &&
        h.dismissedAt == null &&
        !TERMINAL_HANDOFF_STATUSES.has(h.status),
    ) ?? null
  const motherName = inherited?.motherSessionId
    ? (liveSessions.find((s) => s.id === inherited.motherSessionId)?.title ?? null)
    : null

  const distill = useCallback(
    async (extraNote: string, localOnly = false) => {
      if (!ccSessionId && !fromCodex) {
        setError('Esta sessão ainda não tem transcript — não há o que destilar.')
        setPhase('error')
        return
      }
      const run = ++distillRun.current
      setPhase('distilling')
      setError(null)
      setElapsed(0)
      try {
        const text = await batonApi.distill({
          ...(fromCodex
            ? { codexSessionId: sessionId }
            : { ccSessionId: ccSessionId ?? undefined }),
          ...(localOnly || fromCodex ? { localOnly: true } : {}),
          note: extraNote.trim() || undefined,
        })
        if (run !== distillRun.current) return
        setBriefing(text)
        setPhase('ready')
      } catch (err) {
        if (run !== distillRun.current) return
        console.warn('[baton] destilação falhou:', err)
        setError(messageOf(err))
        setPhase('error')
      }
    },
    [ccSessionId, fromCodex, sessionId],
  )

  useEffect(() => {
    if (!open) return
    setBriefing('')
    setNote('')
    setTask('')
    setConnecting(null)
    setPassed(null)
    setCodex(false)
    void distill('', true)
    return () => {
      distillRun.current++
    }
  }, [open, distill, fromCodex, sessionId])

  useEffect(() => {
    if (phase !== 'distilling') return
    const timer = setInterval(() => setElapsed((s) => s + 1), 1000)
    return () => clearInterval(timer)
  }, [phase])

  async function confirm() {
    const text = briefing.trim()
    if ((!ccSessionId && !fromCodex) || !text) return
    setPhase('passing')
    setError(null)
    try {
      // Vai o texto do TEXTAREA (editado), nunca o destilado original: o main
      // não destila de novo, então o que está na tela é o contrato.
      const input: PassBatonInput = {
        ...(fromCodex ? { codexSessionId: sessionId } : { ccSessionId: ccSessionId ?? undefined }),
        ...(codex ? { provider: 'codex' as const } : {}),
        briefing: text,
        task: task.trim() || undefined,
      }
      const result = manualStart
        ? await batonApi.pass(input, (session) => setConnecting(session))
        : await batonApi.pass(input)
      if (codex) rememberBriefing(result.session.id, text)
      setConnecting(null)
      const focused = await focusSuccessor(result.session.id)
      if (!focused) {
        showToast({
          title: 'A sucessora subiu',
          body: 'Ela ainda não apareceu na lista de sessões vivas — abra pelo strip.',
        })
      }
      // Endereço trocado é informação da MÃE, não ruído: ela continua chamando o
      // apelido antigo (que a antecessora, viva, ainda atende). Quem ENTREGA a
      // nota é o main (passBaton), por qualquer caminho — este aviso é a segunda
      // linha: a nota só chega se a mãe estiver viva, e mesmo viva ela pode estar
      // no meio de um turno. Por isso o diálogo segura até o humano confirmar.
      if (result.relinkedChildren && !manualStart) {
        showToast({
          title: 'Bastão da mãe passado',
          body: `${result.relinkedChildren} ${result.relinkedChildren === 1 ? 'filha agora responde' : 'filhas agora respondem'} a "${result.alias}". A anterior fica como "bastão passado".`,
        })
        // Mãe que também é filha: o aviso do endereço trocado (para a avó) segue.
        if (!result.aliasChanged) {
          onClose()
          return
        }
      }
      if (result.aliasChanged && !manualStart) {
        setPassed(result)
        setPhase('passed')
        return
      }
      showToast({
        title: 'Bastão passado',
        body: manualStart
          ? 'Confira o terminal e digite “continue” para iniciar. Acompanhe os handoffs pelo MCP.'
          : 'A sucessora assumiu com o briefing aprovado. A anterior continua viva — encerre quando quiser.',
      })
      onClose()
    } catch (err) {
      setConnecting(null)
      setError(messageOf(err))
      setPhase(briefing.trim() ? 'ready' : 'manual')
    }
  }

  // Sai da espera: a destilação em curso, se voltar, é descartada.
  function writeByHand() {
    distillRun.current++
    setError(null)
    setPhase('manual')
  }

  if (open && connecting) {
    const live = liveSessions.find((s) => s.id === connecting.id)
    return (
      <Suspense
        fallback={
          <Dialog open onClose={() => {}} showClose={false}>
            Abrindo terminal…
          </Dialog>
        }
      >
        <BatonConnection
          session={connecting}
          repoLabel={live?.repo?.label ?? repoLabel}
          repoPath={live?.repo?.path}
        />
      </Suspense>
    )
  }

  const canConfirm =
    (phase === 'ready' || phase === 'error' || phase === 'manual') && briefing.trim().length > 0
  const busy = phase === 'distilling' || phase === 'passing'
  const needsBriefing = EDITABLE.has(phase) && !busy && briefing.trim().length === 0

  return (
    <Dialog
      open={open}
      onClose={phase === 'passing' ? () => {} : onClose}
      showClose={phase !== 'passing'}
      title={children.length ? 'Passar o bastão da mãe' : 'Passar o bastão'}
      widthClassName="w-[44rem]"
      footer={
        phase === 'passed' ? (
          <Button onClick={onClose}>Entendi</Button>
        ) : (
          <>
            {/* O motivo do botão desabilitado mora ao lado dele (solto abaixo do
                campo, o botão só parecia apagado). */}
            {needsBriefing && (
              <span
                data-testid="baton-briefing-required"
                className="mr-auto self-center text-caption text-warning"
              >
                Escreva o briefing para subir a sucessora.
              </span>
            )}
            <Button variant="ghost" onClick={onClose} disabled={phase === 'passing'}>
              Cancelar
            </Button>
            <Button
              onClick={() => void confirm()}
              loading={phase === 'passing'}
              data-testid="baton-confirm"
              disabled={!canConfirm}
              title={needsBriefing ? 'Escreva o briefing para subir a sucessora' : undefined}
            >
              {phase === 'passing'
                ? manualStart && (children.length > 0 || inherited)
                  ? 'Conectando ao MCP…'
                  : 'Subindo a sucessora…'
                : 'Subir a sucessora'}
            </Button>
          </>
        )
      }
    >
      <div className="flex flex-col gap-g4">
        <label className="flex items-center justify-between gap-g2 text-body">
          Abrir com
          <select
            className="rounded-control border border-border bg-transparent px-g2 py-g1"
            value={codex ? 'codex' : 'claude'}
            disabled={phase === 'passing' || phase === 'passed'}
            onChange={(e) => setCodex(e.target.value === 'codex')}
          >
            <option value="claude">{PROVIDER_LABELS.claude}</option>
            <option value="codex">{PROVIDER_LABELS.codex}</option>
          </select>
        </label>
        <p className="text-caption text-text-dim">
          {fromCodex
            ? 'O resumo usa as mensagens recentes do Codex nesta máquina, sem gastar créditos. Revise antes de enviar.'
            : 'O primeiro resumo é local. Revise o conteúdo antes de enviar.'}{' '}
          Pause a sessão anterior para evitar edições simultâneas.
          {manualStart &&
            ' Depois da transferência, digite “continue” no novo terminal para iniciar o trabalho.'}
        </p>
        {/* A distinção que o usuário precisa fazer NESTA tela: /compact encolhe
            esta conversa; o bastão começa outra, limpa, herdando só o essencial. */}
        <p className="text-caption leading-relaxed text-text-dim">
          Uma sessão <strong className="text-text">nova</strong>, de contexto limpo, assume o
          trabalho levando o briefing abaixo. <strong className="text-text">Não é /compact</strong>:
          aquele condensa o histórico desta mesma conversa. Esta sessão{' '}
          <strong className="text-text">continua viva</strong> — encerre quando quiser.
        </p>

        <div className="flex flex-col gap-g1 rounded-control border border-border px-g3 py-g2 text-caption text-text-dim">
          <span>
            A sucessora sobe no mesmo repo
            {repoLabel ? (
              <>
                {' '}
                (<span className="text-text">{repoLabel}</span>)
              </>
            ) : null}{' '}
            e herda a feature vinculada a esta sessão.
          </span>
          {children.length > 0 && (
            <span data-testid="baton-mother-mode" className="flex items-start gap-g1">
              <Icon as={Crown} size={12} className="mt-px shrink-0 text-accent" />
              <span>
                Esta sessão é a <span className="text-text">mãe</span> de {children.length}{' '}
                {children.length === 1 ? 'filha' : 'filhas'} (
                <span className="text-text">{childNames.join(', ')}</span>). A sucessora assume a
                liderança com um endereço novo: os handoffs passam para ela, cada filha viva recebe
                uma nota no terminal (uma filha parada num menu pode não recebê-la) e esta sessão
                fica como "bastão passado".
              </span>
            </span>
          )}
          {inherited && (
            <span data-testid="baton-inherits-child">
              Esta sessão é filha de handoff: a sucessora{' '}
              <span className="text-text">continua como filha</span>
              {motherName ? (
                <>
                  {' '}
                  da mesma mãe (<span className="text-text">{motherName}</span>)
                </>
              ) : (
                ' da mesma mãe'
              )}{' '}
              e assume o card no Crew Dock.
            </span>
          )}
        </div>

        {phase === 'distilling' && (
          <div
            data-testid="baton-loading"
            className="flex flex-col gap-g1 rounded-control border border-border bg-surface-2 px-g3 py-g5 text-center text-caption text-text-dim"
          >
            <span className="text-text">Destilando o transcript… ({elapsed}s)</span>
            <span>
              Preparando um resumo para revisão. Você também pode escrever o briefing à mão.
            </span>
            <span>
              <Button variant="ghost" data-testid="baton-write-manual" onClick={writeByHand}>
                Escrever à mão
              </Button>
            </span>
          </div>
        )}

        {phase === 'error' && (
          <div
            data-testid="baton-error"
            // Aviso, não erro: o fallback é esperado e recuperável (escrever à mão).
            // Vermelho fica para a falha que bloqueia; o botão vai na mesma linha.
            className="flex items-center gap-g2 rounded-control border px-g3 py-g2 text-caption"
            style={{
              borderColor: 'color-mix(in srgb, var(--color-warning) 45%, transparent)',
              color: 'var(--color-warning)',
            }}
          >
            <Icon as={AlertTriangle} size={13} className="shrink-0" />
            {/* Sem o erro cru (UUID, caminho do transcript): quem lê precisa
                saber o que fazer, não o que quebrou. O detalhe vai pro console. */}
            <span className="min-w-0 flex-1">
              Não deu para resumir esta sessão automaticamente — escreva o briefing abaixo.
            </span>
            <Button variant="ghost" className="shrink-0" onClick={() => void distill(note, true)}>
              Tentar de novo
            </Button>
          </div>
        )}

        {phase === 'passed' && passed && (
          <div
            data-testid="baton-alias-changed"
            className="flex items-start gap-g1 rounded-control border px-g3 py-g3 text-caption"
            style={{
              borderColor: 'color-mix(in srgb, var(--color-warning) 45%, transparent)',
              color: 'var(--color-warning)',
            }}
          >
            <Icon as={Flag} size={13} className="mt-px shrink-0" />
            <span>
              O endereço da filha mudou: a sucessora atende por <strong>{passed.alias}</strong>,
              porque a anterior segue viva com o apelido antigo. O Pitwall já deixou a nota do
              endereço novo na sessão-mãe (se ela estiver viva) — confirme que ela leu antes de
              contar com isso, porque o SendMessage dela ainda aponta pro nome velho.
            </span>
          </div>
        )}

        {EDITABLE.has(phase) && (
          <>
            {error && phase !== 'error' && (
              <div
                data-testid="baton-pass-error"
                className="rounded-control border px-g3 py-g2 text-caption"
                style={{
                  borderColor: 'color-mix(in srgb, var(--color-danger) 45%, transparent)',
                  color: 'var(--color-danger)',
                }}
              >
                {error}
              </div>
            )}
            <div className="w-full">
              <label className="mb-g1 block text-caption text-text-dim">
                {phase === 'ready' || phase === 'passing'
                  ? 'Briefing da sucessora — leia e corrija; é isto que ela vai saber'
                  : 'Briefing da sucessora — escreva o estado atual, as decisões e o próximo passo'}
                {children.length > 0 &&
                  ' (os itens da lista de filhas vêm do banco e são regravados ao subir; escreva instruções fora deles)'}
              </label>
              {prior && !briefing.trim() && (
                <div className="mb-g2 flex items-center gap-g2 text-caption text-text-dim">
                  <Button variant="ghost" onClick={() => setBriefing(prior)}>
                    Recuperar briefing anterior
                  </Button>
                  Atualize o texto com o trabalho feito no Codex antes de confirmar.
                </div>
              )}
              <textarea
                data-testid="baton-briefing"
                value={briefing}
                onChange={(e) => setBriefing(e.target.value)}
                placeholder={
                  fromCodex
                    ? 'Objetivo e estado atual\nDecisões e motivos\nTentativas e falhas\nArquivos e testes\nPróximo passo'
                    : undefined
                }
                rows={8}
                spellCheck={false}
                // Cresce com o texto entre 200px e 40vh: fixo em 18 linhas (~460px), empurrava
                // os campos opcionais para baixo do rodapé, cortados pela metade.
                className="max-h-[40vh] min-h-[200px] w-full resize-y rounded-control border border-border bg-bg px-g3 py-g2 font-mono text-caption leading-relaxed outline-none [field-sizing:content] focus:border-accent"
              />
            </div>
            {!busy && (
              <BatonMemory
                key={sessionId}
                sessionId={sessionId}
                onAppend={(text) =>
                  setBriefing((value) => [value, text].filter(Boolean).join('\n\n'))
                }
              />
            )}
            <div className="flex flex-wrap items-end gap-g3">
              <div className="min-w-[16rem] flex-1">
                <Input
                  label="Primeiro passo da sucessora (opcional)"
                  data-testid="baton-task"
                  value={task}
                  onChange={(e) => setTask(e.target.value)}
                  placeholder="O que ela faz assim que subir"
                />
              </div>
              <div className="min-w-[16rem] flex-1">
                <Input
                  label="Contexto extra pra destilar de novo (opcional)"
                  data-testid="baton-note"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="O que a destilação deixou passar"
                />
              </div>
              {/* Com a destilação em erro, a única ação de regerar é o "Tentar de
                  novo" do aviso (que também usa este contexto extra). */}
              {phase !== 'error' && (
                <Button variant="ghost" disabled={busy} onClick={() => void distill(note, codex)}>
                  {manualStart ? 'Atualizar resumo local' : 'Resumir com Claude (usa créditos)'}
                </Button>
              )}
            </div>
          </>
        )}
      </div>
    </Dialog>
  )
}

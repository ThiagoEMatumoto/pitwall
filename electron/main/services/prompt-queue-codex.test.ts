/** @vitest-environment node */
// Codex no Terminal: a mensagem vai pela fila da própria CLI, e "aceita" não é
// "entregue". O desfecho sai do rollout, lido do disco pelo deliveryProof de produção.
import type Database from 'better-sqlite3'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openAppDb } from './db'
import type { CliSubmit } from './codex-queue'
import { CONFIRM_GIVEUP_MS, POLL_MS, PROMPT_TTL_MS, PromptQueue } from './prompt-queue'
import { createPromptQueueStore, deliveryProof } from './prompt-queue-store'
import { assistantLine, createRollout, queuedTurn } from './test-support/codex-rollout'
import type { LiveStatus } from '../../../shared/tui/attention-reason'
import type { PromptQueueEvent, PromptQueueSnapshot } from '../../../shared/types/send-prompt'

const SID = 'codex-pty'
let dir: string
let db: Database.Database
let rollout: ReturnType<typeof createRollout>
// Um dia por teste: o caminho do rollout fica em cache pelo id, que sai do instante.
let today = 1

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(2026, 11, today++, 10) })
  dir = mkdtempSync(join(tmpdir(), 'cm-pq-codex-'))
  vi.stubEnv('CODEX_HOME', dir)
  db = openAppDb(join(dir, 'app.db'))
  // Como o spawn grava o Codex: sem cc_session_id.
  db.prepare(
    `INSERT INTO sessions (id, repo_id, cc_session_id, provider, status, started_at) VALUES (?, NULL, NULL, 'codex', 'running', 1)`,
  ).run(SID)
  rollout = createRollout(dir, Date.now())
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

function makeQueue() {
  const state = {
    status: 'idle' as LiveStatus,
    asking: false,
    running: true,
    thread: rollout.threadId as string | null,
    submit: 'accepted' as CliSubmit,
    refused: null as string | null,
    held: false,
    lookups: 0,
  }
  const submitted: string[] = []
  const delivered: string[] = []
  const events: PromptQueueEvent[] = []
  let snap: PromptQueueSnapshot | null = null
  const write = vi.fn()
  const queue = new PromptQueue({
    isRunning: () => state.running,
    status: () => state.status,
    screen: async () => null,
    nativeStatus: () => false,
    handoffAsking: () => state.asking,
    cliQueue: async () => (
      state.lookups++,
      state.held
        ? { held: 'thread-ambiguous' as const }
        : state.refused
        ? { refused: state.refused }
        : state.thread
        ? {
            threadId: state.thread,
            submit: async (text) => {
              submitted.push(text)
              return state.submit
            },
          }
        : null
    ),
    write,
    delivered: (id) => delivered.push(id),
    emit: (s) => {
      snap = s
      if (s.lastEvent && events.at(-1) !== s.lastEvent) events.push(s.lastEvent)
    },
    warn: () => {},
    store: createPromptQueueStore(() => db),
    deliveryProof,
  })
  const send = (text: string, bypassAttention = false) =>
    queue.send({ sessionId: SID, text, when: 'on-idle', bypassAttention })
  return { queue, state, submitted, delivered, events, write, send, snap: () => snap! }
}
const rows = () =>
  db.prepare('SELECT state, cc_session_id AS cc FROM prompt_queue_items').all() as Array<{
    state: string
    cc: string | null
  }>

describe('PromptQueue — Codex no Terminal', () => {
  it('a prova é procurada na conversa que recebeu cada mensagem', async () => {
    const q = makeQueue()
    await q.send('primeira')
    // /resume na TUI: a sessão agora está em outra conversa.
    const other = createRollout(dir, Date.now() + 1)
    q.state.thread = other.threadId
    other.append(queuedTurn(Date.now(), 'primeira'))
    await vi.advanceTimersByTimeAsync(POLL_MS * 2)
    expect(q.events).toEqual([])
    rollout.append(queuedTurn(Date.now(), 'primeira'))
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(q.events.map((e) => e.kind)).toEqual(['delivered'])
    await q.send('segunda')
    expect(rows().at(-1)).toEqual({ state: 'delivering', cc: other.threadId })
  })

  it('destino ambíguo: recusa com o motivo e não guarda nada', async () => {
    const q = makeQueue()
    q.state.refused = 'mais de uma conversa'
    expect(await q.send('oi')).toEqual({
      ok: false,
      error: 'no-screen',
      detail: 'mais de uma conversa',
    })
    expect(rows()).toEqual([])
    expect(q.submitted).toEqual([])
  })

  describe('conversa ainda sem definição (/new, /resume, primeira abertura)', () => {
    const HELD = { ok: true, delivered: false, queued: { heldReason: 'thread-ambiguous' } }

    it('segura com o motivo e entrega uma vez, em ordem, na conversa que sobrar', async () => {
      const q = makeQueue()
      q.state.held = true
      expect(await q.send('um')).toMatchObject(HELD)
      expect(await q.send('dois')).toMatchObject(HELD)
      await vi.advanceTimersByTimeAsync(POLL_MS * 3)
      expect(q.submitted).toEqual([])
      expect(rows()).toEqual([
        { state: 'queued', cc: null },
        { state: 'queued', cc: null },
      ])

      // A antiga fechou e a nova ganhou o primeiro turno.
      const next = createRollout(dir, Date.now() + 1)
      q.state.thread = next.threadId
      q.state.held = false
      await vi.advanceTimersByTimeAsync(POLL_MS)
      expect(q.submitted).toEqual(['um'])
      expect(q.snap().items.map((i) => i.heldReason)).toEqual([null, null])
      expect(rows()[0]).toEqual({ state: 'delivering', cc: next.threadId })
      next.append(queuedTurn(Date.now(), 'um'))
      await vi.advanceTimersByTimeAsync(POLL_MS * 2)
      expect(q.submitted).toEqual(['um', 'dois'])
      next.append(queuedTurn(Date.now(), 'dois'))
      await vi.advanceTimersByTimeAsync(POLL_MS * 5)
      expect(q.submitted).toEqual(['um', 'dois'])
      expect(q.events.map((e) => e.kind)).toEqual(['delivered', 'delivered'])
      expect(q.snap().items).toEqual([])
    })

    it('mudou entre a aceitação e o envio: o item volta a esperar, sem marca de entrega', async () => {
      const q = makeQueue()
      q.state.asking = true
      await q.send('oi')
      expect(q.snap().items[0].heldReason).toBeNull()
      q.state.asking = false
      q.state.held = true
      await vi.advanceTimersByTimeAsync(POLL_MS)
      expect(q.snap().items).toMatchObject([{ heldReason: 'thread-ambiguous' }])
      expect(rows()).toEqual([{ state: 'queued', cc: null }])
    })

    it('o usuário pode cancelar', async () => {
      const q = makeQueue()
      q.state.held = true
      await q.send('oi')
      expect(q.queue.cancel(q.snap().items[0].id)).toBe(true)
      q.state.held = false
      await vi.advanceTimersByTimeAsync(POLL_MS * 2)
      expect(q.submitted).toEqual([])
      expect(rows()).toEqual([])
    })

    it('a sessão encerrou: deixa de segurar e só sai se a conversa voltar', async () => {
      const q = makeQueue()
      q.state.held = true
      await q.send('oi')
      q.state.running = false
      q.queue.onSessionExit(SID)
      expect(q.snap().items).toMatchObject([{ heldReason: null, recovery: 'awaiting-session' }])
      const before = q.state.lookups
      await vi.advanceTimersByTimeAsync(POLL_MS * 5)
      expect(q.state.lookups).toBe(before)
      expect(q.submitted).toEqual([])
    })

    it('sobrevive a um reinício e continua segurada até haver uma conversa', async () => {
      const first = makeQueue()
      first.state.held = true
      await first.send('oi')
      first.queue.suspendForShutdown()

      const boot = makeQueue()
      boot.state.held = true
      boot.queue.restore()
      boot.queue.onSessionLive(SID, [SID])
      await vi.advanceTimersByTimeAsync(POLL_MS * 2)
      expect(boot.snap().items).toMatchObject([{ heldReason: 'thread-ambiguous' }])
      boot.state.held = false
      await vi.advanceTimersByTimeAsync(POLL_MS * 2)
      expect(boot.submitted).toEqual(['oi'])
    })

    it('não fica para sempre: expira como qualquer item da fila', async () => {
      const q = makeQueue()
      q.state.held = true
      await q.send('oi')
      await vi.advanceTimersByTimeAsync(PROMPT_TTL_MS + POLL_MS)
      expect(q.events.map((e) => e.kind)).toEqual(['expired'])
      expect(rows()).toEqual([])
    })
  })

  it('só consulta o processo quando a resposta decide algo', async () => {
    const q = makeQueue()
    q.state.asking = true
    await q.send('oi')
    const before = q.state.lookups
    await vi.advanceTimersByTimeAsync(POLL_MS * 3)
    expect(q.state.lookups).toBe(before)
    q.state.asking = false
    await vi.advanceTimersByTimeAsync(POLL_MS)
    const sent = q.state.lookups
    expect(q.submitted).toEqual(['oi'])
    await vi.advanceTimersByTimeAsync(POLL_MS * 3)
    expect(q.state.lookups).toBe(sent)
  })

  it('aceita pela fila fica pendente; só o rollout a torna entregue', async () => {
    const q = makeQueue()
    const res = await q.send('responda a mãe')
    expect(res).toMatchObject({ ok: true, delivered: false, queued: { accepted: true } })
    expect(q.submitted).toEqual(['responda a mãe'])
    expect(q.events).toEqual([])
    expect(q.delivered).toEqual([])
    expect(q.snap().items).toHaveLength(1)
    expect(rows()).toEqual([{ state: 'delivering', cc: rollout.threadId }])

    // Turno longo: passa do prazo de confirmação do claude sem acusar falha.
    await vi.advanceTimersByTimeAsync(CONFIRM_GIVEUP_MS * 5)
    expect(q.snap().items).toMatchObject([{ accepted: true }])
    expect(q.events).toEqual([])

    rollout.append(queuedTurn(Date.now(), 'responda a mãe'))
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(q.events.map((e) => e.kind)).toEqual(['delivered'])
    expect(q.delivered).toEqual([SID])
    expect(q.snap().items).toEqual([])

    rollout.append(assistantLine(Date.now(), 'feito'))
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(rows()).toEqual([])
    expect(q.submitted).toHaveLength(1)
    expect(q.events).toHaveLength(1)
    expect(q.write).not.toHaveBeenCalled()
  })

  it('ocupada: vai já para a fila do Codex, que espera o fim do turno', async () => {
    const q = makeQueue()
    q.state.status = 'working'
    await q.send('x')
    expect(q.submitted).toEqual(['x'])
  })

  it('sem prova até o TTL vira talvez-não-entregue, nunca reenvia, e a prova tardia a resolve', async () => {
    const q = makeQueue()
    await q.send('retida por um turno abortado')
    await vi.advanceTimersByTimeAsync(PROMPT_TTL_MS + POLL_MS)
    expect(q.snap().items).toMatchObject([{ recovery: 'maybe-undelivered' }])
    expect(q.snap().items[0].accepted).toBeUndefined()
    expect(q.events.map((e) => e.kind)).toEqual(['maybe-undelivered'])
    expect(q.submitted).toHaveLength(1)

    rollout.append(queuedTurn(Date.now(), 'retida por um turno abortado'))
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(q.events.map((e) => e.kind)).toEqual(['maybe-undelivered', 'delivered'])
    expect(q.snap().items).toEqual([])
    expect(rows()).toEqual([])
  })

  it('texto igual a uma mensagem anterior à entrega não serve de prova', async () => {
    rollout.append(queuedTurn(Date.now() - 60_000, 'ok'))
    const q = makeQueue()
    await q.send('ok')
    await vi.advanceTimersByTimeAsync(POLL_MS * 2)
    expect(q.events).toEqual([])
  })

  it('uma por vez: a segunda só vai para o Codex depois da prova da primeira', async () => {
    const q = makeQueue()
    await q.send('ok')
    await q.send('ok')
    await vi.advanceTimersByTimeAsync(POLL_MS * 2)
    expect(q.submitted).toEqual(['ok'])
    rollout.append(queuedTurn(Date.now(), 'ok'))
    await vi.advanceTimersByTimeAsync(POLL_MS * 2)
    expect(q.submitted).toEqual(['ok', 'ok'])
    expect(q.events.filter((e) => e.kind === 'delivered')).toHaveLength(1)
    expect(q.snap().items).toHaveLength(1)
  })

  it('aceita não se troca, não se cancela e não se reenvia quando a PTY sai', async () => {
    const q = makeQueue()
    const res = await q.send('x')
    const id = res.ok && !res.delivered ? res.queued.id : ''
    expect(q.queue.replaceText(id, 'y')).toBe(false)
    expect(q.queue.cancel(id)).toBe(false)
    q.state.running = false
    q.queue.onSessionExit(SID)
    q.state.running = true
    q.queue.onSessionLive(SID, [SID])
    await vi.advanceTimersByTimeAsync(POLL_MS * 3)
    expect(q.submitted).toEqual(['x'])
  })

  it('sem conversa identificada: no-screen, nada gravado', async () => {
    const q = makeQueue()
    q.state.thread = null
    expect(await q.send('x')).toEqual({ ok: false, error: 'no-screen' })
    expect(rows()).toEqual([])
  })

  it('CLI recusou no envio: no-screen e nada fica para trás', async () => {
    const q = makeQueue()
    q.state.submit = 'rejected'
    expect(await q.send('x')).toEqual({ ok: false, error: 'no-screen' })
    expect(rows()).toEqual([])
    expect(q.snap().items).toEqual([])
    await vi.advanceTimersByTimeAsync(POLL_MS * 3)
    expect(q.submitted).toHaveLength(1)
  })

  it('CLI recusou o que já estava na fila: fica visível, sem nova tentativa', async () => {
    const q = makeQueue()
    q.state.asking = true
    expect(await q.send('x')).toMatchObject({ ok: true, delivered: false })
    expect(q.submitted).toEqual([])
    q.state.asking = false
    q.state.submit = 'rejected'
    await vi.advanceTimersByTimeAsync(POLL_MS * 3)
    expect(q.submitted).toHaveLength(1)
    expect(q.snap().items).toMatchObject([{ recovery: 'maybe-undelivered' }])
  })

  it('CLI travou: incerta, visível, e o rollout ainda pode provar', async () => {
    const q = makeQueue()
    q.state.submit = 'uncertain'
    expect(await q.send('x')).toMatchObject({
      ok: true,
      delivered: false,
      queued: { recovery: 'maybe-undelivered' },
    })
    rollout.append(queuedTurn(Date.now(), 'x'))
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(q.events.at(-1)?.kind).toBe('delivered')
  })

  it('filha em needs_input: a resposta passa, o resto espera', async () => {
    const q = makeQueue()
    q.state.asking = true
    await q.send('resposta', true)
    expect(q.submitted).toEqual(['resposta'])
  })

  it.each([
    ['provada no rollout', true],
    ['sem prova', false],
  ])('app morto depois do aceite, %s: o boot nunca reenvia', async (_name, proved) => {
    const first = makeQueue()
    await first.send('x')
    first.queue.suspendForShutdown()
    if (proved) rollout.append(queuedTurn(Date.now(), 'x'))

    const boot = makeQueue()
    boot.queue.restore()
    boot.queue.onSessionLive(SID, [SID])
    await vi.advanceTimersByTimeAsync(POLL_MS * 3)
    expect(boot.submitted).toEqual([])
    if (proved) expect(boot.snap().lastEvent?.kind).toBe('delivered')
    else {
      expect(boot.snap().items).toMatchObject([{ recovery: 'maybe-undelivered' }])
      rollout.append(queuedTurn(Date.now(), 'x'))
      await vi.advanceTimersByTimeAsync(POLL_MS)
      expect(boot.snap().lastEvent?.kind).toBe('delivered')
    }
  })
})

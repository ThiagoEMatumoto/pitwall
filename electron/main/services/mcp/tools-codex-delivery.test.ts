/** @vitest-environment node */
// Mãe ↔ filha com Codex numa das pontas, pelos handlers MCP reais e pela PromptQueue
// real ligada ao ledger. Falso só o que sai do processo: o app-server (Chat) e a
// fila da CLI (Terminal).
import { rmSync } from 'node:fs'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', async () => {
  const { mkdtempSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = mkdtempSync(join(tmpdir(), 'mcp-codex-delivery-'))
  return {
    app: { getPath: () => dir, getVersion: () => '0.0.0-test' },
    BrowserWindow: { getAllWindows: () => [] },
  }
})
const injectIntoChild = vi.fn()
vi.mock('../handoff/inject', () => ({
  injectIntoChild: (id: string, text: string) => injectIntoChild(id, text),
  injectIntoSession: (id: string, text: string) => injectIntoChild(id, text),
  formatPtyInjection: (s: string) => s,
}))
vi.mock('../pty-manager', () => ({
  ptyManager: {
    isRunning: () => true,
    isPending: () => false,
    getActivitySample: () => null,
    on: () => {},
  },
}))

import { app } from 'electron'
import { nativeActivity, nativeCodex, nativeSessions } from '../codex-native'
import type { CliSubmit } from '../codex-queue'
import { closeDb, getDb } from '../db'
import * as handoffStore from '../handoff-store'
import * as requestStore from '../handoff-requests'
import { __resetAnswerDeliveryForTests, deliverAnswer, onAnswerQueueSnapshot } from '../handoff/answer-delivery'
import { __resetForTests, onQueueSnapshot, setHandoffWakeQueue } from '../handoff/handoff-wake'
import { AWAITING_NOTICE_MS, POLL_MS, PROMPT_TTL_MS, PromptQueue, SETTLE_MS } from '../prompt-queue'
import { createPromptQueueStore } from '../prompt-queue-store'
import { handoffAsking } from '../../../../shared/tui/attention-reason'
import type { CodexNativeState } from '../../../../shared/codex-native'
import { buildTools, type McpNotify, type ToolResult } from './tools'

const MOTHER = 'mother-1'
const CHILD = 'child-1'

const notify: McpNotify = {
  broadcast: () => {},
  affectedObjectives: () => {},
  affectedObjectivesForFeatureLinks: () => {},
}
async function callAs(caller: string, name: string, args: unknown) {
  const def = buildTools(notify, { motherSessionId: caller }).find((t) => t.name === name)!
  return ((await def.handler(args)) as ToolResult).structuredContent
}

// Terminal: conversa conhecida (ou não) e o que a CLI respondeu.
const terminals = new Map<string, { submit: CliSubmit; delay?: number } | { refused: string } | { held: 'thread-ambiguous' }>()
let submitted: Array<{ id: string; text: string }> = []
let proved: string[] = []
let queue: PromptQueue

// Mesma projeção de estado do codex-native-client: aprovação aberta = 'waiting'.
function native(id: string, status: CodexNativeState['status'] = 'idle') {
  const state: CodexNativeState = {
    status,
    model: null,
    messages: [{ role: 'assistant', text: 'analisando' }],
    approvals: [],
    error: null,
    activityAt: 42,
  }
  const send = vi.fn(async (_text: string) => {})
  nativeSessions.set(id, { client: { state, send }, ready: Promise.resolve() } as never)
  return { state, send }
}

function seed(): string {
  const db = getDb()
  for (const id of [MOTHER, CHILD])
    db.prepare(
      `INSERT INTO sessions (id, repo_id, cc_session_id, provider, title, status, started_at) VALUES (?, 'r1', NULL, 'codex', ?, 'running', 1)`,
    ).run(id, id)
  const h = handoffStore.create({
    targetRepoId: 'r1',
    task: 't',
    composedPrompt: 'p',
    motherSessionId: MOTHER,
  })
  handoffStore.approve(h.id, {})
  handoffStore.markRunning(h.id, CHILD)
  return h.id
}
const ask = (handoffId: string, question = 'qual lib?') =>
  handoffStore.ask(handoffId, question, CHILD).request!.id
const ledger = () =>
  getDb()
    .prepare('SELECT reason, outcome, detail FROM handoff_wake_deliveries ORDER BY created_at, rowid')
    .all() as Array<{ reason: string; outcome: string; detail: string | null }>

beforeEach(() => {
  __resetForTests()
  __resetAnswerDeliveryForTests()
  nativeSessions.clear()
  terminals.clear()
  submitted = []
  proved = []
  injectIntoChild.mockClear()
  const db = getDb()
  for (const t of [
    'prompt_queue_items',
    'handoff_requests',
    'handoff_wake_deliveries',
    'handoff_events',
    'handoffs',
    'sessions',
  ])
    db.prepare(`DELETE FROM ${t}`).run()
  db.prepare(
    `INSERT OR IGNORE INTO projects (id, name, created_at, updated_at) VALUES ('p1','P1',1,1)`,
  ).run()
  db.prepare(
    `INSERT OR IGNORE INTO repos (id, project_id, label, path, position, created_at) VALUES ('r1','p1','R1','/tmp/r1',0,1)`,
  ).run()
  queue = new PromptQueue({
    isRunning: () => true,
    status: (id) => nativeActivity(id)?.status ?? 'idle',
    nativeChat: nativeCodex,
    screen: async () => null,
    nativeStatus: () => false,
    cliQueue: async (id) => {
      const t = terminals.get(id)
      if (t && !('submit' in t)) return t
      return t
        ? {
            threadId: `thread-${id}`,
            submit: async (text) => {
              submitted.push({ id, text })
              if (t.delay) await new Promise((done) => setTimeout(done, t.delay))
              return t.submit
            },
          }
        : null
    },
    handoffAsking: (id) => {
      const h = handoffStore.getByChildSession(id)
      return h ? handoffAsking(h) : false
    },
    write: (id, text) => injectIntoChild(id, text),
    emit: (s) => {
      onQueueSnapshot(s)
      onAnswerQueueSnapshot(s)
    },
    warn: () => {},
    store: createPromptQueueStore(getDb),
    deliveryProof: (_cc, text) => ({
      verdict: proved.includes(text) ? 'found' : 'unknown',
      answered: true,
    }),
  })
  setHandoffWakeQueue({
    send: (i) => queue.send(i),
    replaceText: (id, t) => queue.replaceText(id, t),
    cancel: (id) => queue.cancel(id),
  })
  vi.useFakeTimers()
})
afterEach(() => {
  queue.dispose()
  vi.useRealTimers()
  expect(injectIntoChild).not.toHaveBeenCalled()
})
afterAll(() => {
  closeDb()
  rmSync(app.getPath('userData'), { recursive: true, force: true })
})

describe('handoff_answer para filha Codex', () => {
  it('Chat ocioso: entregue por turn/start', async () => {
    const child = native(CHILD)
    const handoffId = seed()
    const requestId = ask(handoffId)
    const res = await callAs(MOTHER, 'handoff_answer', { handoffId, requestId, text: 'zod' })
    expect(res).toMatchObject({ status: 'running', requestStatus: 'answered', openRequestIds: [] })
    expect(res.delivery).toBe('delivered')
    expect(res).not.toHaveProperty('deliveryDetail')
    expect(child.send).toHaveBeenCalledWith(expect.stringContaining('<pitwall-answer'))
    expect(ledger()).toMatchObject([{ reason: 'answered', outcome: 'delivered' }])
  })

  it('Chat ocupado: queued, e o ledger só diz delivered quando sai', async () => {
    const child = native(CHILD, 'working')
    const handoffId = seed()
    const requestId = ask(handoffId)
    const res = await callAs(MOTHER, 'handoff_answer', { handoffId, requestId, text: 'zod' })
    expect(res.delivery).toBe('queued')
    expect(res.deliveryDetail).toMatch(/fim do turno/)
    expect(ledger()).toMatchObject([{ outcome: 'queued' }])
    child.state.status = 'idle'
    queue.onTurnEnded(CHILD)
    await vi.advanceTimersByTimeAsync(SETTLE_MS)
    expect(child.send).toHaveBeenCalledTimes(1)
    expect(ledger()).toMatchObject([{ outcome: 'delivered' }])
  })

  it('Chat com aprovação aberta: queued diz por quê e handoff_result mostra waiting', async () => {
    const child = native(CHILD, 'waiting')
    const handoffId = seed()
    const requestId = ask(handoffId)
    const res = await callAs(MOTHER, 'handoff_answer', { handoffId, requestId, text: 'zod' })
    expect(res.delivery).toBe('queued')
    expect(res.deliveryDetail).toMatch(/aprovação/)
    expect(child.send).not.toHaveBeenCalled()
    expect(await callAs(MOTHER, 'handoff_result', { handoffId })).toMatchObject({
      liveStatus: 'waiting',
      lastActivityAt: 42,
      lastText: 'analisando',
    })
  })

  it('Terminal com conversa: aceita não é entregue até o rollout provar', async () => {
    terminals.set(CHILD, { submit: 'accepted' })
    const handoffId = seed()
    const requestId = ask(handoffId)
    const res = await callAs(MOTHER, 'handoff_answer', { handoffId, requestId, text: 'zod' })
    expect(res.delivery).toBe('queued')
    expect(res.deliveryDetail).toMatch(/fila do Codex/)
    expect(submitted).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(POLL_MS * 40)
    expect(ledger()).toMatchObject([{ outcome: 'queued' }])
    proved = [submitted[0].text]
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(ledger()).toMatchObject([{ outcome: 'delivered' }])
  })

  it.each([
    ['sem conversa ainda', null],
    ['CLI com erro', { submit: 'rejected' as const }],
  ])('Terminal %s: undelivered, e o pedido volta a ficar aberto', async (_name, terminal) => {
    if (terminal) terminals.set(CHILD, terminal)
    const handoffId = seed()
    const requestId = ask(handoffId)
    const res = await callAs(MOTHER, 'handoff_answer', { handoffId, requestId, text: 'zod' })
    expect(res.delivery).toBe('undelivered')
    expect(res).toMatchObject({
      status: 'needs_input',
      requestStatus: 'open',
      openRequestIds: [requestId],
      deliveryDetail: expect.stringMatching(/voltou a ficar aberto/),
    })
    expect(requestStore.get(requestId)).toMatchObject({ status: 'open', answer: null })
    expect(await callAs(MOTHER, 'handoff_result', { handoffId })).toMatchObject({
      undelivered: [{ text: 'zod', requestId, resend: true }],
    })
    // A mãe leu a recusa no retorno: nada a acorda.
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(ledger()).toMatchObject([{ outcome: 'no_screen' }])

    // Com o canal de volta, a mesma resposta sai.
    terminals.set(CHILD, { submit: 'accepted' })
    submitted = []
    const again = await callAs(MOTHER, 'handoff_answer', { handoffId, requestId, text: 'zod' })
    expect(again).toMatchObject({ requestStatus: 'answered', delivery: 'queued' })
    expect(submitted.map((m) => m.id)).toEqual([CHILD])
  })

  it('CLI travou: undelivered e o ledger guarda a dúvida', async () => {
    terminals.set(CHILD, { submit: 'uncertain' })
    const handoffId = seed()
    const requestId = ask(handoffId)
    const res = await callAs(MOTHER, 'handoff_answer', { handoffId, requestId, text: 'zod' })
    expect(res.delivery).toBe('undelivered')
    expect(res.deliveryDetail).toMatch(/[Nn]ão reenvie/)
    expect(ledger()).toMatchObject([{ outcome: 'held', detail: 'maybe-undelivered' }])
  })

  it('repetir a resposta não entrega de novo nem afirma entrega', async () => {
    const child = native(CHILD)
    const handoffId = seed()
    const args = { handoffId, requestId: ask(handoffId), text: 'zod' }
    await callAs(MOTHER, 'handoff_answer', args)
    const again = await callAs(MOTHER, 'handoff_answer', args)
    expect(child.send).toHaveBeenCalledTimes(1)
    expect(again).not.toHaveProperty('delivery')
    expect(again.deliveryDetail).toMatch(/não foi reenviada/)
  })
})

describe('handoff_message para filha Codex', () => {
  it('Chat ocioso entrega e responde o único pedido aberto', async () => {
    const child = native(CHILD)
    const handoffId = seed()
    ask(handoffId)
    const res = await callAs(MOTHER, 'handoff_message', { handoffId, text: 'zod\x1b[201~' })
    expect(res).toMatchObject({ status: 'running', delivered: true, delivery: 'delivered' })
    expect(child.send).toHaveBeenCalledWith('zod[201~')
  })

  it.each(['native', 'terminal'])('%s ocupada: queued não afirma delivered', async (kind) => {
    if (kind === 'native') native(CHILD, 'working')
    else terminals.set(CHILD, { submit: 'accepted' })
    const res = await callAs(MOTHER, 'handoff_message', { handoffId: seed(), text: 'status?' })
    expect(res).toMatchObject({ delivered: false, queued: true, delivery: 'queued' })
    expect(res.deliveryDetail).toBeTruthy()
  })

  it('Terminal sem conversa: erro, e a pergunta continua aberta', async () => {
    const handoffId = seed()
    ask(handoffId)
    await expect(callAs(MOTHER, 'handoff_message', { handoffId, text: 'zod' })).rejects.toThrow(
      /Não deu para entregar/,
    )
    expect(handoffStore.get(handoffId)?.status).toBe('needs_input')
  })

  it('Terminal trocando de conversa: as duas tools dizem que está na fila, e por quê', async () => {
    terminals.set(CHILD, { held: 'thread-ambiguous' })
    const handoffId = seed()
    const requestId = ask(handoffId)
    const res = await callAs(MOTHER, 'handoff_answer', { handoffId, requestId, text: 'zod' })
    expect(res.delivery).toBe('queued')
    expect(res.deliveryDetail).toMatch(/primeiro turno/)
    const sent = await callAs(MOTHER, 'handoff_message', { handoffId, text: 'oi' })
    expect(sent).toMatchObject({ delivered: false, delivery: 'queued' })
    expect(sent.deliveryDetail).toMatch(/primeiro turno/)
    expect(submitted).toEqual([])
    expect(ledger().at(-1)).toMatchObject({ outcome: 'held', detail: 'thread-ambiguous' })
    terminals.set(CHILD, { submit: 'accepted' })
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(submitted.map((s) => s.text)).toEqual([expect.stringContaining('zod')])
  })

  it('Terminal sem como saber a conversa: as duas tools dizem por que não foi', async () => {
    terminals.set(CHILD, { refused: 'mais de uma conversa' })
    const handoffId = seed()
    const requestId = ask(handoffId)
    await expect(callAs(MOTHER, 'handoff_message', { handoffId, text: 'zod' })).rejects.toThrow(
      /Não deu para entregar: mais de uma conversa/,
    )
    const res = await callAs(MOTHER, 'handoff_answer', { handoffId, requestId, text: 'zod' })
    expect(res.delivery).toBe('undelivered')
    expect(res.deliveryDetail).toMatch(/mais de uma conversa/)
  })

  it('CLI travou: undelivered, e a pergunta continua aberta', async () => {
    terminals.set(CHILD, { submit: 'uncertain' })
    const handoffId = seed()
    ask(handoffId)
    const res = await callAs(MOTHER, 'handoff_message', { handoffId, text: 'zod' })
    expect(res).toMatchObject({ status: 'needs_input', delivered: false, delivery: 'undelivered' })
  })
})

describe('aviso à mãe Codex', () => {
  const settle = () => vi.advanceTimersByTimeAsync(0)

  it('Terminal trocando de conversa: o aviso espera e chega depois', async () => {
    terminals.set(MOTHER, { held: 'thread-ambiguous' })
    const handoffId = seed()
    await callAs(CHILD, 'handoff_ask', { handoffId, question: 'qual lib?' })
    await settle()
    expect(ledger()).toMatchObject([{ outcome: 'held', detail: 'thread-ambiguous' }])
    terminals.set(MOTHER, { submit: 'accepted' })
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(submitted.map((s) => s.id)).toEqual([MOTHER])
    proved = submitted.map((s) => s.text)
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(ledger()).toMatchObject([{ outcome: 'delivered' }])
  })

  it('Terminal sem como saber a conversa: o ledger guarda o motivo', async () => {
    terminals.set(MOTHER, { refused: 'mais de uma conversa' })
    const handoffId = seed()
    await callAs(CHILD, 'handoff_ask', { handoffId, question: 'qual lib?' })
    await settle()
    expect(ledger()).toMatchObject([{ outcome: 'no_screen', detail: 'mais de uma conversa' }])
  })

  it('Chat: a pergunta da filha abre um turno na mãe', async () => {
    const mother = native(MOTHER)
    const handoffId = seed()
    await callAs(CHILD, 'handoff_ask', { handoffId, question: 'qual lib?' })
    await settle()
    expect(mother.send).toHaveBeenCalledWith(expect.stringContaining('qual lib?'))
    expect(ledger()).toMatchObject([{ reason: 'asked', outcome: 'delivered' }])
  })

  it('Terminal: cada aviso fecha no ledger, inclusive o que chega com outro já aceito', async () => {
    terminals.set(MOTHER, { submit: 'accepted' })
    const handoffId = seed()
    await callAs(CHILD, 'handoff_ask', { handoffId, question: 'qual lib?' })
    await settle()
    await callAs(CHILD, 'handoff_report', { handoffId, summary: 'pronto' })
    await settle()
    // O aceito não muda mais: o segundo é outro envelope e espera a vez.
    expect(submitted).toHaveLength(1)
    expect(ledger().map((r) => r.outcome)).toEqual(['queued', 'queued'])

    proved = [submitted[0].text]
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(ledger().map((r) => r.outcome)).toEqual(['delivered', 'queued'])
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(submitted).toHaveLength(2)
    expect(submitted[1].text).toContain('pronto')
    proved.push(submitted[1].text)
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(ledger().map((r) => r.outcome)).toEqual(['delivered', 'delivered'])
  })

  it('Terminal sem conversa: no_screen, e handoff_wait ainda devolve o aviso', async () => {
    const handoffId = seed()
    await callAs(CHILD, 'handoff_ask', { handoffId, question: 'qual lib?' })
    await settle()
    expect(ledger()).toMatchObject([{ outcome: 'no_screen' }])
    expect(await callAs(MOTHER, 'handoff_wait', { waitSeconds: 0 })).toMatchObject({
      updates: [{ handoffId, reason: 'asked', body: 'qual lib?' }],
    })
  })
})

describe('mensagem da mãe que termina sem entrega', () => {
  const EXPIRE = PROMPT_TTL_MS + POLL_MS
  type Lost = { text: string; requestId: string | null; reason: string; at: number; resend: boolean }
  const lost = async (handoffId: string) => {
    const result = await callAs(MOTHER, 'handoff_result', { handoffId })
    const { items } = (await callAs(MOTHER, 'handoff_list', {})) as {
      items: Array<{ undelivered?: Lost[] }>
    }
    expect(items[0].undelivered?.map((l) => l.reason)).toEqual(
      (result.undelivered as Lost[] | undefined)?.map((l) => l.reason),
    )
    return result.undelivered as Lost[] | undefined
  }
  const notices = () => submitted.filter((s) => s.id === MOTHER).map((s) => s.text)
  // A CLI demora mais que a janela do retorno, e só então responde.
  const slowAnswer = async (submit: CliSubmit, tool = 'handoff_answer') => {
    terminals.set(MOTHER, { submit: 'accepted' })
    terminals.set(CHILD, { submit, delay: 30_000 })
    const handoffId = seed()
    const requestId = ask(handoffId)
    const call = callAs(MOTHER, tool, { handoffId, requestId, text: 'zod' })
    await vi.advanceTimersByTimeAsync(20_000)
    expect(await call).toMatchObject({ requestStatus: 'answered', delivery: 'queued' })
    await vi.advanceTimersByTimeAsync(10_000)
    return { handoffId, requestId }
  }

  it.each(['handoff_answer', 'handoff_message'])(
    '%s recusada depois do retorno: reabre o pedido e avisa a mãe uma vez',
    async (tool) => {
      const { handoffId, requestId } = await slowAnswer('rejected', tool)
      expect(await lost(handoffId)).toMatchObject([
        { text: 'zod', requestId, resend: true, reason: expect.stringMatching(/canal seguro/) },
      ])
      expect(requestStore.get(requestId)?.status).toBe('open')
      expect(notices()).toEqual([expect.stringMatching(/reason="undelivered"[^]*zod/)])
      proved = notices()
      await vi.advanceTimersByTimeAsync(EXPIRE)
      expect(notices()).toHaveLength(1)
    },
  )

  it('sem confirmação depois do retorno: avisa sem mandar reenviar, e o pedido fica', async () => {
    const { handoffId, requestId } = await slowAnswer('uncertain')
    expect(await lost(handoffId)).toMatchObject([{ resend: false }])
    expect(requestStore.get(requestId)?.status).toBe('answered')
    expect(notices()).toEqual([expect.stringMatching(/[Nn]ão reenvie/)])
  })

  const holdChild = () => {
    terminals.set(MOTHER, { submit: 'accepted' })
    terminals.set(CHILD, { held: 'thread-ambiguous' })
    const handoffId = seed()
    return { handoffId, requestId: ask(handoffId) }
  }

  it('resposta que expira: o pedido reabre e a mãe é avisada uma vez', async () => {
    const { handoffId, requestId } = holdChild()
    const res = await callAs(MOTHER, 'handoff_answer', { handoffId, requestId, text: 'zod' })
    expect(res.deliveryDetail).toMatch(/quando a conversa abrir.*avisada se ela expirar/)
    expect(await lost(handoffId)).toBeUndefined()

    await vi.advanceTimersByTimeAsync(EXPIRE)
    expect(await lost(handoffId)).toEqual([
      { text: 'zod', requestId, reason: expect.stringMatching(/30 min/), at: expect.any(Number), resend: true },
    ])
    expect(requestStore.get(requestId)).toMatchObject({ status: 'open', answer: null })
    expect(handoffStore.get(handoffId)?.status).toBe('needs_input')
    expect(notices()).toHaveLength(1)
    expect(notices()[0]).toMatch(/reason="undelivered"/)
    expect(notices()[0]).toMatch(/zod/)
    expect(notices()[0]).toMatch(/handoff_answer/)

    proved = notices()
    await vi.advanceTimersByTimeAsync(EXPIRE * 2)
    expect(notices()).toHaveLength(1)

    // Responder de novo, com o mesmo texto, entrega de verdade.
    terminals.set(CHILD, { submit: 'accepted' })
    const again = await callAs(MOTHER, 'handoff_answer', { handoffId, requestId, text: 'zod' })
    expect(again).toMatchObject({ requestStatus: 'answered', delivery: 'queued' })
    expect(submitted.at(-1)).toMatchObject({ id: CHILD, text: expect.stringContaining('zod') })
    expect(await lost(handoffId)).toBeUndefined()
  })

  it('handoff_message que expira: fica visível, e o pedido que ela fechou reabre', async () => {
    const { handoffId, requestId } = holdChild()
    await callAs(MOTHER, 'handoff_message', { handoffId, text: 'use zod' })
    expect(requestStore.get(requestId)?.status).toBe('answered')
    await vi.advanceTimersByTimeAsync(EXPIRE)
    expect(await lost(handoffId)).toMatchObject([{ text: 'use zod', requestId, resend: true }])
    expect(requestStore.get(requestId)?.status).toBe('open')
    expect(notices()).toHaveLength(1)
  })

  it('Chat ocupado por mais de 30 min: a mensagem avulsa também é avisada', async () => {
    terminals.set(MOTHER, { submit: 'accepted' })
    native(CHILD, 'working')
    const handoffId = seed()
    await callAs(MOTHER, 'handoff_message', { handoffId, text: 'pare no passo 2' })
    await vi.advanceTimersByTimeAsync(EXPIRE)
    expect(await lost(handoffId)).toMatchObject([
      { text: 'pare no passo 2', requestId: null, resend: true },
    ])
    expect(notices()).toEqual([expect.stringMatching(/handoff_message[^]*pare no passo 2/)])
    expect(handoffStore.get(handoffId)?.status).toBe('running')
  })

  it('duas perdidas com a mãe ocupada: um envelope conta as duas', async () => {
    const { handoffId } = holdChild()
    const mother = native(MOTHER, 'working')
    await callAs(MOTHER, 'handoff_message', { handoffId, text: 'primeira' })
    await callAs(MOTHER, 'handoff_message', { handoffId, text: 'segunda' })
    await vi.advanceTimersByTimeAsync(EXPIRE)
    mother.state.status = 'idle'
    queue.onTurnEnded(MOTHER)
    await vi.advanceTimersByTimeAsync(SETTLE_MS)
    expect(mother.send).toHaveBeenCalledTimes(1)
    expect(mother.send.mock.calls[0][0]).toMatch(/primeira[^]*segunda/)
  })

  it('o aviso perdido não gera outro aviso', async () => {
    const { handoffId, requestId } = holdChild()
    terminals.set(MOTHER, { held: 'thread-ambiguous' })
    await callAs(MOTHER, 'handoff_answer', { handoffId, requestId, text: 'zod' })
    await vi.advanceTimersByTimeAsync(EXPIRE * 4)
    expect(ledger().map((r) => [r.reason, r.outcome])).toEqual([
      ['answered', 'expired'],
      ['undelivered', 'expired'],
    ])
    expect(await lost(handoffId)).toHaveLength(1)
  })

  it('cancelada pelo usuário: aparece em handoff_result, reabre o pedido e não acorda a mãe', async () => {
    const { handoffId, requestId } = holdChild()
    await callAs(MOTHER, 'handoff_answer', { handoffId, requestId, text: 'zod' })
    queue.cancel(queue.snapshot().items[0].id)
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(await lost(handoffId)).toMatchObject([
      { text: 'zod', reason: expect.stringMatching(/descartada/) },
    ])
    expect(requestStore.get(requestId)?.status).toBe('open')
    expect(notices()).toEqual([])
  })

  it('resposta do usuário a um pedido só dele: volta para a fila dele, sem acordar a mãe', async () => {
    const { handoffId } = holdChild()
    const request = handoffStore.ask(handoffId, { question: 'apago?', risk: 'destructive_data' }, CHILD).request!
    await deliverAnswer(requestStore.answerRequest(request.id, { text: 'sim', by: 'human' }))
    await vi.advanceTimersByTimeAsync(EXPIRE)
    expect(requestStore.get(request.id)).toMatchObject({ status: 'open', resolver: 'human_only' })
    expect(await lost(handoffId)).toMatchObject([{ text: 'sim', requestId: request.id }])
    expect(notices()).toEqual([])
  })

  it('sessão da filha encerrada: avisa sem mandar reenviar, e some se a conversa voltar', async () => {
    const { handoffId, requestId } = holdChild()
    await callAs(MOTHER, 'handoff_answer', { handoffId, requestId, text: 'zod' })
    queue.onSessionExit(CHILD)
    await vi.advanceTimersByTimeAsync(AWAITING_NOTICE_MS + POLL_MS)
    expect(await lost(handoffId)).toMatchObject([{ resend: false }])
    expect(notices()).toEqual([expect.stringMatching(/encerrou[^]*[Nn]ão reenvie/)])
    // Ainda pode entrar: reabrir faria a filha receber duas respostas.
    expect(requestStore.get(requestId)?.status).toBe('answered')

    proved = notices()
    terminals.set(CHILD, { submit: 'accepted' })
    queue.onSessionLive(CHILD, [CHILD])
    await vi.advanceTimersByTimeAsync(POLL_MS)
    proved = submitted.map((s) => s.text)
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(ledger()[0]).toMatchObject({ reason: 'answered', outcome: 'delivered' })
    expect(await lost(handoffId)).toBeUndefined()
    expect(notices()).toHaveLength(1)
  })
})

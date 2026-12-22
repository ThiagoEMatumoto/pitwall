/** @vitest-environment node */
// Unit dos handlers MCP do canal bidirecional de handoff (handoff_message /
// handoff_ask / enriquecimento do handoff_result). DB better-sqlite3 real (tmp),
// electron mockado, e os seams externos (inject.ts, pty-manager, session-activity)
// mockados — o foco é o contrato dos guards e da transição de status.
import { EventEmitter } from 'node:events'
import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', async () => {
  const { mkdtempSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = mkdtempSync(join(tmpdir(), 'mcp-handoff-comms-test-'))
  return {
    app: { getPath: () => dir, getVersion: () => '0.0.0-test' },
    BrowserWindow: { getAllWindows: () => [] },
  }
})

// Seam de injeção: espiamos a entrega sem tocar num PTY real.
const injectIntoChild = vi.fn()
vi.mock('../handoff/inject', () => ({
  injectIntoChild: (id: string, text: string) => injectIntoChild(id, text),
  formatPtyInjection: (s: string) => s,
}))

// PTY vivo? controlável por teste.
const isRunning = vi.fn((_id: string) => true)
vi.mock('../pty-manager', () => ({
  ptyManager: { isRunning: (id: string) => isRunning(id) },
}))

// Atividade ao vivo da filha: snapshot fixo pro enriquecimento do handoff_result.
vi.mock('../session-activity', () => ({
  getActivityFor: () => ({
    status: 'working',
    lastActivityAt: 123,
    lastText: 'editando arquivo',
    tokens: { output: 10, context: 200 },
  }),
}))

import { app } from 'electron'
import { closeDb, getDb } from '../db'
import * as handoffStore from '../handoff-store'
import { tuiMenuWatch } from '../tui-menu-watch'
import { onSessionLinkPulse } from '../session-link-pulse'
import { setSpawnHandoffChild, setWakeHandoffChild } from '../handoff/spawn-child'
import { sweepInFlightHandoffs } from '../handoff/boot-sweep'
import * as transcript from '../transcript-path'
import { setHandoffWakeQueue } from '../handoff/handoff-wake'
import { clearConversationHibernated, markHibernated } from '../hibernate/hibernated-store'
import type { SendPromptInput, SendPromptResult } from '../../../../shared/types/send-prompt'
import type { Session } from '../../../../shared/types/ipc'
import type { SessionLinkPulse } from '../../../../shared/types/session-link-pulse'
import {
  buildTools,
  type McpNotify,
  type McpRequestContext,
  type ToolDef,
  type ToolResult,
} from './tools'

function makeNotify(): McpNotify {
  return {
    broadcast: () => {},
    affectedObjectives: () => {},
    affectedObjectivesForFeatureLinks: () => {},
  }
}

let tools: ToolDef[]

function tool(name: string): ToolDef {
  const def = tools.find((t) => t.name === name)
  if (!def) throw new Error(`tool not registered: ${name}`)
  return def
}

function call<T>(name: string, args: unknown): T {
  return (tool(name).handler(args) as ToolResult).structuredContent as T
}

// Mesma bateria de tools, mas com o carimbo de identidade que o app põe no spawn
// (?s=<sessions.id>) — é ele que diz QUEM está chamando.
function callAs<T>(callerSessionId: string | null, name: string, args: unknown): T {
  const ctx: McpRequestContext = { motherSessionId: callerSessionId }
  const def = buildTools(makeNotify(), ctx).find((t) => t.name === name)
  if (!def) throw new Error(`tool not registered: ${name}`)
  return (def.handler(args) as ToolResult).structuredContent as T
}

async function callAsync<T>(name: string, args: unknown): Promise<T> {
  return ((await tool(name).handler(args)) as ToolResult).structuredContent as T
}

// Telas REAIS do claude 2.1.286 no espelho headless de produção (o singleton que
// o handoff_message consulta): o guard lê o ScreenScan que o produtor devolve.
const FIXTURES = join(__dirname, '..', '..', '..', '..', 'shared', 'tui', '__fixtures__')
const IDLE_SCREEN = readFileSync(join(FIXTURES, 'claude-2.1.286-idle-prompt.ansi'), 'utf8')
const PERMISSION_SCREEN = readFileSync(
  join(FIXTURES, 'claude-2.1.286-permission-bash.ansi'),
  'utf8',
)
const fakePty = new EventEmitter() as EventEmitter & { write(): void }
fakePty.write = () => {}
tuiMenuWatch.attach(fakePty, (id) => (id.startsWith('codex') ? null : { ccSessionId: `cc-${id}` }))

function showScreen(sessionId: string, ansi: string): void {
  fakePty.emit('exit', { sessionId, exitCode: 0 })
  fakePty.emit('spawn', { sessionId, cols: 80, rows: 24 })
  fakePty.emit('data', { sessionId, data: ansi })
}

// Cria um handoff running com filha atrelada (sessions.id + cc_session_id).
function seedRunningHandoff(childSessionId = 's-child'): string {
  if (!childSessionId.startsWith('codex')) showScreen(childSessionId, IDLE_SCREEN)
  const db = getDb()
  db.prepare(
    `INSERT OR IGNORE INTO projects (id, name, created_at, updated_at) VALUES ('p1','P1',?,?)`,
  ).run(Date.now(), Date.now())
  db.prepare(
    `INSERT OR IGNORE INTO repos (id, project_id, label, path, position, created_at) VALUES ('r1','p1','R1','/tmp/r1',0,?)`,
  ).run(Date.now())
  db.prepare(
    `INSERT INTO sessions (id, repo_id, cc_session_id, status, started_at) VALUES (?, 'r1', ?, 'running', ?)`,
  ).run(childSessionId, `cc-${childSessionId}`, Date.now())
  const h = handoffStore.create({
    targetRepoId: 'r1',
    task: 't',
    composedPrompt: 'p',
  })
  handoffStore.approve(h.id, {})
  handoffStore.markRunning(h.id, childSessionId)
  return h.id
}

beforeEach(() => {
  tools = buildTools(makeNotify())
  injectIntoChild.mockClear()
  isRunning.mockClear()
  isRunning.mockReturnValue(true)
  // Limpa handoffs/sessions entre casos (DB persiste no processo).
  const db = getDb()
  db.prepare('DELETE FROM handoffs').run()
  db.prepare('DELETE FROM sessions').run()
})

afterAll(() => {
  closeDb()
  rmSync(app.getPath('userData'), { recursive: true, force: true })
})

describe('handoff_ask (filha → mãe)', () => {
  it('grava a pergunta e move pra needs_input', () => {
    const id = seedRunningHandoff()
    const res = call<{ status: string; pendingQuestion: string }>('handoff_ask', {
      handoffId: id,
      question: 'qual lib de validação?',
    })
    expect(res.status).toBe('needs_input')
    expect(res.pendingQuestion).toBe('qual lib de validação?')
  })

  it('404 quando o handoff não existe', () => {
    expect(() => call('handoff_ask', { handoffId: 'nope', question: 'x' })).toThrow(
      /não encontrado/,
    )
  })
})

describe('handoff_message (mãe → filha)', () => {
  it('entrega a mensagem, retoma a filha (needs_input → running) e espia inject', async () => {
    const id = seedRunningHandoff()
    handoffStore.ask(id, 'pergunta')
    const res = await callAsync<{ status: string; delivered: boolean; delivery: string }>(
      'handoff_message',
      { handoffId: id, text: 'use zod' },
    )
    expect(res).toMatchObject({ delivered: true, delivery: 'delivered' })
    expect(res.status).toBe('running')
    expect(injectIntoChild).toHaveBeenCalledWith('s-child', 'use zod')
  })

  it('menu de permissão aberto na tela da filha: recusa sem escrever e mantém a pergunta', async () => {
    const id = seedRunningHandoff('s-menu')
    handoffStore.ask(id, 'pergunta')
    showScreen('s-menu', PERMISSION_SCREEN)
    await expect(callAsync('handoff_message', { handoffId: id, text: 'status?' })).rejects.toThrow(
      /menu aberto/,
    )
    expect(injectIntoChild).not.toHaveBeenCalled()
    expect(handoffStore.get(id)?.status).toBe('needs_input')
  })

  it('filha sem espelho da tela (Codex): recusa — o Enter aprovaria o overlay', async () => {
    const id = seedRunningHandoff('codex-child')
    await expect(callAsync('handoff_message', { handoffId: id, text: 'status?' })).rejects.toThrow(
      /espelho da tela/,
    )
    expect(injectIntoChild).not.toHaveBeenCalled()
  })

  it('tira caracteres de controle: um ESC[201~ não fecha o paste antes da hora', async () => {
    const id = seedRunningHandoff()
    await callAsync('handoff_message', { handoffId: id, text: 'oi\x1b[201~\x1b[Bfim\nlinha' })
    expect(injectIntoChild).toHaveBeenCalledWith('s-child', 'oi[201~[Bfim\nlinha')
  })

  it('404 quando o handoff não existe', () => {
    expect(() => call('handoff_message', { handoffId: 'nope', text: 'x' })).toThrow(
      /não encontrado/,
    )
  })

  it('rejeita quando o status não é in-flight (ex.: done)', () => {
    const id = seedRunningHandoff()
    handoffStore.report(id, 'concluído')
    expect(() => call('handoff_message', { handoffId: id, text: 'x' })).toThrow(
      /não está em andamento/,
    )
    expect(injectIntoChild).not.toHaveBeenCalled()
  })

  it('rejeita quando a PTY da filha está morta', () => {
    const id = seedRunningHandoff()
    isRunning.mockReturnValue(false)
    expect(() => call('handoff_message', { handoffId: id, text: 'x' })).toThrow(
      /não está mais viva/,
    )
    expect(injectIntoChild).not.toHaveBeenCalled()
  })
})

// A filha concluída que hibernou não tem processo: o SendMessage nativo não a
// alcança. handoff_message a acorda (seam do resume) e entrega pela fila on-idle.
// O estado sai dos produtores: handoffStore.report, markHibernated e, no seam, as
// mesmas escritas do resumeHandoffChild (linha nova da conversa, marca limpa,
// vínculo re-apontado).
describe('handoff_message para a filha concluída que dorme', () => {
  const ASLEEP = 's-dorme'
  const WOKEN = 's-acordada'
  const MOTHER = 's-mae-dorme'
  let handoffId: string
  let wake: ReturnType<typeof vi.fn<(id: string) => Session>>
  let queueSend: ReturnType<typeof vi.fn<(input: SendPromptInput) => Promise<SendPromptResult>>>
  let wokenAlive: boolean

  function wakeAsResumeDoes(id: string): Session {
    const db = getDb()
    db.prepare(
      `INSERT INTO sessions (id, repo_id, cc_session_id, title, title_source, status, started_at)
       VALUES (?, 'r1', ?, 'otavio-dorme', 'manual', 'running', ?)`,
    ).run(WOKEN, `cc-${ASLEEP}`, Date.now())
    clearConversationHibernated(db, `cc-${ASLEEP}`)
    handoffStore.adoptResumedConversation([ASLEEP], WOKEN)
    wokenAlive = true
    showScreen(WOKEN, IDLE_SCREEN)
    expect(id).toBe(handoffId)
    return { id: WOKEN } as Session
  }

  beforeEach(() => {
    handoffId = seedRunningHandoff(ASLEEP)
    const db = getDb()
    db.prepare(
      `INSERT INTO sessions (id, repo_id, title, title_source, status, started_at)
       VALUES (?, 'r1', 'mae', 'manual', 'running', ?)`,
    ).run(MOTHER, Date.now())
    db.prepare("UPDATE sessions SET title = 'otavio-dorme', title_source = 'manual' WHERE id = ?").run(
      ASLEEP,
    )
    handoffStore.setMother(handoffId, MOTHER)
    handoffStore.report(handoffId, 'entregue')
    markHibernated(db, ASLEEP)
    wokenAlive = false
    isRunning.mockImplementation((id) => id === MOTHER || (id === WOKEN && wokenAlive))
    wake = vi.fn(wakeAsResumeDoes)
    setWakeHandoffChild(wake)
    queueSend = vi.fn(async () => ({ ok: true, delivered: true }) as SendPromptResult)
    setHandoffWakeQueue({ send: queueSend, replaceText: () => false, cancel: () => false })
  })

  afterEach(() => setHandoffWakeQueue(null))

  type Woken = { status: string; woke: boolean; delivered: boolean; queued: boolean; note: string }
  const message = (text = 'e o caso X?') =>
    (async () =>
      (await buildTools(makeNotify(), { motherSessionId: MOTHER })
        .find((t) => t.name === 'handoff_message')!
        .handler({ handoffId, text })) as ToolResult)().then((r) => r.structuredContent as Woken)

  describe('retomada explícita depois de reinício', () => {
    beforeEach(() => {
      const db = getDb()
      vi.spyOn(transcript, 'findTranscriptPath').mockReturnValue('/fake/transcript.jsonl')
      db.prepare('UPDATE sessions SET cc_session_id = ?, hibernated_at = NULL WHERE id = ?')
        .run('23456789-1234-4321-8432-123456789abc', ASLEEP)
      handoffStore.markRunning(handoffId, ASLEEP)
      sweepInFlightHandoffs(db)
      wake.mockImplementation((id) => {
        const session = wakeAsResumeDoes(id)
        handoffStore.markRunning(id, session.id)
        return session
      })
    })
    afterEach(() => { vi.restoreAllMocks() })

    it('só a mãe atual retoma e a mensagem vai para a nova PTY', async () => {
      const args = { handoffId, resumeInterrupted: true, text: 'status?\x1b[201~' }
      expect(callAs(MOTHER, 'handoff_result', { handoffId })).toMatchObject({
        canResumeForMessage: true,
      })
      expect(() => callAs(null, 'handoff_message', args)).toThrow('recusada')
      expect(() => callAs('anterior', 'handoff_message', args)).toThrow('recusada')
      await expect(message()).rejects.toThrow('interrupted')
      expect(wake).not.toHaveBeenCalled()
      const result = await buildTools(makeNotify(), { motherSessionId: MOTHER })
        .find(t => t.name === 'handoff_message')!.handler(args)
      expect(result.structuredContent).toMatchObject({ resumed: true, delivered: true })
      expect(handoffStore.get(handoffId)).toMatchObject({
        status: 'running', childSessionId: WOKEN, error: null,
      })
      expect(queueSend).toHaveBeenCalledWith(expect.objectContaining({
        sessionId: WOKEN, fromSessionId: MOTHER, when: 'on-idle',
      }))
      expect(queueSend.mock.calls[0][0].text).toContain('status?')
      expect(queueSend.mock.calls[0][0].text).not.toMatch(/concluído|\x1b/)
      expect(() => callAs(MOTHER, 'handoff_message', args)).toThrow('recusada')
      expect(() => callAs('anterior', 'handoff_message', { handoffId, text: 'oi' }))
        .toThrow('só a mãe')
      expect(wake).toHaveBeenCalledOnce()
    })

    it('preserva perguntas abertas durante o reinício e indica como responder', async () => {
      handoffStore.markRunning(handoffId, ASLEEP)
      const { request } = handoffStore.ask(handoffId, 'Qual tema?', ASLEEP)
      sweepInFlightHandoffs(getDb())
      const result = await buildTools(makeNotify(), { motherSessionId: MOTHER })
        .find((t) => t.name === 'handoff_message')!
        .handler({ handoffId, resumeInterrupted: true, text: 'Acompanhar a revisão' })
      expect(result.structuredContent).toMatchObject({
        status: 'needs_input',
        openRequestIds: [request!.id],
        warning: expect.stringContaining('handoff_answer'),
      })
    })

    it.each(['ended_by_user_at = 1', 'dismissed_at = 1', "error = 'substituída'"])(
      'não retoma quando %s', (change) => {
        getDb().prepare('UPDATE handoffs SET ' + change + ' WHERE id = ?').run(handoffId)
        expect(() => callAs(MOTHER, 'handoff_message', {
          handoffId, text: 'status?', resumeInterrupted: true,
        })).toThrow('recusada')
        expect(wake).not.toHaveBeenCalled()
      },
    )
  })

  it('filha Codex concluída sem processo acorda mesmo sem marca de hibernação', async () => {
    getDb()
      .prepare("UPDATE sessions SET provider = 'codex', hibernated_at = NULL WHERE id = ?")
      .run(ASLEEP)
    expect(handoffStore.get(handoffId)?.childAsleep).toBe(false)
    expect(await message()).toMatchObject({ woke: true, delivered: true, status: 'done' })
    expect(wake).toHaveBeenCalledOnce()
  })

  it('o seed é uma filha dormindo de verdade: done, vinculada, sem processo', () => {
    expect(handoffStore.get(handoffId)).toMatchObject({
      status: 'done',
      childSessionId: ASLEEP,
      childAsleep: true,
      endedByUserAt: null,
    })
  })

  it('acorda pelo seam e entrega pela fila; o handoff segue done e vinculado', async () => {
    const res = await message()

    expect(wake).toHaveBeenCalledWith(handoffId)
    expect(queueSend).toHaveBeenCalledTimes(1)
    const sent = queueSend.mock.calls[0][0]
    expect(sent).toMatchObject({ sessionId: WOKEN, when: 'on-idle', fromSessionId: MOTHER })
    expect(sent.text).toContain('e o caso X?')
    expect(res).toMatchObject({ status: 'done', woke: true, delivered: true, queued: false })
    // Não reabre: nenhuma escrita direta no PTY, nenhuma transição de status.
    expect(injectIntoChild).not.toHaveBeenCalled()
    expect(handoffStore.get(handoffId)).toMatchObject({
      status: 'done',
      childSessionId: WOKEN,
      childAsleep: false,
    })
    expect(handoffStore.listEvents(handoffId).map((e) => e.toStatus).at(-1)).toBe('done')
  })

  it('o retorno diz à mãe: responde por SendMessage, trabalho novo pede session_handoff', async () => {
    const { note } = await message()
    expect(note).toMatch(/SendMessage/)
    expect(note).toContain('otavio-dorme')
    expect(note).toMatch(/não foi reaberto/i)
    expect(note).toMatch(/session_handoff/)
  })

  it('a filha lê quem a acordou e como responder, antes do texto da mãe', async () => {
    await message('linha 1\nlinha 2')
    const { text } = queueSend.mock.calls[0][0]
    expect(text.indexOf('SendMessage')).toBeLessThan(text.indexOf('linha 1\nlinha 2'))
    expect(text).toContain('"mae"')
    expect(text).toMatch(/handoff_report/)
    expect(text).toContain(handoffId)
  })

  // Handoff done não registra progresso, pedido nem report novo: sem SendMessage, a
  // mãe só lê a resposta no lastText do handoff_result.
  it('mãe Codex: a filha responde na própria conversa e a mãe lê por handoff_result', async () => {
    getDb().prepare(`UPDATE sessions SET provider = 'codex' WHERE id = ?`).run(MOTHER)
    const { note } = await message()
    const { text } = queueSend.mock.calls[0][0]
    for (const t of [note, text]) {
      expect(t).not.toContain('SendMessage')
      expect(t).toContain('handoff_result')
    }
  })

  // A fila escreve o texto dentro de um bracketed-paste: um ESC[201~ vindo da mãe
  // fecharia o paste e o resto viraria tecla crua no prompt da filha.
  it('tira caracteres de controle do texto da mãe, como a entrega à filha viva', async () => {
    await message('oi\x1b[201~\x1b[Bfim\nlinha')
    const { text } = queueSend.mock.calls[0][0]
    expect(text).not.toContain('\x1b')
    expect(text).toContain('oi[201~[Bfim\nlinha')
  })

  it('fila segura (a TUI ainda sobe): o retorno diz que a mensagem entra depois', async () => {
    queueSend.mockResolvedValueOnce({
      ok: true,
      delivered: false,
      queued: { id: 'q1' } as never,
    })
    const res = await message()
    expect(res).toMatchObject({ status: 'done', woke: true, delivered: false, queued: true })
    expect(res.note).toMatch(/fila/)
  })

  it('encerrada pelo usuário: não acorda, e o retorno diz que foi ele quem encerrou', async () => {
    handoffStore.setEndedByUser(handoffId, true)
    await expect(message()).rejects.toThrow(/usuário encerrou/)
    expect(wake).not.toHaveBeenCalled()
    expect(queueSend).not.toHaveBeenCalled()
  })

  it('interrompida porque o usuário encerrou: mesmo aviso, sem acordar', async () => {
    const running = seedRunningHandoff('s-encerrada')
    handoffStore.setEndedByUser(running, true)
    handoffStore.failIfRunning(running, handoffStore.ENDED_BY_USER_ERROR)
    await expect(
      callAsync('handoff_message', { handoffId: running, text: 'x' }),
    ).rejects.toThrow(/usuário encerrou/)
    expect(wake).not.toHaveBeenCalled()
  })

  it('done sem a marca de hibernação (processo morreu por outro motivo): erro de sempre', async () => {
    clearConversationHibernated(getDb(), `cc-${ASLEEP}`)
    await expect(message()).rejects.toThrow(/não está em andamento \(status: done\)/)
    expect(wake).not.toHaveBeenCalled()
  })

  it('done com a PTY viva (o /exit ainda não saiu): erro de sempre, sem segundo processo', async () => {
    isRunning.mockReturnValue(true)
    await expect(message()).rejects.toThrow(/não está em andamento \(status: done\)/)
    expect(wake).not.toHaveBeenCalled()
  })

  it('o wake falha (transcript sumiu): diz o motivo e nada entra na fila', async () => {
    wake.mockImplementationOnce(() => {
      throw new Error('O transcript da sessão-filha não foi encontrado')
    })
    await expect(message()).rejects.toThrow(/não deu para acordar.*transcript/i)
    expect(queueSend).not.toHaveBeenCalled()
    expect(handoffStore.get(handoffId)).toMatchObject({ status: 'done', childAsleep: true })
  })

  it('acordou e a fila recusou: a mãe sabe que ela está viva e usa SendMessage', async () => {
    queueSend.mockResolvedValueOnce({ ok: false, error: 'menu-open' })
    await expect(message()).rejects.toThrow(/acordada.*não foi entregue.*SendMessage/s)
    expect(handoffStore.get(handoffId)).toMatchObject({ status: 'done', childSessionId: WOKEN })
  })

  it('acordou e o processo saiu antes de a TUI subir: nada entra na fila', async () => {
    wake.mockImplementationOnce((id) => {
      const session = wakeAsResumeDoes(id)
      wokenAlive = false
      return session
    })
    await expect(message()).rejects.toThrow(/não foi entregue/)
    expect(queueSend).not.toHaveBeenCalled()
  })
})

describe('handoff_progress durante needs_input (regressão: filha apagava a própria pergunta)', () => {
  it('preserva pergunta + status, grava o passo e devolve o bloqueio ainda aberto', () => {
    const id = seedRunningHandoff()
    call('handoff_ask', { handoffId: id, question: 'posso trocar o schema?' })
    const res = call<{
      status: string
      currentStep: string | null
      pendingQuestion?: string | null
      note?: string
    }>('handoff_progress', { handoffId: id, step: 'seguindo pelo caminho A' })

    expect(res.status).toBe('needs_input')
    expect(res.currentStep).toBe('seguindo pelo caminho A')
    expect(res.pendingQuestion).toBe('posso trocar o schema?')
    expect(res.note).toMatch(/ABERTA/)

    // E a mãe, ao polar, continua vendo a pergunta.
    const polled = call<{ status: string; pendingQuestion: string | null }>('handoff_result', {
      handoffId: id,
    })
    expect(polled.status).toBe('needs_input')
    expect(polled.pendingQuestion).toBe('posso trocar o schema?')
  })

  it('handoff_message (resposta da mãe) é o que encerra: needs_input → running', async () => {
    const id = seedRunningHandoff()
    call('handoff_ask', { handoffId: id, question: 'posso trocar o schema?' })
    call('handoff_progress', { handoffId: id, step: 'ainda esperando' })
    await callAsync('handoff_message', { handoffId: id, text: 'pode sim' })

    const polled = call<{
      status: string
      pendingQuestion: string | null
      currentStep: string
    }>('handoff_result', { handoffId: id })
    expect(polled.status).toBe('running')
    expect(polled.pendingQuestion).toBeNull()
    expect(polled.currentStep).toBe('ainda esperando')
  })
})

describe('handoff_report duplicado', () => {
  it('avisa e preserva o resultado original em vez de sumir em silêncio', () => {
    const id = seedRunningHandoff()
    const first = call<{ status: string; duplicate?: boolean }>('handoff_report', {
      handoffId: id,
      summary: 'resultado original',
    })
    expect(first.duplicate).toBeUndefined()

    const second = call<{
      status: string
      duplicate?: boolean
      warning?: string
    }>('handoff_report', { handoffId: id, summary: 'resultado repetido' })
    expect(second.status).toBe('done')
    expect(second.duplicate).toBe(true)
    expect(second.warning).toMatch(/já havia sido reportado/)
    expect(handoffStore.get(id)?.summary).toBe('resultado original')
  })
})

describe('handoff_result (enriquecido com atividade ao vivo)', () => {
  it('inclui liveStatus/lastText/tokens e pendingQuestion', () => {
    const id = seedRunningHandoff()
    handoffStore.ask(id, 'minha pergunta')
    const res = call<{
      status: string
      pendingQuestion: string | null
      liveStatus: string | null
      lastText: string | null
      tokens: { output: number; context: number } | null
    }>('handoff_result', { handoffId: id })
    expect(res.status).toBe('needs_input')
    expect(res.pendingQuestion).toBe('minha pergunta')
    expect(res.liveStatus).toBe('working')
    expect(res.lastText).toBe('editando arquivo')
    expect(res.tokens).toEqual({ output: 10, context: 200 })
  })
})

// Regressão: depois da passagem de bastão a ANTECESSORA continua viva com o
// handoffId antigo no contexto dela. Quando ela fecha o próprio turno chamando
// handoff_report, fecharia o card de um trabalho que agora é da SUCESSORA.
describe('posse do handoff (antecessora do bastão não fala pelo handoff)', () => {
  it('handoff_report da antecessora é RECUSADO e o handoff continua vivo', () => {
    const id = seedRunningHandoff('s-sucessora')
    expect(() =>
      callAs('s-antecessora', 'handoff_report', {
        handoffId: id,
        summary: 'terminei',
      }),
    ).toThrow(/já não é seu/)
    expect(handoffStore.get(id)!.status).toBe('running')
    expect(handoffStore.get(id)!.summary).toBeNull()
  })

  it('a recusa explica o que houve (passou o bastão) e para onde falar', () => {
    const id = seedRunningHandoff('s-sucessora')
    expect(() =>
      callAs('s-antecessora', 'handoff_report', {
        handoffId: id,
        summary: 'terminei',
      }),
    ).toThrow(/bastão[\s\S]*SendMessage/)
  })

  it('sucessora Codex: a recusa não manda usar SendMessage', () => {
    const id = seedRunningHandoff('s-sucessora')
    getDb().prepare(`UPDATE sessions SET provider = 'codex' WHERE id = 's-sucessora'`).run()
    expect(() =>
      callAs('s-antecessora', 'handoff_report', { handoffId: id, summary: 'terminei' }),
    ).toThrow(/bastão(?![\s\S]*SendMessage)/)
  })

  it('handoff_progress e handoff_ask da antecessora também são recusados', () => {
    const id = seedRunningHandoff('s-sucessora')
    expect(() => callAs('s-antecessora', 'handoff_progress', { handoffId: id, step: 'x' })).toThrow(
      /já não é seu/,
    )
    expect(() => callAs('s-antecessora', 'handoff_ask', { handoffId: id, question: 'q' })).toThrow(
      /já não é seu/,
    )
    const h = handoffStore.get(id)!
    expect(h.status).toBe('running')
    expect(h.currentStep).toBeNull()
    expect(h.pendingQuestion).toBeNull()
  })

  it('a filha ATUAL reporta normalmente', () => {
    const id = seedRunningHandoff('s-sucessora')
    const res = callAs<{ status: string }>('s-sucessora', 'handoff_report', {
      handoffId: id,
      summary: 'feito',
    })
    expect(res.status).toBe('done')
  })

  // Retrocompat: sem uma das duas identidades não há como distinguir "sessão
  // legada" de "passou o bastão" — e recusar aí quebraria handoffs em curso.
  it('chamador SEM carimbo (config MCP global/legada) segue funcionando', () => {
    const id = seedRunningHandoff('s-sucessora')
    const res = callAs<{ status: string }>(null, 'handoff_report', {
      handoffId: id,
      summary: 'feito por sessão legada',
    })
    expect(res.status).toBe('done')
  })

  // Sem filha atrelada a posse não recusa ninguém; quem recusa é a guarda de
  // transição do store (approved não admite done).
  it('handoff SEM filha atrelada passa pela posse e cai na guarda de transição', () => {
    const h = handoffStore.create({
      targetRepoId: 'r1',
      task: 't',
      composedPrompt: 'p',
    })
    handoffStore.approve(h.id, {})
    const call = () =>
      callAs<{ status: string }>('s-qualquer', 'handoff_report', {
        handoffId: h.id,
        summary: 'feito',
      })
    expect(call).toThrow(/report recusado/)
    expect(call).not.toThrow(/já não é seu/)
    expect(handoffStore.listEvents(h.id).at(-1)?.event).toBe('report_rejected')
  })
})

// Bolinha no mapa: cada handler que leva algo de uma sessão a outra avisa o
// barramento com from/to certos. Chamando os handlers reais, com o banco real.
describe('pulsos de link entre sessões (session-link-pulse)', () => {
  const pulses: SessionLinkPulse[] = []
  let clock = Date.now()
  let off: () => void = () => {}
  beforeEach(() => {
    pulses.length = 0
    // O barramento limita pulsos por par por segundo; cada caso começa numa janela nova.
    vi.useFakeTimers({ toFake: ['Date'] })
    clock += 60_000
    vi.setSystemTime(clock)
    off()
    off = onSessionLinkPulse((p) => pulses.push(p))
  })
  afterEach(() => vi.useRealTimers())
  afterAll(() => off())

  // Mãe e filha com nome (o rótulo do pulso sai de sessions.title).
  function seedFamily(): string {
    const id = seedRunningHandoff('s-filha')
    const db = getDb()
    db.prepare(
      `INSERT INTO sessions (id, repo_id, cc_session_id, title, status, started_at) VALUES ('s-mae', 'r1', 'cc-s-mae', 'mae', 'running', ?)`,
    ).run(Date.now())
    db.prepare(`UPDATE sessions SET title = 'otavio' WHERE id = 's-filha'`).run()
    db.prepare(`UPDATE handoffs SET mother_session_id = 's-mae' WHERE id = ?`).run(id)
    return id
  }
  const shape = (p: SessionLinkPulse) => [p.fromSessionId, p.toSessionId, p.kind]

  it('session_handoff: mãe → filha recém-criada, tipo task', () => {
    getDb()
      .prepare(
        `INSERT OR IGNORE INTO projects (id, name, created_at, updated_at) VALUES ('p1','P1',?,?)`,
      )
      .run(Date.now(), Date.now())
    getDb()
      .prepare(
        `INSERT OR IGNORE INTO repos (id, project_id, label, path, position, created_at) VALUES ('r1','p1','R1','/tmp/r1',0,?)`,
      )
      .run(Date.now())
    setSpawnHandoffChild(() => {
      getDb()
        .prepare(
          `INSERT INTO sessions (id, repo_id, title, status, started_at) VALUES ('s-nova', 'r1', 'nova', 'running', ?)`,
        )
        .run(Date.now())
      return { id: 's-nova' } as never
    })
    callAs('s-mae', 'session_handoff', { targetRepo: 'R1', task: 'investigar' })
    expect(pulses.map(shape)).toEqual([['s-mae', 's-nova', 'task']])
  })

  it('handoff_message: mãe → filha (message) e, com pergunta aberta, answer', async () => {
    const id = seedFamily()
    await callAsync('handoff_message', { handoffId: id, text: 'status?' })
    handoffStore.ask(id, 'qual lib?')
    await callAsync('handoff_message', { handoffId: id, text: 'zod' })
    expect(pulses.map(shape)).toEqual([
      ['s-mae', 's-filha', 'message'],
      ['s-mae', 's-filha', 'answer'],
    ])
    expect(pulses[0].label).toBe('mae → otavio: mensagem')
  })

  it('mensagem recusada pelo guard não pulsa (nada chegou)', async () => {
    const id = seedFamily()
    showScreen('s-filha', PERMISSION_SCREEN)
    await expect(callAsync('handoff_message', { handoffId: id, text: 'x' })).rejects.toThrow()
    expect(pulses).toEqual([])
  })

  it('handoff_ask / progress / report: filha → mãe', () => {
    const id = seedFamily()
    callAs('s-filha', 'handoff_ask', { handoffId: id, question: 'qual lib?' })
    callAs('s-filha', 'handoff_progress', { handoffId: id, step: 'lendo o código' })
    // Mesmo passo de novo não é notícia.
    callAs('s-filha', 'handoff_progress', { handoffId: id, step: 'lendo o código' })
    callAs('s-filha', 'handoff_report', { handoffId: id, summary: 'feito' })
    expect(pulses.map(shape)).toEqual([
      ['s-filha', 's-mae', 'question'],
      ['s-filha', 's-mae', 'progress'],
      ['s-filha', 's-mae', 'report'],
    ])
  })
})

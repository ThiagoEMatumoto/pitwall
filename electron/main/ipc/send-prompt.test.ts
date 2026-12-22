/** @vitest-environment node */
// Wiring da fila com o mundo real: uma PTY sem espelho headless (Codex, tracked só
// pelo status da PTY) não tem tela que prove caixa de input livre. O Codex abre
// overlay de aprovação (-a on-request) e a tela fica parada = 'idle'; um \r ali
// aprovaria o comando. 'quando terminar' tem de recusar, nunca escrever.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const seam = vi.hoisted(() => ({
  writes: [] as Array<{ id: string; text: string }>,
  mirrored: new Set<string>(),
  tracked: new Set<string>(),
  ptyStatus: 'idle' as string,
  // PTYs mortas (o resto está viva) e o cc de cada sessions.id.
  dead: new Set<string>(),
  ccOf: new Map<string, string>(),
  // Conversas de Terminal que a fila da CLI alcança.
  cliThreads: new Set<string>(),
  cliSent: [] as Array<{ id: string; text: string }>,
  ptyOn: new Map<string, Array<(e: never) => void>>(),
}))

vi.mock('../services/codex-queue', () => ({
  codexCliQueue: async (id: string) =>
    seam.cliThreads.has(id)
      ? {
          threadId: 'thread-1',
          submit: async (text: string) => {
            seam.cliSent.push({ id, text })
            return 'accepted'
          },
        }
      : null,
}))

vi.mock('../services/codex-thread', async (original) => ({
  ...(await original<typeof import('../services/codex-thread')>()),
  codexPriorSessions: (id: string) => (id === CODEX ? ['codex-anterior'] : []),
}))

vi.mock('electron', () => ({
  ipcMain: { handle: () => {} },
  webContents: { fromId: () => null },
}))
// O store da fila grava pelo writeDurably (pragma + transaction): o mock cobre o
// contrato do better-sqlite3 que ele usa, e as escritas da fila são aceitas.
vi.mock('../services/db', () => ({
  getDb: () => ({
    pragma: () => 1,
    transaction: (fn: () => unknown) => () => fn(),
    prepare: (sql: string) => ({
      get: (id: string) =>
        sql.includes('SELECT cc_session_id FROM sessions WHERE id = ?') && seam.ccOf.has(id)
          ? { cc_session_id: seam.ccOf.get(id) }
          : undefined,
      run: () => ({ changes: 1 }),
      all: () => [],
    }),
  }),
}))
vi.mock('../services/pty-manager', () => ({
  ptyManager: {
    isRunning: (id: string) => !seam.dead.has(id),
    getPid: () => 1,
    on: (event: string, fn: (e: never) => void) =>
      seam.ptyOn.set(event, [...(seam.ptyOn.get(event) ?? []), fn]),
  },
}))
vi.mock('../services/handoff/inject', () => ({
  injectIntoSession: (id: string, text: string) => seam.writes.push({ id, text }),
}))
vi.mock('../services/handoff-store', () => ({ getByChildSession: () => null }))
vi.mock('../services/notify', () => ({ broadcast: () => {} }))
vi.mock('../services/notifications', () => ({ notify: () => {} }))
vi.mock('../services/tui-menu-watch', () => ({
  tuiMenuWatch: {
    has: (id: string) => seam.mirrored.has(id),
    rescan: async () => ({ menu: null, inputPrompt: true, inputDirty: false, nonBlankLines: 3 }),
    ptyForCc: () => null,
  },
}))
vi.mock('../services/session-activity', () => ({
  buildSessionsFileIndex: () => new Map(),
  isPidAlive: () => true,
  mapStatus: () => 'idle',
  ptyStatusFor: () => seam.ptyStatus,
  sessionActivityService: { isPtyTracked: (id: string) => seam.tracked.has(id) },
  setPromptQueueTurnHook: () => {},
}))

import {
  promptQueue,
  registerSendPromptIpc,
  sendFromUser,
  sendWakingDormant,
  wakeParkedTargets,
} from './send-prompt'
import { nativeSessions } from '../services/codex-native'
import { DormantPanes, setDormantPanes } from '../services/dormant-panes'
import { onSessionLinkPulse } from '../services/session-link-pulse'
import type { SessionLinkPulse } from '../../../shared/types/session-link-pulse'

const CODEX = 'codex-pty'

beforeEach(() => {
  seam.writes.length = 0
  seam.mirrored.clear()
  seam.tracked = new Set([CODEX])
  seam.ptyStatus = 'idle'
  seam.dead.clear()
  seam.ccOf.clear()
  seam.cliThreads.clear()
  seam.cliSent.length = 0
  nativeSessions.clear()
  setDormantPanes(null)
})

describe('promptQueue wiring — PTY sem espelho (Codex)', () => {
  it('quando terminar com a tela parada (overlay de aprovação) recusa sem escrever', async () => {
    const res = await promptQueue.send({ sessionId: CODEX, text: 'segue', when: 'on-idle' })
    expect(res).toEqual({ ok: false, error: 'no-screen' })
    expect(seam.writes).toHaveLength(0)
    expect(promptQueue.snapshot().items).toHaveLength(0)
  })

  it('quando terminar com o Codex trabalhando também não enfileira', async () => {
    seam.ptyStatus = 'working'
    const res = await promptQueue.send({ sessionId: CODEX, text: 'segue', when: 'on-idle' })
    expect(res).toEqual({ ok: false, error: 'no-screen' })
    expect(promptQueue.snapshot().items).toHaveLength(0)
  })

  it('"enviar agora" também recusa: o \\r cairia no overlay de aprovação parado', async () => {
    const res = await promptQueue.send({ sessionId: CODEX, text: 'continue', when: 'now' })
    expect(res).toEqual({ ok: false, error: 'no-screen' })
    expect(seam.writes).toHaveLength(0)
  })

  it('"enviar agora" para claude sem espelho (status nativo) segue escrevendo', async () => {
    seam.tracked.clear()
    const res = await promptQueue.send({ sessionId: 'claude-pty', text: 'agora', when: 'now' })
    expect(res).toEqual({ ok: true, delivered: true })
    expect(seam.writes).toEqual([{ id: 'claude-pty', text: 'agora' }])
  })
})

describe('promptQueue wiring — Codex com canal', () => {
  it('Terminal com conversa: vai para a fila da CLI, nunca para o PTY', async () => {
    seam.cliThreads.add(CODEX)
    seam.ptyStatus = 'working'
    const res = await promptQueue.send({ sessionId: CODEX, text: 'segue', when: 'on-idle' })
    expect(res).toMatchObject({ ok: true, delivered: false, queued: { accepted: true } })
    expect(seam.cliSent).toEqual([{ id: CODEX, text: 'segue' }])
    expect(seam.writes).toHaveLength(0)
  })

  it('Chat nativo ocioso recebe por turn/start; com aprovação aberta fica segurada', async () => {
    const sent: string[] = []
    const client = { send: async (text: string) => void sent.push(text) }
    nativeSessions.set('native', { client, ready: Promise.resolve() } as never)
    seam.tracked.add('native')
    const input = { sessionId: 'native', text: 'oi', when: 'on-idle' } as const
    expect(await promptQueue.send(input)).toEqual({ ok: true, delivered: true })
    seam.ptyStatus = 'waiting'
    expect(await promptQueue.send(input)).toMatchObject({
      delivered: false,
      queued: { heldReason: 'menu-open' },
    })
    expect(sent).toEqual(['oi'])
    expect(seam.writes).toHaveLength(0)
  })
})

// A retomada no Terminal troca o sessions.id e o Codex não tem cc: é pela conversa que
// os itens de antes do kill acham a sessão nova.
describe('retomada de uma conversa do Codex', () => {
  it('o spawn do Terminal e o native-ready do Chat levam as sessões anteriores', () => {
    registerSendPromptIpc()
    const live = vi.spyOn(promptQueue, 'onSessionLive').mockImplementation(() => {})
    const emit = (event: string, e: object) =>
      seam.ptyOn.get(event)!.forEach((fn) => fn(e as never))
    emit('spawn', { sessionId: CODEX })
    emit('spawn', { sessionId: 'claude-pty' })
    emit('native-ready', { sessionId: 'native', prior: ['native-anterior'] })
    expect(live.mock.calls).toEqual([
      [CODEX, ['codex-anterior']],
      ['claude-pty', []],
      ['native', ['native-anterior']],
    ])
    live.mockRestore()
  })
})

describe('sessions:send-prompt — destino dormindo (lazy restore)', () => {
  function dormant(wakeTo: string | null, lazyRestore = true) {
    const requests: string[] = []
    const panes: DormantPanes = new DormantPanes({
      requestWake: (req) => {
        requests.push(req.ccSessionId)
        queueMicrotask(() =>
          panes.onWakeResult({
            requestId: req.requestId,
            sessionId: wakeTo,
            error: wakeTo ? undefined : 'resume-threw',
          }),
        )
        return true
      },
      isRunning: (id) => !seam.dead.has(id),
      screen: async () => ({ menu: null, inputPrompt: true, inputDirty: false }) as never,
      warn: () => {},
      readyPollMs: 1,
    })
    panes.setDormant([{ ccSessionId: 'cc-old', paneId: 'p1', title: 'api', repoId: null }])
    setDormantPanes(panes, () => lazyRestore)
    return requests
  }

  it('sessions.id sem PTY cuja conversa dorme: acorda e manda para o id novo', async () => {
    seam.dead.add('old-pty')
    seam.ccOf.set('old-pty', 'cc-old')
    seam.mirrored.add('new-pty')
    seam.tracked = new Set(['new-pty'])
    const requests = dormant('new-pty')

    const res = await sendWakingDormant({ sessionId: 'old-pty', text: 'segue', when: 'now' })

    expect(res).toEqual({ ok: true, delivered: true })
    expect(requests).toEqual(['cc-old'])
    expect(seam.writes.map((w) => w.id)).toEqual(['new-pty'])
  })

  it('recém-acordada ainda no turno do --resume: enfileira on-idle em vez de escrever', async () => {
    seam.dead.add('old-pty')
    seam.ccOf.set('old-pty', 'cc-old')
    seam.mirrored.add('new-pty')
    seam.tracked = new Set(['new-pty'])
    seam.ptyStatus = 'working'
    dormant('new-pty')

    const res = await sendWakingDormant({ sessionId: 'old-pty', text: 'segue', when: 'now' })

    expect(res).toMatchObject({ ok: true, delivered: false, queued: { sessionId: 'new-pty' } })
    expect(seam.writes).toEqual([])
    const queued = res.ok && !res.delivered ? res.queued.id : ''
    void promptQueue.cancel(queued)
  })

  it('wake falhou: erro wake-failed com o motivo, contador no snapshot, nada escrito', async () => {
    seam.dead.add('old-pty')
    seam.ccOf.set('old-pty', 'cc-old')
    dormant(null)
    const before = promptQueue.snapshot().counters.wakeFailed

    const res = await sendWakingDormant({ sessionId: 'old-pty', text: 'segue', when: 'now' })

    expect(res).toEqual({ ok: false, error: 'wake-failed', detail: 'resume-threw' })
    expect(promptQueue.snapshot().counters.wakeFailed).toBe(before + 1)
    expect(seam.writes).toEqual([])
  })

  it('item restaurado esperando conversa dormindo: acorda só as dormindo', async () => {
    const requests = dormant('new-pty')
    const targets = vi.spyOn(promptQueue, 'wakeTargets').mockReturnValue(['cc-old', 'cc-viva'])
    const surface = vi.spyOn(promptQueue, 'surfaceTarget')
    wakeParkedTargets()
    await new Promise((r) => setTimeout(r, 20))
    expect(requests).toEqual(['cc-old'])
    expect(surface).not.toHaveBeenCalled()
    targets.mockRestore()
    surface.mockRestore()
  })

  it('wake do item restaurado falhou: os itens ficam visíveis e o contador sobe', async () => {
    dormant(null)
    const before = promptQueue.snapshot().counters.wakeFailed
    const targets = vi.spyOn(promptQueue, 'wakeTargets').mockReturnValue(['cc-old'])
    const surface = vi.spyOn(promptQueue, 'surfaceTarget')
    wakeParkedTargets()
    await new Promise((r) => setTimeout(r, 20))
    expect(surface).toHaveBeenCalledWith('cc-old')
    expect(promptQueue.snapshot().counters.wakeFailed).toBe(before + 1)
    targets.mockRestore()
    surface.mockRestore()
  })

  it('sem pane dormindo para a conversa: not-running sem pedir wake', async () => {
    seam.dead.add('old-pty')
    seam.ccOf.set('old-pty', 'cc-outra')
    const requests = dormant('new-pty')

    const res = await sendWakingDormant({ sessionId: 'old-pty', text: 'segue', when: 'now' })

    expect(res).toEqual({ ok: false, error: 'not-running' })
    expect(requests).toEqual([])
  })

  it('pref sessions.lazyRestore desligada: not-running de antes, sem pedir wake', async () => {
    seam.dead.add('old-pty')
    seam.ccOf.set('old-pty', 'cc-old')
    const requests = dormant('new-pty', false)

    const res = await sendWakingDormant({ sessionId: 'old-pty', text: 'segue', when: 'now' })

    expect(res).toEqual({ ok: false, error: 'not-running' })
    expect(requests).toEqual([])
    expect(seam.writes).toEqual([])
  })
})

// O pulso mãe→filha marca a filha em segundo plano como "não lida". O @alias
// digitado pelo usuário na pane da mãe sai com a mãe como origem: sem dizer quem
// escreveu, a mensagem dele mesmo viraria aviso.
describe('sessions:send-prompt — quem escreveu a mensagem', () => {
  function listening(): { heard: SessionLinkPulse[]; off: () => void } {
    const heard: SessionLinkPulse[] = []
    return { heard, off: onSessionLinkPulse((p) => heard.push(p)) }
  }

  it('envio da UI a partir da pane da mãe sai no pulso como do usuário', async () => {
    seam.tracked.clear()
    const { heard, off } = listening()

    const res = await sendFromUser({
      sessionId: 'filha-pty',
      text: 'segue',
      when: 'now',
      fromSessionId: 'mae-pty',
    })
    off()

    expect(res).toEqual({ ok: true, delivered: true })
    expect(heard).toMatchObject([
      { fromSessionId: 'mae-pty', toSessionId: 'filha-pty', kind: 'message', by: 'human' },
    ])
  })

  it('a UI não escolhe a autoria: o que vier no payload é descartado', async () => {
    seam.tracked.clear()
    const { heard, off } = listening()

    await sendFromUser({
      sessionId: 'filha-pty-2',
      text: 'segue',
      when: 'now',
      fromSessionId: 'mae-pty-2',
      by: 'agent',
    })
    off()

    expect(heard.map((p) => p.by)).toEqual(['human'])
  })

  it('o que o main enfileira por conta própria sai sem autoria', async () => {
    seam.tracked.clear()
    const { heard, off } = listening()

    await promptQueue.send({
      sessionId: 'filha-pty-3',
      text: 'nota da mãe',
      when: 'now',
      fromSessionId: 'mae-pty-3',
    })
    off()

    expect(heard).toHaveLength(1)
    expect(heard[0]).not.toHaveProperty('by')
  })
})

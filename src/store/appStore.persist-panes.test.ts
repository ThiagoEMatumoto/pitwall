import { beforeEach, expect, it } from 'vitest'
import type { PaneSnapshot, PtyExitEvent, SpawnSessionInput } from '../../shared/types/ipc'

// O open_panes é o que o próximo boot reabre. Mudança estrutural (abrir/fechar
// aba) tem que chegar ao main no mesmo tick, sem o debounce de 500ms: um kill -9
// logo depois do Ctrl+T não pode perder a aba.

const saved: PaneSnapshot[][] = []
let codexUnavailable = false
let liveCodexId: string | null = null
let spawned = 0
const requests: SpawnSessionInput[] = []
type HibernatedHandler = (e: { sessionId: string; ccSessionId: string; paneId: string }) => void
let hibernated: HibernatedHandler | null = null
let onExit: (event: PtyExitEvent) => void
let exitBeforeReply = false

Object.assign(window, {
  api: new Proxy(
    {},
    {
      get: (_t, ns) =>
        new Proxy(
          {},
          {
            get: (_t2, prop) => {
              if (ns === 'sessions' && prop === 'spawn')
                return (input: SpawnSessionInput) => {
                  requests.push(input)
                  spawned += 1
                  return Promise.resolve({
                    id: `sess-${spawned}`,
                    provider: input.provider,
                    ccSessionId: input.provider === 'codex' ? null : `cc-${spawned}`,
                    status: 'running',
                  })
                }
              if (ns === 'sessions' && prop === 'resumeCodex')
                return async (id: string) => {
                  if (codexUnavailable) throw new Error('Histórico indisponível')
                  if (exitBeforeReply)
                    onExit({
                      sessionId: id + '-next',
                      exitCode: 1,
                      signal: null,
                      codexResumeInterrupted: true,
                    })
                  return {
                    id: id + '-next',
                    provider: 'codex',
                    ccSessionId: null,
                    status: 'running',
                  }
                }
              if (ns === 'workspace' && prop === 'savePanes')
                return (snaps: PaneSnapshot[]) => {
                  saved.push(snaps)
                  return Promise.resolve()
                }
              if (ns === 'sessions' && prop === 'onExit')
                return (handler: typeof onExit) => {
                  onExit = handler
                  return () => {}
                }
              if (ns === 'sessions' && prop === 'onHibernated')
                return (h: HibernatedHandler) => {
                  hibernated = h
                  return () => {}
                }
              if (ns === 'sessions' && prop === 'listLiveGlobal')
                return async () =>
                  liveCodexId
                    ? [{ id: liveCodexId, ccSessionId: liveCodexId, provider: 'codex', repo: null }]
                    : []
              if (typeof prop === 'string' && prop.startsWith('on')) return () => () => {}
              return () => Promise.resolve()
            },
          },
        ),
    },
  ),
})

const { useAppStore } = await import('./appStore')
const { exitAction } = await import('@/features/sessions/hibernate-exit')
const { wakeIfDormant } = await import('@/features/sessions/dormant-wake')

const nextTick = () => new Promise((r) => setTimeout(r, 0))

beforeEach(() => {
  exitBeforeReply = false
  codexUnavailable = false
  liveCodexId = null
  saved.length = 0
  requests.length = 0
  useAppStore.setState({ panes: [] })
})

it('abrir uma pane dispara savePanes imediato, sem esperar o debounce', async () => {
  await useAppStore.getState().openSession(null, null, null, null, 'pane-open')
  await nextTick()
  expect(saved.at(-1)?.map((s) => s.paneId)).toContain('pane-open')
})

it('fechar uma pane também grava na hora', async () => {
  await useAppStore.getState().openSession(null, null, null, null, 'pane-x')
  await nextTick()
  const before = saved.length
  useAppStore.getState().closePane('pane-x')
  await nextTick()
  expect(saved.length).toBe(before + 1)
  expect(saved.at(-1)?.map((s) => s.paneId)).not.toContain('pane-x')
})

it('pane que hiberna (vira dormant) grava o open_panes na hora, com ela dentro', async () => {
  await useAppStore.getState().startLiveWatch()
  await useAppStore.getState().openSession(null, null, null, null, 'pane-sleepy')
  await nextTick()
  const pane = useAppStore.getState().panes.find((p) => p.paneId === 'pane-sleepy')!
  const before = saved.length
  hibernated!({
    sessionId: pane.session.id,
    ccSessionId: pane.session.ccSessionId as string,
    paneId: 'pane-sleepy',
  })
  expect(useAppStore.getState().panes.find((p) => p.paneId === 'pane-sleepy')?.dormant).toBe(true)
  await nextTick()
  expect(saved.length).toBe(before + 1)
  expect(saved.at(-1)?.map((s) => s.paneId)).toContain('pane-sleepy')
})

it('leva o agente e a permissão ao spawn e mantém o modo terminal no Codex', async () => {
  const { openSession, openSiblingSession } = useAppStore.getState()
  const repo = { id: 'repo-1', label: 'Demo' } as NonNullable<Parameters<typeof openSession>[0]>
  await openSession(repo, 'Projeto', null, null, undefined, {
    provider: 'codex',
    permissionMode: 'plan',
    paneMode: 'chat',
    name: 'Revisão',
  })
  const pane = useAppStore.getState().panes[0]
  expect(requests[0]).toEqual({
    repoId: 'repo-1',
    provider: 'codex',
    permissionMode: 'plan',
    name: 'Revisão',
  })
  expect(pane.mode).toBe('terminal')
  await openSiblingSession(pane)
  expect(requests[1]).toEqual({ repoId: 'repo-1', provider: 'codex', permissionMode: 'plan' })
})

it('forwards Codex settings from the map without creating a tab', async () => {
  const { spawnSessionBackground } = useAppStore.getState()
  const base = { repoId: 'repo-1', provider: 'codex', model: 'deep', codexEffort: 'ultra' } as const
  await spawnSessionBackground({ ...base, codexNative: true })
  await spawnSessionBackground({ ...base, codexAutoReview: true })
  expect(requests).toEqual([
    { ...base, codexNative: true },
    { ...base, codexAutoReview: true },
  ])
  expect(useAppStore.getState().panes).toHaveLength(0)
})

it('sessão rápida mantém o agente nas novas abas e não assume escrita ao reanexar', async () => {
  const { openQuickSession, openSiblingSession } = useAppStore.getState()
  await openQuickSession('codex')
  const pane = useAppStore.getState().panes[0]
  expect(requests[0]).toEqual({ repoId: null, provider: 'codex' })
  await openSiblingSession(pane)
  expect(requests[1]).toEqual({ repoId: null, provider: 'codex', permissionMode: 'default' })
  await openSiblingSession({ ...pane, codexPermission: undefined })
  expect(requests[2]).toEqual({ repoId: null, provider: 'codex', permissionMode: 'plan' })
  await openQuickSession('claude')
  expect(requests[3]).toEqual({ repoId: null, provider: 'claude' })
})

it('saves Codex alongside Claude immediately and removes only the closed tab', async () => {
  const { openSession, closePane } = useAppStore.getState()
  await openSession(null, null, null, null, 'claude-tab')
  const id = await openSession(null, null, null, null, 'codex-tab', { provider: 'codex' })
  expect(saved.at(-1)).toMatchObject([
    { paneId: 'claude-tab' },
    { paneId: 'codex-tab', provider: 'codex', ccSessionId: null, codexSessionId: id },
  ])
  closePane('codex-tab')
  await nextTick()
  expect(saved.at(-1)).toMatchObject([{ paneId: 'claude-tab' }])
})

it('restores the same Codex tab across successive restarts and reattaches on reload', async () => {
  const { openSession, restoreSnapshots } = useAppStore.getState()
  const id = await openSession(null, null, null, null, 'codex-tab', { provider: 'codex' })
  for (const expectedId of [id + '-next', id + '-next-next', id + '-next-next']) {
    useAppStore.setState({ panes: [], lazyRestore: true })
    await restoreSnapshots(saved.at(-1)!)
    expect(useAppStore.getState().panes).toMatchObject([
      {
        paneId: 'codex-tab',
        mode: 'terminal',
        session: { id: expectedId, provider: 'codex', ccSessionId: null },
      },
    ])
    expect(saved.at(-1)).toMatchObject([{ codexSessionId: expectedId }])
    if (expectedId.endsWith('-next-next')) liveCodexId = expectedId
  }
  expect(requests).toHaveLength(1)
})

it('keeps a failed Codex restore available for retry without starting Claude', async () => {
  const { openSession, restoreSnapshots, wakeDormantPane } = useAppStore.getState()
  const id = await openSession(null, null, null, null, 'retry', { provider: 'codex' })
  useAppStore.setState({ panes: [], lazyRestore: false })
  codexUnavailable = true
  await restoreSnapshots(saved.at(-1)!)
  expect(useAppStore.getState().panes).toMatchObject([
    {
      paneId: 'retry',
      dormant: true,
      restoreError: 'Histórico indisponível',
      session: { provider: 'codex', ccSessionId: null },
    },
  ])
  expect(saved.at(-1)).toMatchObject([{ codexSessionId: id }])
  codexUnavailable = false
  expect(await wakeDormantPane('retry')).toBe(id + '-next')
  expect(saved.at(-1)).toMatchObject([{ codexSessionId: id + '-next' }])
  expect(requests).toHaveLength(1)
})

it.each([false, true])(
  'keeps an interrupted Codex tab for manual retry (exit before reply: %s)',
  async (early) => {
    const { openSession, restoreSnapshots, wakeDormantPane, startLiveWatch } =
      useAppStore.getState()
    await startLiveWatch()
    const id = await openSession(null, null, null, null, 'retry', { provider: 'codex' })
    useAppStore.setState({ panes: [], lazyRestore: true })
    const resumed = id + '-next'
    exitBeforeReply = early
    await restoreSnapshots(saved.at(-1)!)
    exitBeforeReply = false
    if (!early)
      onExit({ sessionId: resumed, exitCode: 0, signal: null, codexResumeInterrupted: true })
    await nextTick()
    expect(exitAction(resumed, undefined)).toBe('keep')
    expect(exitAction(resumed, 'modal')).toBe('close')
    expect(saved.at(-1)).toMatchObject([{ paneId: 'retry', codexSessionId: resumed }])
    wakeIfDormant('retry')
    await nextTick()
    expect(useAppStore.getState().panes).toMatchObject([
      {
        paneId: 'retry',
        dormant: true,
        restoreError: expect.stringContaining('Codex'),
        session: { provider: 'codex', id: 'dormant:' + resumed, ccSessionId: null },
      },
    ])
    const next = await wakeDormantPane('retry')
    expect(next).toBe(resumed + '-next')
    expect(saved.at(-1)).toMatchObject([{ paneId: 'retry', codexSessionId: next }])
    onExit({ sessionId: next!, exitCode: 0, signal: null })
    expect(exitAction(next!, undefined)).toBe('toast-and-close')
  },
)

it.each(['close', 'end'])('undo keeps the retry if Codex exited during %s', async (action) => {
  const { useToastStore } = await import('@/features/notifications/toast-store')
  const store = useAppStore.getState()
  await store.startLiveWatch()
  const id = await store.openSession(null, null, null, null, 'original', { provider: 'codex' })
  useAppStore.setState({ panes: [] })
  await store.restoreSnapshots(saved.at(-1)!)
  const resumed = id + '-next'
  if (action === 'close') store.closePane('original')
  else store.endSession(resumed)
  const undo = useToastStore.getState().toasts.at(-1)!.onAction!
  onExit({ sessionId: resumed, exitCode: 0, signal: null, codexResumeInterrupted: true })
  expect(useAppStore.getState().panes).toHaveLength(0)
  undo()
  expect(useAppStore.getState().panes).toMatchObject([{ paneId: 'original', dormant: true }])
  await store.resumeCodexFromHistory(resumed)
  expect(useAppStore.getState().panes).toMatchObject([
    { paneId: 'original', session: { id: resumed + '-next' } },
  ])
})

it('undo after reopening a live Codex session does not duplicate the tab', async () => {
  const { useToastStore } = await import('@/features/notifications/toast-store')
  const { openSession, closePane, restoreSnapshots } = useAppStore.getState()
  liveCodexId = await openSession(null, null, null, null, 'original', { provider: 'codex' })
  const [snapshot] = saved.at(-1)!
  closePane('original')
  const undo = useToastStore.getState().toasts.at(-1)!.onAction!
  await restoreSnapshots([{ ...snapshot, paneId: 'reopened' }])
  undo()
  await nextTick()
  expect(useAppStore.getState().panes.map((p) => p.paneId)).toEqual(['reopened'])
  expect(saved.at(-1)).toMatchObject([{ paneId: 'reopened', codexSessionId: liveCodexId }])
})

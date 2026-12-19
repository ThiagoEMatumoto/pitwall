import { beforeEach, expect, it } from 'vitest'
import type { SpawnSessionInput } from '../../shared/types/ipc'

// O open_panes é o que o próximo boot reabre. Mudança estrutural (abrir/fechar
// aba) tem que chegar ao main no mesmo tick, sem o debounce de 500ms: um kill -9
// logo depois do Ctrl+T não pode perder a aba.

const saved: { paneId: string; ccSessionId: string }[][] = []
let spawned = 0
const requests: SpawnSessionInput[] = []
type HibernatedHandler = (e: { sessionId: string; ccSessionId: string; paneId: string }) => void
let hibernated: HibernatedHandler | null = null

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
              if (ns === 'workspace' && prop === 'savePanes')
                return (snaps: { paneId: string; ccSessionId: string }[]) => {
                  saved.push(snaps)
                  return Promise.resolve()
                }
              if (ns === 'sessions' && prop === 'onHibernated')
                return (h: HibernatedHandler) => {
                  hibernated = h
                  return () => {}
                }
              if (ns === 'sessions' && prop === 'listLiveGlobal') return () => Promise.resolve([])
              if (typeof prop === 'string' && prop.startsWith('on')) return () => () => {}
              return () => Promise.resolve()
            },
          },
        ),
    },
  ),
})

const { useAppStore } = await import('./appStore')

const nextTick = () => new Promise((r) => setTimeout(r, 0))

beforeEach(() => {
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

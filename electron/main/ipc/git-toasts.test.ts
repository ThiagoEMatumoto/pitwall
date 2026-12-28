/** @vitest-environment node */
import Database from 'better-sqlite3'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { NotificationEvent, PullRepoResult } from '../../../shared/types/ipc'
import { up } from '../services/migrations/033_repo_pull_runs'
import { cloneMissingRepos } from '../services/repo-clone'
import { pullAllRepos } from '../services/repo-pull'
import { getLastPullRun, listPullRuns } from '../services/repo-pull-store'
import { cloneMissingWithToasts, pullAllWithToasts, registerGitIpc } from './git'

let db: Database.Database
const handlers = new Map<string, () => Promise<unknown>>()
const emitToast = vi.fn()
const showNative = vi.fn()
vi.mock('electron', () => ({
  BrowserWindow: {
    getAllWindows: () => [
      {
        webContents: {
          send: (channel: string, event: NotificationEvent) => {
            if (channel === 'notify:event') emitToast(event.title, event.body)
          },
        },
      },
    ],
  },
  Notification: class {
    static isSupported() {
      return true
    }
    on() {}
    show() {
      showNative()
    }
  },
  ipcMain: {
    handle: (name: string, handler: () => Promise<unknown>) => handlers.set(name, handler),
  },
}))
vi.mock('../services/db', () => ({ getDb: () => db }))
vi.mock('../services/repo-pull', () => ({ pullAllRepos: vi.fn() }))
vi.mock('../services/repo-clone', () => ({ cloneMissingRepos: vi.fn() }))

beforeEach(() => {
  vi.clearAllMocks()
  db = new Database(':memory:')
  db.exec('CREATE TABLE app_prefs(key TEXT, value TEXT)')
  up(db)
  registerGitIpc()
})

afterEach(() => {
  db.close()
})

function repo(index: number) {
  return { repoId: String(index), label: `repo-${index}`, path: `/demo/${index}` }
}

function pullResults(...statuses: PullRepoResult['status'][]) {
  const results = statuses.map((status, i) => ({ ...repo(i), status }))
  vi.mocked(pullAllRepos).mockImplementation(async (progress) => {
    results.forEach(({ label }, i) => progress?.({ label, index: i + 1, total: results.length }))
    return results
  })
  return results
}

it('summarizes the whole pull once and keeps each result for history and badges', async () => {
  const results = pullResults('pulled', 'up-to-date', 'skipped', 'pulled', 'error')
  expect(await pullAllWithToasts('auto')).toEqual(results)
  expect(emitToast).toHaveBeenCalledTimes(1)
  expect(emitToast).toHaveBeenCalledWith(
    expect.any(String),
    '2 atualizados · 1 pulado · 1 com erro',
  )
  expect(listPullRuns()[0]).toMatchObject({ trigger: 'auto', results })
  expect(getLastPullRun()?.repos).toHaveLength(results.length)
})

it('keeps unchanged background pulls quiet and still answers a manual sync', async () => {
  pullResults('up-to-date', 'skipped')
  await pullAllWithToasts('auto')
  expect(emitToast).not.toHaveBeenCalled()
  pullResults('up-to-date', 'up-to-date')
  await handlers.get('repos:pull-all')!()
  expect(emitToast).toHaveBeenCalledTimes(1)
  expect(emitToast).toHaveBeenCalledWith('Verificação concluída', '2 repositórios verificados')
})

it('answers a manual sync even when there are no local repositories', async () => {
  pullResults()
  await handlers.get('repos:pull-all')!()
  expect(emitToast).toHaveBeenCalledWith(
    'Sincronização de repositórios',
    'Nenhum repositório local para atualizar.',
  )
})

it('preserves the persistent stuck-repository alert', async () => {
  pullResults('error')
  for (let i = 0; i < 4; i++) await pullAllWithToasts('auto')
  expect(showNative).toHaveBeenCalledTimes(1)
  expect(emitToast).toHaveBeenCalledTimes(4)
  expect(emitToast.mock.calls[2][0]).toContain('Auto-pull travado')
})

it('still answers manual sync when native alerts are disabled', async () => {
  db.prepare('INSERT INTO app_prefs VALUES (?, ?)').run('notifications', '{"enabled":false}')
  pullResults('error')
  for (let i = 0; i < 3; i++) await pullAllWithToasts('manual')
  expect(showNative).not.toHaveBeenCalled()
  expect(emitToast).toHaveBeenCalledTimes(3)
})

it('shows one summary for a batch of clones and reports failures', async () => {
  const results = [
    { ...repo(0), status: 'cloned' as const },
    { ...repo(1), status: 'error' as const },
  ]
  vi.mocked(cloneMissingRepos).mockImplementation(async (progress) => {
    results.forEach(({ label }, i) => progress?.({ label, index: i + 1, total: results.length }))
    return results
  })
  expect(await cloneMissingWithToasts()).toEqual(results)
  expect(emitToast).toHaveBeenCalledTimes(1)
  expect(emitToast).toHaveBeenCalledWith(expect.any(String), '1 clonado · 1 com erro')
})

it('only reports empty or skipped clone batches for a manual request', async () => {
  vi.mocked(cloneMissingRepos).mockResolvedValueOnce([{ ...repo(0), status: 'skipped' }])
  await cloneMissingWithToasts()
  expect(emitToast).not.toHaveBeenCalled()
  vi.mocked(cloneMissingRepos).mockResolvedValueOnce([])
  await handlers.get('repos:clone-missing')!()
  expect(emitToast).toHaveBeenCalledTimes(1)
})

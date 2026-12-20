// @vitest-environment node
import Database from 'better-sqlite3'
import { expect, it, vi } from 'vitest'
import { markWorkspaceCleanShutdown, markWorkspaceRunning, registerWorkspaceIpc } from './workspace'
import { readDockLayout, readOpenPanes } from '../services/workspace-state'

const handlers = new Map<string, (event: unknown, input: unknown) => void>()
const db = new Database(':memory:')
vi.mock('electron', () => ({
  ipcMain: { handle: (name: string, handler: () => void) => handlers.set(name, handler) },
}))
vi.mock('../services/db', () => ({ getDb: () => db }))
vi.mock('../services/systemd-scope', () => ({ bootScopeProbeSettled: async () => {} }))

it('ignores tab removals caused by PTY exits after shutdown but accepts edits on the next boot', () => {
  db.exec(`CREATE TABLE workspace_state (
    id INTEGER PRIMARY KEY, last_opened_at INTEGER, clean_shutdown INTEGER,
    open_panes TEXT, dock_layout TEXT
  )`)
  registerWorkspaceIpc()
  markWorkspaceRunning()
  const savePanes = handlers.get('workspace:save-panes')!
  const saveLayout = handlers.get('workspace:save-layout')!
  const panes = [
    { paneId: 'one', ccSessionId: 'claude' },
    { paneId: 'two', provider: 'codex', ccSessionId: null, codexSessionId: 'codex' },
  ]
  savePanes(null, { panes })
  saveLayout(null, { layout: 'split' })
  markWorkspaceCleanShutdown()
  savePanes(null, { panes: [] })
  saveLayout(null, { layout: null })
  expect(readOpenPanes(db)).toEqual(panes)
  expect(readDockLayout(db)).toBe('split')

  markWorkspaceRunning()
  savePanes(null, { panes: [] })
  saveLayout(null, { layout: null })
  expect(readOpenPanes(db)).toEqual([])
  expect(readDockLayout(db)).toBeNull()
  db.close()
})

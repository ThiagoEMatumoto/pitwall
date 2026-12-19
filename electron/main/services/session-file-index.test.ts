/** @vitest-environment node */
import { mkdirSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeEach, expect, it, vi } from 'vitest'

const { home, reads } = await vi.hoisted(async () => {
  const { mkdtempSync } = await import('node:fs')
  const { tmpdir } = await vi.importActual<typeof import('node:os')>('node:os')
  const { join } = await import('node:path')
  return { home: mkdtempSync(join(tmpdir(), 'session-index-')), reads: vi.fn() }
})
vi.mock('node:os', () => ({ homedir: () => home }))
vi.mock('./perf-probe', () => ({ perfCount: reads }))

import { buildSessionsFileIndex, buildSessionsFileIndexAsync, SESSIONS_ROOT } from './session-file-index'

const path = join(SESSIONS_ROOT, '1.json')
const session = (sessionId: string, status = 'busy') =>
  JSON.stringify({ sessionId, pid: 12, status, name: 'teste', updatedAt: 42, procStart: '90' })

beforeEach(() => {
  rmSync(SESSIONS_ROOT, { recursive: true, force: true })
  mkdirSync(SESSIONS_ROOT, { recursive: true })
  reads.mockClear()
})
afterAll(() => rmSync(home, { recursive: true, force: true }))

it('reutiliza somente os arquivos inalterados e isola os snapshots', async () => {
  writeFileSync(path, session('a'))
  writeFileSync(join(SESSIONS_ROOT, '2.json'), session('b'))
  writeFileSync(join(SESSIONS_ROOT, '2.tmp'), session('c'))
  const first = await buildSessionsFileIndexAsync()
  expect(first).toEqual(buildSessionsFileIndex())
  expect(reads).toHaveBeenCalledTimes(2)
  first.get('a')!.name = 'outro'
  expect(await buildSessionsFileIndexAsync()).toEqual(buildSessionsFileIndex())
  expect(reads).toHaveBeenCalledTimes(2)
  writeFileSync(path, session('a', 'idle'))
  utimesSync(path, 123, 123)
  expect((await buildSessionsFileIndexAsync()).get('a')?.status).toBe('idle')
  expect(reads).toHaveBeenCalledTimes(3)
})

it('descarta remoções, escritas parciais e troca atômica com mesmo tamanho e mtime', async () => {
  writeFileSync(path, session('a'))
  utimesSync(path, 100, 100)
  expect((await buildSessionsFileIndexAsync()).has('a')).toBe(true)
  writeFileSync(path + '.tmp', session('b'))
  utimesSync(path + '.tmp', 100, 100)
  renameSync(path + '.tmp', path)
  expect([...(await buildSessionsFileIndexAsync()).keys()]).toEqual(['b'])
  writeFileSync(path, '{')
  expect(await buildSessionsFileIndexAsync()).toEqual(new Map())
  writeFileSync(path, session('c'))
  expect((await buildSessionsFileIndexAsync()).has('c')).toBe(true)
  rmSync(path)
  expect(await buildSessionsFileIndexAsync()).toEqual(new Map())
  rmSync(SESSIONS_ROOT, { recursive: true })
  expect(await buildSessionsFileIndexAsync()).toEqual(new Map())
})

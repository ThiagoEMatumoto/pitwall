// @vitest-environment node
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { FeatureTranscriptWatch } from './feature-transcript-watch'

vi.mock('./session-activity', () => ({ readTail: (path: string) => readFile(path, 'utf8') }))
vi.mock('./session-purpose', () => ({ retryFirstPrompt: vi.fn() }))

it('detecta trocas de branch pelo arquivo real sem mudança de status da sessão', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pw-branch-'))
  const file = join(dir, 'live.jsonl')
  const changed = vi.fn()
  const watch = new FeatureTranscriptWatch(changed)
  try {
    writeFileSync(file, '{"gitBranch":"main"}\n')
    watch.update('a', file, 'main', false)
    appendFileSync(file, '{"gitBranch":"feat/pista"}\n')
    await vi.waitFor(() => expect(changed).toHaveBeenCalledOnce(), { timeout: 3500 })
    expect(watch.branch('a', file)).toBe('feat/pista')
    appendFileSync(file, '{"gitBranch":"main"}\n')
    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(2), { timeout: 3500 })
    expect(watch.branch('a', file)).toBe('main')
  } finally {
    watch.retain(new Set())
    rmSync(dir, { recursive: true, force: true })
  }
}, 10000)

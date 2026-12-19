/** @vitest-environment node */
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { readCodexUsage } from './codex-usage'

const now = new Date(2026, 0, 2, 12).getTime()
const reset = now / 1000 + 3600
const resetsAt = new Date(reset * 1000).toISOString()
let home: string

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'codex-usage-'))
  vi.stubEnv('CODEX_HOME', home)
  vi.spyOn(Date, 'now').mockReturnValue(now)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  rmSync(home, { recursive: true, force: true })
})

function save(lines: string[], name = 'one', day = '2026/01/02') {
  const dir = join(home, 'sessions', day)
  mkdirSync(dir, { recursive: true })
  const path = join(dir, name + '.jsonl')
  writeFileSync(path, lines.join('\n'))
  return path
}

const weekly = { used_percent: 4, window_minutes: 10080, resets_at: reset }
const short = { ...weekly, window_minutes: 300, used_percent: 0 }
function event(primary: unknown, secondary: unknown = null, time = now, limit = 'codex') {
  return JSON.stringify({
    timestamp: new Date(time).toISOString(),
    type: 'event_msg',
    payload: { type: 'token_count', rate_limits: { limit_id: limit, primary, secondary } },
  })
}

it('aceita só a semana em primary e devolve apenas a cota e seu horário', async () => {
  save([event(weekly)])
  expect(await readCodexUsage()).toEqual({
    state: 'ok',
    sevenDay: { utilization: 4, resetsAt },
    fetchedAt: now,
  })
})

it('distingue 5h e 7d pela duração, preserva zero e relê novos eventos', async () => {
  const file = save([event(short, weekly)])
  expect(await readCodexUsage()).toMatchObject({
    fiveHour: { utilization: 0, resetsAt },
    sevenDay: { utilization: 4, resetsAt },
  })
  appendFileSync(file, '\n' + event({ ...weekly, used_percent: 15 }, short))
  expect(await readCodexUsage()).toMatchObject({
    fiveHour: { utilization: 0 },
    sevenDay: { utilization: 15 },
  })
})

it('ignora arquivo parcial, Spark e linhas que não representam uma cota do Codex', async () => {
  save([
    event(weekly),
    event(short, null, now, 'codex_spark'),
    event(short).replace('event_msg', 'outro'),
    event(short).replace('token_count', 'outro'),
    event(short).slice(0, -5),
  ])
  expect((await readCodexUsage()).sevenDay?.utilization).toBe(4)
})

it('considera a data do evento entre sessões, mesmo ao virar o ano', async () => {
  const file = save([event(short, null, now - 5000)])
  utimesSync(file, now / 1000 + 1, now / 1000 + 1)
  const older = save([event(weekly)], 'older', '2025/12/31')
  utimesSync(older, now / 1000, now / 1000)
  expect((await readCodexUsage()).sevenDay?.utilization).toBe(4)
})

it('sinaliza atraso e omite uma janela que já venceu', async () => {
  save([event({ ...short, resets_at: now / 1000 }, weekly, now - 3_601_000)])
  const status = await readCodexUsage()
  expect(status).toMatchObject({ state: 'ok', sevenDay: { utilization: 4 }, stale: true })
  expect(status.fiveHour).toBeUndefined()
})

it('não inventa cotas sem sessões ou com dados inválidos', async () => {
  expect(await readCodexUsage()).toEqual({ state: 'error', fetchedAt: now })
  save([
    event(null),
    event({ ...short, resets_at: -1 }),
    event({ ...short, used_percent: '4' }),
    event({ ...short, window_minutes: 60 }),
    event({ ...short, resets_at: 1e15 }),
  ])
  expect(await readCodexUsage()).toEqual({ state: 'error', fetchedAt: now })
})

it('lê só a cauda e busca uma amostra em outra sessão se preciso', async () => {
  save([event(weekly), 'x'.repeat(300_000)])
  expect((await readCodexUsage()).state).toBe('error')
  save([event(short)], 'outra')
  expect((await readCodexUsage()).fiveHour?.utilization).toBe(0)
})

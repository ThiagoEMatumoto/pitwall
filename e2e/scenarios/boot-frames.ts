// Abertura com as abas da cópia e CLIs simuladas. Execute em desktop local.
// PW_EXECUTABLE aponta para o executável Linux empacotado. Sem ele, usa out/.
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { _electron } from 'playwright'
import { copyRealUserData, inheritedEnv, REPO_ROOT, writeCopyPrefs } from '../driver/launch'
import { createFakeHome } from '../driver/fake-home'

const executablePath = process.env.PW_EXECUTABLE
const rounds = Number(process.env.PW_ROUNDS ?? 1)
assert(Number.isInteger(rounds) && rounds >= 1 && rounds <= 5)
process.env.CM_KEEP_SYNC = '0'
const fake = createFakeHome()
try {
  for (let run = 1; run <= rounds; run++) {
    for (const gpuOff of [false, true]) {
      const dir = copyRealUserData(true, { skipMeetings: true })
      const db = new DatabaseSync(join(dir, 'app.db'))
      try {
        db.exec("UPDATE handoffs SET status='rejected' WHERE status='pending'")
      } finally {
        db.close()
      }
      writeCopyPrefs(dir, {
        claude_command: fake.fakeCliPath('claude'),
        codex_command: fake.fakeCliPath('codex'),
        'gpu.disabled': 'false',
        'gpu.disabledByUser': 'false',
        'gpu.autoDisabled': null,
        'app.showIntroOnBoot': 'true',
        'app.introSound': 'false',
      })
      const app = await _electron.launch({
        executablePath,
        args: [
          ...(executablePath ? [] : [join(REPO_ROOT, 'out/main/index.js')]),
          '--user-data-dir=' + dir,
          '--no-sandbox',
        ],
        env: {
          ...inheritedEnv(), ...fake.env, CM_PERF: '1', CM_DISABLE_GPU: gpuOff ? '1' : '0',
          CM_SCRUB_SECRETS: '1', CM_DRIVE_SAFE: '1', CM_MCP_EPHEMERAL_PORT: '1',
        },
      })
      try {
        const page = await app.firstWindow()
        const errors: string[] = []
        page.on('pageerror', (e) => errors.push(e.message))
        page.on('console', (msg) => {
          if (msg.type() === 'error') errors.push(msg.text())
        })
        await page.evaluate('globalThis.__name ??= f => f')
        const frames = await page.evaluateHandle(() => {
          const times: number[] = []
          function frame(t: number) {
            times.push(t)
            if (t < 12000 && !performance.getEntriesByName('pitwall:intro-gone').length)
              requestAnimationFrame(frame)
          }
          requestAnimationFrame(frame)
          return times
        })
        await page.getByTestId('rail-projects').waitFor({ timeout: 20_000 })
        await page.waitForFunction(() => performance.getEntriesByName('pitwall:intro-gone').length)
        await page.waitForTimeout(1800)
        const data = await frames.evaluate((times) => {
          const mark = (s: string) => performance.getEntriesByName('pitwall:' + s)[0]?.startTime
          const start = mark('intro-start')
          const end = mark('intro-end-by:clock')
          const gaps = times.slice(1).flatMap((time, i) =>
            times[i] >= start && time <= end ? [time - times[i]] : [])
          const slowFrames = times.slice(1).flatMap((time, i) =>
            times[i] >= start && time <= end && time - times[i] > 25
              ? [{ offsetMs: times[i] - start, durationMs: time - times[i] }] : [])
          return {
            slowFrames,
            gpuOff: window.api.boot.gpuOff,
            start, end, gone: mark('intro-gone'), durationMs: end - start,
            frames: gaps.length, maxFrameMs: Math.max(...gaps), longFrames: gaps.filter((ms) => ms > 50),
            tasks: window.__cmPerf?.bootLongTasks.filter((t) => t.startMs >= start && t.startMs < end),
            restored: document.querySelectorAll('.dv-tab').length,
            covered: times[0] <= start && times[times.length - 1] >= end,
          }
        })
        console.log(JSON.stringify({ run, ...data, errors: errors.length }))
        assert.equal(data.gpuOff, gpuOff)
        assert(data.covered && data.frames > 0 && data.durationMs > 0)
        if (process.env.PW_EXPECT_TABS) assert.equal(data.restored, Number(process.env.PW_EXPECT_TABS))
        if (data.durationMs > 1200 || data.longFrames.length || errors.length) process.exitCode = 1
      } finally {
        await app.close()
        // Libera o tmpfs entre rodadas. O driver cobre também a saída por erro.
        rmSync(dir, { recursive: true, force: true })
      }
    }
  }
} finally {
  fake.cleanup()
}

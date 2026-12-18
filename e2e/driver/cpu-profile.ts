// CPU profile do renderer via CDP e atribuição de long tasks a funções do código.
// O build de produção é minificado: rode a rodada com `electron-vite build --sourcemap`
// para que os frames voltem ao arquivo/linha de src/ (sem .map, fica o nome minificado).
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { CDPSession, Page } from 'playwright'
import { SourceMapConsumer, type RawSourceMap } from 'source-map-js'

interface CallFrame {
  functionName: string
  url: string
  lineNumber: number
  columnNumber: number
}
interface ProfileNode {
  id: number
  callFrame: CallFrame
  children?: number[]
}
export interface CpuProfile {
  nodes: ProfileNode[]
  startTime: number
  endTime: number
  samples: number[]
  timeDeltas: number[]
}

export interface CpuProfileHandle {
  cdp: CDPSession
  // performance.now() do renderer logo após o Profiler.start: alinha os relógios.
  perfAt: number
}

export async function startCpuProfile(page: Page, intervalUs = 250): Promise<CpuProfileHandle> {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Profiler.enable')
  await cdp.send('Profiler.setSamplingInterval', { interval: intervalUs })
  await cdp.send('Profiler.start')
  const perfAt = await page.evaluate(() => performance.now())
  return { cdp, perfAt }
}

export async function stopCpuProfile(handle: CpuProfileHandle): Promise<CpuProfile> {
  const { profile } = (await handle.cdp.send('Profiler.stop')) as { profile: CpuProfile }
  await handle.cdp.send('Profiler.disable').catch(() => {})
  await handle.cdp.detach().catch(() => {})
  return profile
}

const SYNTHETIC = new Set(['(root)', '(program)', '(idle)', '(garbage collector)'])

function makeResolver() {
  const consumers = new Map<string, SourceMapConsumer | null>()
  const consumerFor = (url: string) => {
    if (consumers.has(url)) return consumers.get(url) ?? null
    let consumer: SourceMapConsumer | null = null
    try {
      const file = url.startsWith('file:') ? fileURLToPath(url) : null
      if (file && existsSync(`${file}.map`)) {
        const raw = JSON.parse(readFileSync(`${file}.map`, 'utf8')) as RawSourceMap
        consumer = new SourceMapConsumer(raw)
      }
    } catch {
      consumer = null
    }
    consumers.set(url, consumer)
    return consumer
  }
  const cache = new Map<string, { label: string; app: boolean }>()
  return (cf: CallFrame) => {
    const key = `${cf.url}:${cf.lineNumber}:${cf.columnNumber}:${cf.functionName}`
    const hit = cache.get(key)
    if (hit) return hit
    let out: { label: string; app: boolean }
    if (!cf.url) out = { label: cf.functionName || '(anônima)', app: false }
    else {
      const pos = consumerFor(cf.url)?.originalPositionFor({
        line: cf.lineNumber + 1,
        column: cf.columnNumber,
      })
      if (pos?.source) {
        const src = pos.source.replace(/^.*?(src\/|node_modules\/)/, '$1')
        const name = pos.name || cf.functionName || '(anônima)'
        out = { label: `${name} ${src}:${pos.line}`, app: src.startsWith('src/') }
      } else {
        const file = cf.url.split('/').pop() ?? cf.url
        out = {
          label: `${cf.functionName || '(anônima)'} ${file}:${cf.lineNumber + 1}`,
          app: false,
        }
      }
    }
    cache.set(key, out)
    return out
  }
}

const top = (m: Map<string, number>, n: number) =>
  [...m.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, n)
    .map(([label, us]) => `${Math.round(us / 100) / 10}ms ${label}`)

// Para cada long task (início em performance.now() do renderer), soma as amostras do
// profile que caem na janela e devolve: tempo próprio por função, tempo inclusivo
// das funções de src/ e o frame JS mais externo (a origem: handler de IPC, timer, rAF).
export function attributeLongTasks(
  profile: CpuProfile,
  perfAt: number,
  tasks: Array<{ start: number; duration: number }>,
) {
  const resolve = makeResolver()
  const byId = new Map(profile.nodes.map((n) => [n.id, n]))
  const parent = new Map<number, number>()
  for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id)
  const stackOf = (id: number) => {
    const out: ProfileNode[] = []
    for (let cur: number | undefined = id; cur !== undefined; cur = parent.get(cur)) {
      const node = byId.get(cur)
      if (node) out.push(node)
    }
    return out // folha → raiz
  }
  const times: number[] = []
  let t = profile.startTime
  for (const d of profile.timeDeltas) times.push((t += d))

  return tasks.map((task) => {
    const from = profile.startTime + (task.start - perfAt) * 1000
    const to = from + task.duration * 1000
    const self = new Map<string, number>()
    const inclusive = new Map<string, number>()
    const entry = new Map<string, number>()
    let sampled = 0
    for (let i = 0; i < profile.samples.length; i++) {
      if (times[i] < from || times[i] > to) continue
      const dt = i + 1 < times.length ? times[i + 1] - times[i] : 0
      sampled += dt
      const stack = stackOf(profile.samples[i])
      const leaf = stack[0]
      const leafLabel = SYNTHETIC.has(leaf.callFrame.functionName)
        ? leaf.callFrame.functionName
        : resolve(leaf.callFrame).label
      self.set(leafLabel, (self.get(leafLabel) ?? 0) + dt)
      const seen = new Set<string>()
      for (const node of stack) {
        if (SYNTHETIC.has(node.callFrame.functionName)) continue
        const r = resolve(node.callFrame)
        if (r.app && !seen.has(r.label)) {
          seen.add(r.label)
          inclusive.set(r.label, (inclusive.get(r.label) ?? 0) + dt)
        }
      }
      const outer = [...stack].reverse().find((n) => !SYNTHETIC.has(n.callFrame.functionName))
      const outerLabel = outer ? resolve(outer.callFrame).label : leafLabel
      entry.set(outerLabel, (entry.get(outerLabel) ?? 0) + dt)
    }
    return {
      startMs: Math.round(task.start),
      durationMs: Math.round(task.duration),
      sampledMs: Math.round(sampled / 100) / 10,
      origem: top(entry, 3),
      inclusivoSrc: top(inclusive, 8),
      proprio: top(self, 6),
    }
  })
}

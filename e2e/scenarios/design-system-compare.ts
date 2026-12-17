// Compara as alturas de botão gravadas por design-system-foundation.ts nos
// builds "antes" e "depois". Sai com 1 se algum botão casado mudar mais que
// TOLERANCE px. Uso: npx tsx e2e/scenarios/design-system-compare.ts
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { REPO_ROOT } from '../driver/launch'

const TOLERANCE = 1
type Report = Record<string, Array<{ key: string; height: number }>>

const load = (label: string): Report =>
  JSON.parse(readFileSync(join(REPO_ROOT, '.cm-drive', `design-system-${label}.json`), 'utf8'))

// Chaves repetidas (ex.: dois "Fechar") são pareadas pela ordem em que aparecem.
const withOccurrence = (buttons: Array<{ key: string; height: number }>) => {
  const seen = new Map<string, number>()
  return buttons.map((b) => {
    const n = (seen.get(b.key) ?? 0) + 1
    seen.set(b.key, n)
    return { ...b, key: `${b.key} #${n}` }
  })
}

const before = load('before')
const after = load('after')
let matched = 0
let changed = 0
for (const [screen, buttons] of Object.entries(before)) {
  const afterByKey = new Map(withOccurrence(after[screen] ?? []).map((b) => [b.key, b]))
  for (const b of withOccurrence(buttons)) {
    const a = afterByKey.get(b.key)
    if (!a) continue
    matched++
    const delta = Math.round((a.height - b.height) * 10) / 10
    if (Math.abs(delta) > TOLERANCE) {
      changed++
      console.log(
        `${screen}  "${b.key}"  ${b.height} → ${a.height} (${delta > 0 ? '+' : ''}${delta}px)`,
      )
    }
  }
}
console.log(`[compare] ${matched} botões casados, ${changed} fora de ±${TOLERANCE}px`)
process.exit(changed > 0 ? 1 : 0)

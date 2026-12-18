// Compara as medidas de botão gravadas por design-system-foundation.ts nos
// builds "antes" e "depois". Sai com 1 se algum botão casado mudar de altura ou
// largura mais que TOLERANCE px, ou se o rótulo passar a transbordar.
// Uso: [WIN_W=900] npx tsx e2e/scenarios/design-system-compare.ts
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { REPO_ROOT } from '../driver/launch'

const TOLERANCE = 1
const SUFFIX = process.env.WIN_W ? `-w${process.env.WIN_W}` : ''

interface ButtonBox {
  key: string
  height: number
  // Ausentes em arquivos gravados antes da instrumentação de largura.
  width?: number
  overflow?: boolean
  label?: string
}
type Screens = Record<string, ButtonBox[]>
interface Loaded {
  screens: Screens
  innerWidthByScreen: Record<string, number>
}

// Formato antigo: o JSON inteiro era o mapa tela → botões.
const load = (label: string): Loaded => {
  const file = join(REPO_ROOT, '.cm-drive', `design-system-${label}${SUFFIX}.json`)
  const raw = JSON.parse(readFileSync(file, 'utf8'))
  if (raw && typeof raw === 'object' && 'screens' in raw) {
    return { screens: raw.screens, innerWidthByScreen: raw.innerWidthByScreen ?? {} }
  }
  return { screens: raw, innerWidthByScreen: {} }
}

// Chaves repetidas (ex.: dois "Fechar") são pareadas pela ordem em que aparecem.
const withOccurrence = (buttons: ButtonBox[]) => {
  const seen = new Map<string, number>()
  return buttons.map((b) => {
    const n = (seen.get(b.key) ?? 0) + 1
    seen.set(b.key, n)
    return { ...b, key: `${b.key} #${n}` }
  })
}

const fmtDelta = (delta: number) => `${delta > 0 ? '+' : ''}${delta}px`

const before = load('before')
const after = load('after')
let matched = 0
let heightChanged = 0
let widthChanged = 0
let newOverflow = 0
for (const [screen, buttons] of Object.entries(before.screens)) {
  const wBefore = before.innerWidthByScreen[screen]
  const wAfter = after.innerWidthByScreen[screen]
  // Janelas diferentes tornam incomparável a largura dos botões flexíveis.
  if (wBefore != null && wAfter != null && wBefore !== wAfter) {
    console.log(`${screen}  AVISO: innerWidth ${wBefore} (antes) ≠ ${wAfter} (depois)`)
  }
  const afterByKey = new Map(withOccurrence(after.screens[screen] ?? []).map((b) => [b.key, b]))
  for (const b of withOccurrence(buttons)) {
    const a = afterByKey.get(b.key)
    if (!a) continue
    matched++
    const dh = Math.round((a.height - b.height) * 10) / 10
    if (Math.abs(dh) > TOLERANCE) {
      heightChanged++
      console.log(`${screen}  "${b.key}"  altura ${b.height} → ${a.height} (${fmtDelta(dh)})`)
    }
    if (a.width != null && b.width != null) {
      const dw = Math.round((a.width - b.width) * 10) / 10
      if (Math.abs(dw) > TOLERANCE) {
        widthChanged++
        console.log(`${screen}  "${b.key}"  largura ${b.width} → ${a.width} (${fmtDelta(dw)})`)
      }
    }
    if (a.overflow === true && b.overflow === false) {
      newOverflow++
      console.log(`${screen}  "${b.key}"  passou a transbordar (rótulo: "${a.label ?? ''}")`)
    }
  }
}
console.log(
  `[compare${SUFFIX}] ${matched} botões casados; fora de ±${TOLERANCE}px: ` +
    `${heightChanged} na altura, ${widthChanged} na largura; ${newOverflow} passaram a transbordar`,
)
process.exit(heightChanged + widthChanged + newOverflow > 0 ? 1 : 0)

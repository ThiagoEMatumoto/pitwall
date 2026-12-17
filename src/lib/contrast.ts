// Contraste WCAG 2.x entre cores hex (#rrggbb). Usado pelo teste de contraste
// dos tokens e pela tabela ao vivo da galeria de design.

type Rgb = [number, number, number]

function toRgb(hex: string): Rgb {
  const n = parseInt(hex.replace('#', ''), 16)
  return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff]
}

function toHex(rgb: Rgb): string {
  return `#${rgb.map((c) => Math.round(c).toString(16).padStart(2, '0')).join('')}`
}

function luminance([r, g, b]: Rgb): number {
  const lin = (c: number) => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}

export function contrastRatio(hexA: string, hexB: string): number {
  const [hi, lo] = [luminance(toRgb(hexA)), luminance(toRgb(hexB))].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

// Mistura em sRGB como color-mix(in srgb, A weightA, B): weightA ∈ [0, 1].
export function mixHex(hexA: string, hexB: string, weightA: number): string {
  const a = toRgb(hexA)
  const b = toRgb(hexB)
  return toHex(a.map((v, i) => v * weightA + b[i] * (1 - weightA)) as Rgb)
}

// --- Distância perceptual (CIEDE2000) -----------------------------------------
// Usada para travar em teste que cores semânticas não se confundem entre si
// (ex.: bandeira amarela × acento laranja). Lab com branco D65, sem adaptação.

export type Lab = [number, number, number]

const D65_WHITE = [0.95047, 1, 1.08883] as const

export function hexToLab(hex: string): Lab {
  const lin = toRgb(hex).map((c) => {
    const s = c / 255
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  const [r, g, b] = lin
  const xyz = [
    0.4124564 * r + 0.3575761 * g + 0.1804375 * b,
    0.2126729 * r + 0.7151522 * g + 0.072175 * b,
    0.0193339 * r + 0.119192 * g + 0.9503041 * b,
  ]
  const f = (t: number) => (t > (6 / 29) ** 3 ? Math.cbrt(t) : t / (3 * (6 / 29) ** 2) + 4 / 29)
  const [fx, fy, fz] = xyz.map((v, i) => f(v / D65_WHITE[i]))
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)]
}

const deg = (rad: number) => (rad * 180) / Math.PI
const rad = (d: number) => (d * Math.PI) / 180

// Sharma, Wu & Dalal (2005), com kL = kC = kH = 1.
export function deltaE2000Lab([L1, a1, b1]: Lab, [L2, a2, b2]: Lab): number {
  const cBar = (Math.hypot(a1, b1) + Math.hypot(a2, b2)) / 2
  const g = 0.5 * (1 - Math.sqrt(cBar ** 7 / (cBar ** 7 + 25 ** 7)))
  const ap1 = (1 + g) * a1
  const ap2 = (1 + g) * a2
  const cp1 = Math.hypot(ap1, b1)
  const cp2 = Math.hypot(ap2, b2)
  const hue = (ap: number, b: number) => (ap === 0 && b === 0 ? 0 : (deg(Math.atan2(b, ap)) + 360) % 360)
  const hp1 = hue(ap1, b1)
  const hp2 = hue(ap2, b2)
  const chromaZero = cp1 * cp2 === 0

  let dhp = 0
  if (!chromaZero) {
    dhp = hp2 - hp1
    if (dhp > 180) dhp -= 360
    else if (dhp < -180) dhp += 360
  }
  const dLp = L2 - L1
  const dCp = cp2 - cp1
  const dHp = 2 * Math.sqrt(cp1 * cp2) * Math.sin(rad(dhp / 2))

  const lBarP = (L1 + L2) / 2
  const cBarP = (cp1 + cp2) / 2
  let hBarP = hp1 + hp2
  if (!chromaZero) {
    if (Math.abs(hp1 - hp2) <= 180) hBarP /= 2
    else hBarP = hBarP < 360 ? (hBarP + 360) / 2 : (hBarP - 360) / 2
  }

  const t =
    1 -
    0.17 * Math.cos(rad(hBarP - 30)) +
    0.24 * Math.cos(rad(2 * hBarP)) +
    0.32 * Math.cos(rad(3 * hBarP + 6)) -
    0.2 * Math.cos(rad(4 * hBarP - 63))
  const dTheta = 30 * Math.exp(-(((hBarP - 275) / 25) ** 2))
  const rc = 2 * Math.sqrt(cBarP ** 7 / (cBarP ** 7 + 25 ** 7))
  const sl = 1 + (0.015 * (lBarP - 50) ** 2) / Math.sqrt(20 + (lBarP - 50) ** 2)
  const sc = 1 + 0.045 * cBarP
  const sh = 1 + 0.015 * cBarP * t
  const rt = -Math.sin(rad(2 * dTheta)) * rc

  const l = dLp / sl
  const c = dCp / sc
  const h = dHp / sh
  return Math.sqrt(l * l + c * c + h * h + rt * c * h)
}

export function deltaE2000(hexA: string, hexB: string): number {
  return deltaE2000Lab(hexToLab(hexA), hexToLab(hexB))
}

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

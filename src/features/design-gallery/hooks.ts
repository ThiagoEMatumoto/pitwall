import { useEffect, useState } from 'react'
import { getCurrentThemeTokens, onThemeChange } from '@/app/useTheme'
import type { ThemeTokens } from '@/lib/themes'

// Tokens do tema ativo, atualizados a cada troca (preview da galeria ou Settings).
export function useThemeTokens(): ThemeTokens {
  const [tokens, setTokens] = useState(getCurrentThemeTokens)
  useEffect(() => onThemeChange(setTokens), [])
  return tokens
}

// Valor efetivo de uma var em :root: o que tokens.css e o tema aplicaram de fato.
export function readRootVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim()
}

export const COMPLEXITIES = ['routine', 'standard', 'complex'] as const
export type Complexity = (typeof COMPLEXITIES)[number]

export function parseComplexity(value: unknown): Complexity | undefined {
  return COMPLEXITIES.find((level) => level === value)
}

// Keep the account's model. The catalog, not the CLI version, determines eligible levels.
// Max/ultra/persistent always require a manual choice or an existing Codex default.
export function handoffEffort(complexity: Complexity, supported: readonly string[]) {
  const candidates = {
    routine: ['medium', 'low'],
    standard: ['high', 'medium'],
    complex: ['xhigh', 'high', 'medium'],
  }
  return candidates[complexity].find((effort) => supported.includes(effort))
}

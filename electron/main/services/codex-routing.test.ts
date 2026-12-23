import { expect, it } from 'vitest'
import { handoffEffort } from './codex-routing'
import { parseSpawnArgs } from './spawn-args'

it('uses the supported efforts of the actual thread model and caps spend by complexity', () => {
  const efforts = ['persistent', 'ultra', 'max', 'xhigh', 'high', 'medium', 'low']
  expect(handoffEffort('routine', efforts)).toBe('medium')
  expect(handoffEffort('standard', efforts)).toBe('high')
  expect(handoffEffort('complex', efforts)).toBe('xhigh')
  expect(handoffEffort('complex', ['medium', 'high'])).toBe('high')
  expect(handoffEffort('routine', ['low'])).toBe('low')
  expect(handoffEffort('routine', ['ultra'])).toBeUndefined()
  expect(handoffEffort('complex', [])).toBeUndefined()
})

it('validates the persisted child complexity on resume', () => {
  expect(parseSpawnArgs('{"codexComplexity":"routine"}')?.codexComplexity).toBe('routine')
  expect(parseSpawnArgs('{"codexComplexity":"unsupported"}')?.codexComplexity).toBeUndefined()
})

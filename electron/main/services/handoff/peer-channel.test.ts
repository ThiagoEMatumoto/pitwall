import { expect, it } from 'vitest'
import { hasSendMessage } from './peer-channel'

it.each([
  ['claude', 'claude', true],
  ['claude', 'codex', false],
  ['codex', 'claude', false],
  ['codex', 'codex', false],
  // Sessão sem provider conhecido (config MCP legada) é Claude.
  [undefined, undefined, true],
  [undefined, 'codex', false],
] as const)('mãe %s, filha %s: SendMessage = %s', (mother, child, expected) => {
  expect(hasSendMessage(mother, child)).toBe(expected)
})

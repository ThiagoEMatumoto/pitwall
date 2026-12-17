/** @vitest-environment node */
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'

// HOME próprio: deliveryProof acha o JSONL pelo findTranscriptPath de verdade.
const { HOME } = vi.hoisted(() => ({
  HOME: `${process.env.TMPDIR ?? '/tmp'}/cm-pq-proof-${process.pid}-${Date.now()}`,
}))
vi.mock('node:os', async () => {
  const actual = await vi.importActual<typeof import('node:os')>('node:os')
  return { ...actual, homedir: () => HOME }
})

import { deliveryProof, transcriptProof } from './prompt-queue-store'

const CC = 'cc-proof-1'
const PROJECT_DIR = join(HOME, '.claude', 'projects', '-tmp-repo')
const FILE = join(PROJECT_DIR, `${CC}.jsonl`)
const since = Date.parse('2026-10-11T12:00:00.000Z')
const before = '2026-10-11T11:00:00.000Z'
const after = '2026-10-11T12:00:01.000Z'

// Formatos que o claude grava (os mesmos do teste "formato real do JSONL").
const user = (content: unknown, ts: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    parentUuid: 'p',
    isSidechain: false,
    type: 'user',
    message: { role: 'user', content },
    uuid: 'u',
    timestamp: ts,
    sessionId: CC,
    ...extra,
  })
const assistant = (text: string, ts: string) =>
  JSON.stringify({
    parentUuid: 'p',
    isSidechain: false,
    type: 'assistant',
    message: { role: 'assistant', content: [{ type: 'text', text }] },
    uuid: 'a',
    timestamp: ts,
    sessionId: CC,
  })
const queued = (prompt: string, ts: string) =>
  JSON.stringify({ type: 'attachment', attachment: { type: 'queued_command', prompt }, timestamp: ts })

afterAll(() => rmSync(HOME, { recursive: true, force: true }))

describe('deliveryProof — leitura incremental do JSONL', () => {
  it('a cada append dá o mesmo veredito que reler o arquivo inteiro', () => {
    mkdirSync(PROJECT_DIR, { recursive: true })
    writeFileSync(FILE, '')
    const texts = ['faz X', 'faz   X  ', 'outra coisa', 'ok']
    const appends = [
      `${user('ok', before)}\n${assistant('feito', before)}\n`,
      `${user('faz X', before)}\n`,
      `${user('faz X', after, { isMeta: true })}\n${user([{ type: 'tool_result', content: 'faz X' }], after)}\n`,
      // Linha cortada no meio (o claude escrevendo): conta como 'broken' até fechar.
      user('faz X', after).slice(0, 30),
      `${user('faz X', after).slice(30)}\n`,
      `${assistant('ok, fazendo', after)}\n${assistant('mais', after)}\n`,
      `${queued('outra coisa', after)}\n`,
      `${user('ok', after)}`,
    ]
    for (const piece of appends) {
      appendFileSync(FILE, piece)
      for (const text of texts) {
        expect(deliveryProof(CC, text, since)).toEqual(
          transcriptProof(readFileSync(FILE, 'utf8'), text, since),
        )
      }
    }
    expect(deliveryProof(CC, 'faz X', since)).toEqual({ verdict: 'found', answered: true })
  })

  it('transcript reescrito: o veredito não herda linhas do conteúdo antigo', () => {
    writeFileSync(FILE, `${user('faz Y', after)}\n${assistant('feito', after)}\n`)
    expect(deliveryProof(CC, 'faz Y', since)).toEqual({ verdict: 'found', answered: true })
    writeFileSync(FILE, `${user('conversa totalmente diferente e mais longa', after)}\n`)
    expect(deliveryProof(CC, 'faz Y', since)).toEqual(
      transcriptProof(readFileSync(FILE, 'utf8'), 'faz Y', since),
    )
    expect(deliveryProof(CC, 'faz Y', since).verdict).toBe('absent')
  })
})

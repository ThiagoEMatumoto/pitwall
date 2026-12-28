/** @vitest-environment node */
import { appendFileSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp', getVersion: () => '0.0.0-test' },
  BrowserWindow: { getAllWindows: () => [] },
}))
vi.mock('./db', () => ({ getDb: () => ({}) }))

import { readHistoryTitle, readTranscriptTitle } from './session-activity'

// Forma real das linhas de título (claude 2.1.351, conferida num JSONL do disco).
const aiTitle = (title: string) =>
  JSON.stringify({ type: 'ai-title', aiTitle: title, sessionId: 'cc-1' })
const customTitle = (title: string) =>
  JSON.stringify({ type: 'custom-title', customTitle: title, sessionId: 'cc-1' })
const userLine = (text: string) =>
  JSON.stringify({
    type: 'user',
    timestamp: '2026-12-17T12:00:00.000Z',
    message: { role: 'user', content: text },
  })

// A leitura antiga (arquivo inteiro a cada chamada): a referência de comportamento.
function fullReadTitle(path: string): string | null {
  let ai: string | null = null
  let custom: string | null = null
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line.trim()) continue
    try {
      const obj = JSON.parse(line.trim()) as { type?: string; aiTitle?: string; customTitle?: string }
      if (obj.type === 'custom-title' && obj.customTitle) custom = obj.customTitle
      else if (obj.type === 'ai-title' && obj.aiTitle) ai = obj.aiTitle
    } catch {
      // linha inválida
    }
  }
  return custom ?? ai
}

describe('readTranscriptTitle — leitura incremental', () => {
  let dir = ''
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cm-title-'))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('acompanha a leitura do arquivo inteiro a cada append', () => {
    const path = join(dir, 'cc-1.jsonl')
    writeFileSync(path, '')
    const appends = [
      `${userLine('oi, cita "ai-title" no texto')}\n`,
      `${aiTitle('Primeiro título')}\n`,
      `${userLine('outra')}\n${aiTitle('Título gerado 2')}\n`,
      // Linha de título ainda sendo escrita: a leitura antiga a ignorava (JSON cortado).
      customTitle('Nome do usuário').slice(0, 20),
      `${customTitle('Nome do usuário').slice(20)}\n`,
      `${aiTitle('Título gerado 3')}\n`,
      // Última linha sem '\n': a leitura antiga a contava.
      customTitle('Renomeada'),
    ]
    for (const piece of appends) {
      appendFileSync(path, piece)
      expect(readTranscriptTitle(path)).toBe(fullReadTitle(path))
    }
    expect(readTranscriptTitle(path)).toBe('Renomeada')
  })

  it('transcript reescrito com outro conteúdo: não herda o título antigo', () => {
    const path = join(dir, 'cc-2.jsonl')
    writeFileSync(path, `${customTitle('Antigo')}\n`)
    expect(readTranscriptTitle(path)).toBe('Antigo')
    writeFileSync(path, `${userLine('conversa nova e mais longa que a anterior')}\n${aiTitle('Novo')}\n`)
    expect(readTranscriptTitle(path)).toBe('Novo')
  })

  it('reads the history title at either end, preferring the latest rename after an append', async () => {
    const path = join(dir, 'large.jsonl')
    const padding = userLine('x'.repeat(256 * 1024))
    writeFileSync(path, [customTitle('Original'), padding, aiTitle('Auto')].join('\n'))
    expect(await readHistoryTitle(path, statSync(path))).toBe('Original')
    appendFileSync(path, '\n' + customTitle('Renamed'))
    expect(await readHistoryTitle(path, statSync(path))).toBe('Renamed')
  })

  it('sem arquivo: null', () => {
    expect(readTranscriptTitle(join(dir, 'nao-existe.jsonl'))).toBeNull()
  })
})

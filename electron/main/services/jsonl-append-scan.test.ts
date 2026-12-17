/** @vitest-environment node */
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createAppendScanner } from './jsonl-append-scan'

describe('createAppendScanner', () => {
  let dir = ''
  let file = ''
  let stepped: string[] = []
  const scanner = () =>
    createAppendScanner<{ lines: string[] }>(
      () => ({ lines: [] }),
      (state, line) => {
        stepped.push(line)
        state.lines.push(line)
      },
    )

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cm-append-scan-'))
    file = join(dir, 't.jsonl')
    stepped = []
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('1ª leitura: linhas completas no estado, o resto como parcial', () => {
    writeFileSync(file, 'a\nb\nc')
    const s = scanner()
    expect(s.scan(file)).toEqual({ state: { lines: ['a', 'b'] }, partial: 'c' })
  })

  it('append: só as linhas novas passam pelo step; a parcial completa entra inteira', () => {
    writeFileSync(file, 'a\nb\npar')
    const s = scanner()
    s.scan(file)
    stepped = []
    appendFileSync(file, 'cial\nd\n')
    expect(s.scan(file)).toEqual({ state: { lines: ['a', 'b', 'parcial', 'd'] }, partial: '' })
    expect(stepped).toEqual(['parcial', 'd'])
  })

  it('arquivo parado: nenhuma linha relida', () => {
    writeFileSync(file, 'a\nb\n')
    const s = scanner()
    s.scan(file)
    stepped = []
    expect(s.scan(file)?.state.lines).toEqual(['a', 'b'])
    expect(stepped).toEqual([])
  })

  it('arquivo reescrito (prefixo mudou): recomeça do zero com estado novo', () => {
    writeFileSync(file, 'primeira\nsegunda\n')
    const s = scanner()
    s.scan(file)
    writeFileSync(file, 'outra coisa\nbem maior que antes\n')
    expect(s.scan(file)?.state.lines).toEqual(['outra coisa', 'bem maior que antes'])
  })

  it('arquivo encolheu: recomeça do zero', () => {
    writeFileSync(file, 'a\nb\nc\n')
    const s = scanner()
    s.scan(file)
    writeFileSync(file, 'x\n')
    expect(s.scan(file)?.state.lines).toEqual(['x'])
  })

  it('sem arquivo: null, e o cache esquece o caminho', () => {
    const s = scanner()
    expect(s.scan(join(dir, 'nao-existe.jsonl'))).toBeNull()
    writeFileSync(file, 'a\n')
    s.scan(file)
    rmSync(file)
    expect(s.scan(file)).toBeNull()
    writeFileSync(file, 'b\n')
    expect(s.scan(file)?.state.lines).toEqual(['b'])
  })

  it('caractere multibyte cortado na fronteira do chunk de 1 MiB sai inteiro', () => {
    const filler = 'x'.repeat((1 << 20) - 1)
    writeFileSync(file, `${filler}é\nção\n`)
    const s = scanner()
    expect(s.scan(file)?.state.lines).toEqual([`${filler}é`, 'ção'])
  })

  it('appends arbitrários dão as mesmas linhas que reler tudo com split', () => {
    const s = scanner()
    writeFileSync(file, '')
    let content = ''
    const pieces = ['{"a":1}', '\n{"b"', ':2}\n\n', '{"c":"ç"}\n{"d', '":4}', '\n']
    for (const piece of pieces) {
      appendFileSync(file, piece)
      content += piece
      const parts = content.split('\n')
      const scan = s.scan(file)
      expect(scan?.state.lines).toEqual(parts.slice(0, -1))
      expect(scan?.partial).toBe(parts.at(-1))
    }
  })
})

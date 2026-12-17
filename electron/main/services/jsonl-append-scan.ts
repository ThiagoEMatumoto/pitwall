import { closeSync, fstatSync, openSync, readSync } from 'node:fs'
import { perfCount } from './perf-probe'

// Varredura incremental de um JSONL que só cresce no fim (transcript do claude):
// cada chamada lê apenas os bytes acrescentados desde a anterior e passa as linhas
// completas novas ao `step`. Reler o arquivo inteiro a cada tick custava um
// JSON.parse por linha de transcripts com dezenas de MB.

const CHUNK_BYTES = 1 << 20
// Bytes logo antes do ponto já lido: se mudaram, o arquivo foi reescrito e a
// varredura recomeça do zero em vez de somar linhas novas a um estado velho.
const GUARD_BYTES = 64
const NEWLINE = 0x0a

interface Cursor {
  dev: number
  ino: number
  size: number
  mtimeMs: number
  // Sempre logo depois de um '\n': o resto do arquivo é a linha parcial.
  offset: number
  guard: Buffer
  partial: string
}

interface Entry<S> {
  cursor: Cursor
  state: S
}

export interface AppendScan<S> {
  state: S
  // Texto depois do último '\n' (linha sendo escrita, ou a última sem '\n'). Não
  // entra no estado: quem lê decide o que fazer com ela, como o split('\n') fazia.
  partial: string
}

export interface AppendScanner<S> {
  scan(path: string): AppendScan<S> | null
  forget(path: string): void
}

function readGuard(fd: number, offset: number): Buffer {
  const length = Math.min(GUARD_BYTES, offset)
  const buf = Buffer.alloc(length)
  if (length > 0) readSync(fd, buf, 0, length, offset - length)
  return buf
}

function readFrom(
  fd: number,
  start: number,
  end: number,
  onLine: (line: string) => void,
): { offset: number; partial: string } {
  const buf = Buffer.allocUnsafe(CHUNK_BYTES)
  let carry = Buffer.alloc(0)
  let pos = start
  let offset = start
  while (pos < end) {
    const n = readSync(fd, buf, 0, Math.min(CHUNK_BYTES, end - pos), pos)
    if (n <= 0) break
    pos += n
    const chunk = carry.length > 0 ? Buffer.concat([carry, buf.subarray(0, n)]) : buf.subarray(0, n)
    let lineStart = 0
    // '\n' nunca aparece dentro de um caractere UTF-8 multibyte: cortar no byte é seguro.
    for (let nl = chunk.indexOf(NEWLINE); nl !== -1; nl = chunk.indexOf(NEWLINE, lineStart)) {
      onLine(chunk.toString('utf8', lineStart, nl))
      lineStart = nl + 1
    }
    offset = pos - (chunk.length - lineStart)
    // O buffer de leitura é reaproveitado: o resto precisa ser copiado.
    carry = Buffer.from(chunk.subarray(lineStart))
  }
  return { offset, partial: carry.toString('utf8') }
}

// `init` cria o estado vazio e `step` o atualiza com uma linha completa (sem o
// '\n'). O estado é do scanner: quem chama só lê.
export function createAppendScanner<S>(
  init: () => S,
  step: (state: S, line: string) => void,
  maxEntries = 512,
): AppendScanner<S> {
  const cache = new Map<string, Entry<S>>()

  const remember = (path: string, entry: Entry<S>): void => {
    cache.delete(path)
    cache.set(path, entry)
    if (cache.size > maxEntries) {
      const oldest = cache.keys().next().value
      if (oldest !== undefined) cache.delete(oldest)
    }
  }

  const scan = (path: string): AppendScan<S> | null => {
    let fd: number
    try {
      fd = openSync(path, 'r')
    } catch {
      cache.delete(path)
      return null
    }
    try {
      const st = fstatSync(fd)
      const known = cache.get(path)
      const same = known && known.cursor.dev === st.dev && known.cursor.ino === st.ino
      if (same && known.cursor.size === st.size && known.cursor.mtimeMs === st.mtimeMs) {
        return { state: known.state, partial: known.cursor.partial }
      }
      const resume =
        same && st.size >= known.cursor.offset && readGuard(fd, known.cursor.offset).equals(known.cursor.guard)
      const state = resume ? known.state : init()
      const start = resume ? known.cursor.offset : 0
      perfCount('jsonlScan.bytes', st.size - start)
      const { offset, partial } = readFrom(fd, start, st.size, (line) => step(state, line))
      const cursor: Cursor = {
        dev: st.dev,
        ino: st.ino,
        size: st.size,
        mtimeMs: st.mtimeMs,
        offset,
        guard: readGuard(fd, offset),
        partial,
      }
      remember(path, { cursor, state })
      return { state, partial }
    } catch {
      // Leitura falhou no meio: o estado pode ter metade das linhas novas.
      cache.delete(path)
      return null
    } finally {
      closeSync(fd)
    }
  }

  return { scan, forget: (path) => void cache.delete(path) }
}

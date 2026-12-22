// As conversas que o Codex de uma PTY tem abertas AGORA. Enquanto roda, ele mantém aberto
// para escrita o rollout da conversa na tela (inclusive a retomada, antes de qualquer
// turno) e os dos subagentes dela: medido em sessões reais da codex-cli 0.179. É o único
// sinal que acompanha /new e /resume, que não mudam nada no spawn.
import { readFileSync, readdirSync, readlinkSync } from 'node:fs'
import { basename, join, sep } from 'node:path'
import { processTree } from './hibernate/proc-tree'

const ROLLOUT = /^rollout-.+\.jsonl(?: \(deleted\))?$/
// Fora daqui fica a `.coordination.lock`, que não é de nenhuma conversa.
const LOCK = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.lock$/
const O_WRITABLE = 0o3
const O_APPEND = 0o2000

export interface OpenCodexFiles {
  rollouts: string[]
  // Os ids das conversas travadas para escrita. Vazio em CLI que não usa travas.
  locks: string[]
}

function flagsOf(dir: string, fd: string): number {
  return parseInt(/^flags:\s*(\d+)/m.exec(readFileSync(join(dir, 'fdinfo', fd), 'utf8'))?.[1] ?? '0', 8)
}

// null = o sistema não diz (sem /proc, sem permissão). [] = nenhuma aberta, ou o processo
// já saiu.
export function openCodexFiles(
  ptyPid: number,
  roots: { sessions: string; locks: string },
  procRoot = '/proc',
): OpenCodexFiles | null {
  const pids = processTree(ptyPid, procRoot)
  if (!pids) return null
  const rollouts = new Set<string>()
  const locks = new Set<string>()
  let denied = false
  for (const pid of pids) {
    const dir = join(procRoot, String(pid))
    let fds: string[]
    try {
      fds = readdirSync(join(dir, 'fd'))
    } catch (err) {
      denied ||= (err as NodeJS.ErrnoException).code !== 'ENOENT'
      continue
    }
    for (const fd of fds) {
      try {
        const path = readlinkSync(join(dir, 'fd', fd))
        const name = basename(path)
        const rollout = path.startsWith(roots.sessions + sep) && ROLLOUT.test(name)
        const lock = path.startsWith(roots.locks + sep) && LOCK.test(name)
        if (!rollout && !lock) continue
        const flags = flagsOf(dir, fd)
        if ((flags & O_WRITABLE) === 0) continue
        if (lock) locks.add(name.slice(0, -'.lock'.length))
        else if (flags & O_APPEND) rollouts.add(path)
      } catch {
        // Fechado entre a listagem e a leitura.
      }
    }
  }
  if (denied && rollouts.size + locks.size === 0) return null
  return { rollouts: [...rollouts], locks: [...locks] }
}

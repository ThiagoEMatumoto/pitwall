// As conversas que o Codex de uma PTY tem abertas AGORA. Enquanto roda, ele mantém aberto
// para escrita o rollout da conversa na tela (inclusive a retomada, antes de qualquer
// turno) e os dos subagentes dela: medido em sessões reais da codex-cli 0.179. É o único
// sinal que acompanha /new e /resume, que não mudam nada no spawn.
import { readFileSync, readdirSync, readlinkSync } from 'node:fs'
import { basename, join, sep } from 'node:path'
import { processTree } from './hibernate/proc-tree'

const ROLLOUT = /^rollout-.+\.jsonl(?: \(deleted\))?$/
const O_WRITABLE = 0o3
const O_APPEND = 0o2000

function writes(dir: string, fd: string): boolean {
  const flags = parseInt(/^flags:\s*(\d+)/m.exec(readFileSync(join(dir, 'fdinfo', fd), 'utf8'))?.[1] ?? '0', 8)
  return (flags & O_WRITABLE) !== 0 && (flags & O_APPEND) !== 0
}

// null = o sistema não diz (sem /proc, sem permissão). [] = nenhuma aberta, ou o processo
// já saiu.
export function openCodexRollouts(
  ptyPid: number,
  sessionsRoot: string,
  procRoot = '/proc',
): string[] | null {
  const pids = processTree(ptyPid, procRoot)
  if (!pids) return null
  const found = new Set<string>()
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
        if (!path.startsWith(sessionsRoot + sep) || !ROLLOUT.test(basename(path))) continue
        if (writes(dir, fd)) found.add(path)
      } catch {
        // Fechado entre a listagem e a leitura.
      }
    }
  }
  return found.size || !denied ? [...found] : null
}

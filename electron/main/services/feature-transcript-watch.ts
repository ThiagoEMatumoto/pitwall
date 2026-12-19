import chokidar, { type FSWatcher } from 'chokidar'
import { branchFromTail } from './feature-session-resolver'
import { readTail } from './session-activity'
import { retryFirstPrompt } from './session-purpose'

interface Entry {
  path: string
  branch: string | null
  pending: boolean
  full?: boolean
  timer?: ReturnType<typeof setTimeout>
  reading?: boolean
  again?: boolean
}

// O índice global avisa quando o arquivo nasce. Depois disso somente mudanças
// de branch ou o primeiro prompt de uma sessão pendente interessam à resolução.
// Não abra um timer periódico nem leia JSONL de sessões que já foram fechadas.
export class FeatureTranscriptWatch {
  private entries = new Map<string, Entry>()
  private watcher?: FSWatcher

  constructor(private readonly changed: () => void) {}

  branch(id: string, path: string): string | null | undefined {
    const entry = this.entries.get(id)
    return entry?.path === path ? entry.branch : undefined
  }

  update(id: string, path: string, branch: string | null, pending: boolean): void {
    const old = this.entries.get(id)
    if (old?.path === path) {
      old.branch = branch
      old.pending = pending
      return
    }
    if (old) this.remove(id, old)
    this.entries.set(id, { path, branch, pending })
    if (!this.watcher) {
      // O add inicial cobre uma escrita entre a leitura e a inscrição.
      this.watcher = chokidar.watch([], { persistent: false })
        .on('add', this.schedule)
        .on('change', this.schedule)
        .on('error', (err) => console.warn('[feature-resolver] watcher:', err))
    }
    this.watcher.add(path)
  }

  retain(ids: ReadonlySet<string>): void {
    for (const [id, entry] of this.entries) if (!ids.has(id)) this.remove(id, entry)
    if (!this.entries.size && this.watcher) {
      void this.watcher.close()
      this.watcher = undefined
    }
  }

  private remove(id: string, entry: Entry): void {
    clearTimeout(entry.timer)
    this.watcher?.unwatch(entry.path)
    this.entries.delete(id)
  }

  private schedule = (path: string) => {
    for (const [id, entry] of this.entries) {
      if (entry.path !== path || entry.timer) continue
      if (entry.reading) {
        entry.again = true
        continue
      }
      // Uma leitura por rajada. O fluxo contínuo não adia a leitura indefinidamente.
      entry.timer = setTimeout(() => {
        entry.timer = undefined
        void this.check(id, entry)
      }, 500)
      entry.timer.unref?.()
    }
  }

  private async check(id: string, entry: Entry): Promise<void> {
    entry.reading = true
    try {
      const tail = await readTail(entry.path)
      if (!tail || this.entries.get(id) !== entry) return
      const branch = branchFromTail(tail)
      const moved = branch !== null && branch !== entry.branch
      if (moved) entry.branch = branch
      let ready = false
      // O pedido pode já ter saído da cauda depois de uma ferramenta verbosa.
      if (entry.pending && !entry.full) {
        const prompt = await retryFirstPrompt(id, entry.path)
        if (this.entries.get(id) !== entry) return
        entry.full = prompt === 'full'
        ready = prompt === 'found'
        if (ready) entry.pending = false
      }
      if (moved || ready) this.changed()
    } catch (err) {
      console.warn('[feature-resolver] falha ao conferir alteração:', err)
    } finally {
      entry.reading = false
      if (entry.again && this.entries.get(id) === entry) {
        entry.again = false
        this.schedule(entry.path)
      }
    }
  }
}

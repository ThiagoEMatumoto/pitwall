import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { executionContext } from './execution-context'

const identity = (s: string) => s

it('captura HEAD e alterações da worktree, sem conteúdo dos arquivos nem credenciais', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'pitwall-baton-'))
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
  try {
    git('init', '-q', '-b', 'feat/revisao')
    writeFileSync(join(cwd, 'fonte local.ts'), 'antes')
    git('add', 'fonte local.ts')
    git(
      '-c',
      'user.name=Test',
      '-c',
      'user.email=dev@example.invalid',
      '-c',
      'commit.gpgSign=false',
      'commit',
      '-qm',
      'mensagem privada',
    )
    const clean = await executionContext({ cwd, linkedObjectives: [] }, identity)
    expect(clean).toContain('sem alterações locais')
    writeFileSync(join(cwd, 'fonte local.ts'), 'conteúdo privado')
    writeFileSync(join(cwd, '.env.local'), 'conteúdo privado')
    writeFileSync(join(cwd, 'novo arquivo.md'), 'conteúdo privado')
    const text = await executionContext({ cwd, linkedObjectives: ['Cobertura'] }, identity)
    expect(text).toContain('Cobertura')
    expect(text).toContain('feat/revisao')
    expect(text).toContain(git('rev-parse', '--short=12', 'HEAD'))
    expect(text).toContain('fonte local.ts')
    expect(text).toContain('novo arquivo.md')
    expect(text).not.toMatch(/\.env|conteúdo privado|mensagem privada/)
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})

it('não perde objetivos se a worktree foi removida', async () => {
  const text = await executionContext(
    { cwd: join(tmpdir(), 'inexistente-baton'), linkedObjectives: [], objective: 'Concluir' },
    identity,
  )
  expect(text).toContain('Concluir')
  expect(text).toContain('Git indisponível')
})

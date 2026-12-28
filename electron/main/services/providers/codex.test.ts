/** @vitest-environment node */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { codexProvider, CODEX_MCP_TOKEN_ENV } from './codex'
import { parseSpawnArgs } from '../spawn-args'
import { getProvider } from './registry'

const URL = 'http://127.0.0.1:47821/mcp?s=22222222-2222-2222-2222-222222222222'
const mcpConfigArg = codexProvider.mcpInject({ configPath: '', url: URL })

const base = {
  command: 'codex',
  sessionId: '11111111-1111-1111-1111-111111111111',
  name: 'ignorado pelo codex',
  mcpConfigArg,
  model: null,
  systemPromptFilePath: null,
}

describe('codexProvider.mcpInject', () => {
  it('url do MCP do Pitwall como string TOML e bearer lido de env', () => {
    expect(mcpConfigArg).toBe(
      ` -c 'mcp_servers.pitwall.url="${URL}"'` +
        ` -c 'mcp_servers.pitwall.bearer_token_env_var="${CODEX_MCP_TOKEN_ENV}"'`,
    )
  })

  it('sem url (server MCP não subiu) não injeta nada', () => {
    expect(codexProvider.mcpInject({ configPath: '/x.json' })).toBe('')
  })

  it('o token vai pelo env da PTY, nunca pela linha de comando', () => {
    expect(codexProvider.mcpEnv?.({ token: 'tok-123' })).toEqual({
      [CODEX_MCP_TOKEN_ENV]: 'tok-123',
    })
    expect(mcpConfigArg).not.toContain('tok-123')
  })
})

describe('codexProvider.buildLaunch', () => {
  it('sessão nova padrão: workspace-write + on-request, inline e com o MCP', () => {
    expect(codexProvider.buildLaunch(base)).toBe(
      `codex --no-alt-screen -s 'workspace-write' -a 'on-request'${mcpConfigArg}`,
    )
  })

  it('preserves explicit terminal effort on resume, but never a reviewer grant', () => {
    const args = parseSpawnArgs(JSON.stringify({ codexEffort: 'ultra', codexAutoReview: true }))!
    expect(args).not.toHaveProperty('codexAutoReview')
    const cmd = codexProvider.buildLaunch({ ...base, ...args, codexThreadId: 'abc' })
    expect(cmd).toContain(`-c 'model_reasoning_effort="ultra"' resume 'abc'`)
    expect(cmd).not.toContain('auto_review')
  })

  it('skips the interactive update check only when resuming a Codex terminal', () => {
    const option = "-c 'check_for_update_on_startup=false'"
    expect(codexProvider.buildLaunch(base)).not.toContain(option)
    const cmd = codexProvider.buildLaunch({ ...base, codexThreadId: 'abc' })
    expect(cmd.split(" resume 'abc'")[0]).toContain(option)
    expect(cmd).toMatch(/ resume 'abc'$/)
  })

  it('routes eligible terminal requests to the Codex reviewer only on explicit opt-in', () => {
    const options = { ...base, permissionMode: 'default', codexAutoReview: true }
    const cmd = codexProvider.buildLaunch(options)
    expect(cmd).toContain(`-s 'workspace-write' -a 'on-request'`)
    expect(cmd).toContain(`-c 'approvals_reviewer="auto_review"'`)
    for (const override of [
      { permissionMode: 'plan' },
      { permissionMode: 'bypassPermissions' },
      { codexThreadId: 'abc' },
    ]) {
      expect(codexProvider.buildLaunch({ ...options, ...override })).not.toContain('auto_review')
    }
  })

  it('keeps a prompt starting with flags out of CLI option parsing', () => {
    expect(codexProvider.buildLaunch({ ...base, initialPrompt: '--help' })).toMatch(/ -- '--help'$/)
  })

  it('plan vira read-only', () => {
    expect(codexProvider.buildLaunch({ ...base, permissionMode: 'plan' })).toBe(
      `codex --no-alt-screen -s 'read-only' -a 'on-request'${mcpConfigArg}`,
    )
  })

  it('isola cada histórico fora do argv e remove o arquivo temporário ao expirar', () => {
    vi.useFakeTimers()
    try {
      const history = 'Histórico "privado"\n' + 'x'.repeat(150_000)
      const launch = () => {
        const cmd = codexProvider.buildLaunch({
          ...base,
          model: 'gpt-5-codex',
          permissionMode: 'acceptEdits',
          systemPromptText: history,
          initialPrompt: "  Comece a tarefa do Thiago's\n",
        })
        expect(cmd).not.toContain('Histórico')
        expect(cmd.length).toBeLessThan(2048)
        expect(cmd).not.toContain('model_instructions_file')
        expect(cmd).toContain(` -m 'gpt-5-codex' -c 'developer_instructions=`)
        expect(cmd.endsWith(` 'Comece a tarefa do Thiago'\\''s'`)).toBe(true)
        const value = cmd.match(/'developer_instructions=(".*?")' /)![1]
        const path = JSON.parse(JSON.parse(value).match(/em (".*?")\./)[1])
        expect(readFileSync(path, 'utf8')).toBe(history)
        if (process.platform !== 'win32') {
          expect(statSync(path).mode & 0o777).toBe(0o600)
          expect(statSync(dirname(path)).mode & 0o777).toBe(0o700)
        }
        return path
      }
      const a = launch()
      const b = launch()
      expect(a).not.toBe(b)
      vi.advanceTimersByTime(24 * 60 * 60 * 1000)
      expect(existsSync(dirname(a))).toBe(false)
      expect(existsSync(dirname(b))).toBe(false)
    } finally {
      vi.runOnlyPendingTimers()
      vi.useRealTimers()
    }
  })

  it('ignora o que é só do claude (resume, effort, advisor, denylist, settings)', () => {
    const cmd = codexProvider.buildLaunch({
      ...base,
      resume: true,
      effort: 'high',
      advisorModel: 'opus',
      settingsFilePath: '/tmp/cm/session-settings/s1.json',
    })
    expect(cmd).toBe(codexProvider.buildLaunch(base))
  })

  it('nunca sai com sandbox aberta nem sem aprovação, nem em bypassPermissions', () => {
    const cmd = codexProvider.buildLaunch({ ...base, permissionMode: 'bypassPermissions' })
    expect(cmd).not.toContain('danger-full-access')
    expect(cmd).not.toContain('--dangerously')
    expect(cmd).not.toMatch(/-a 'never'/)
  })
})

describe('codexProvider', () => {
  it('resolveCommand usa app_prefs.codex_command e cai em codex', () => {
    expect(
      codexProvider.resolveCommand((k) => (k === 'codex_command' ? '/opt/codex' : undefined)),
    ).toBe('/opt/codex')
    expect(codexProvider.resolveCommand(() => undefined)).toBe('codex')
  })

  it('chat próprio e sem recursos específicos da CLI do Claude', () => {
    expect(codexProvider.supports).toEqual({
      resume: false,
      nativeTranscript: false,
      tuiMenus: false,
      permissionModes: true,
      chatView: true,
    })
    const cmd = codexProvider.buildLaunch({
      ...base,
      permissionMode: 'plan',
      codexThreadId: 'test-id',
    })
    expect(cmd).toContain(" -s 'read-only'")
    expect(cmd).toMatch(/ resume 'test-id'$/)
  })

  it('está registrado', () => {
    expect(getProvider('codex')).toBe(codexProvider)
  })
})

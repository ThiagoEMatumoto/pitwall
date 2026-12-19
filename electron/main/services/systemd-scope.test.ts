import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// Fixa a RAM para que a trava de 90% não altere os casos de pref e argv no CI.
vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:os')>()),
  totalmem: () => 32 * 1024 ** 3,
}))

const getPref = vi.fn()
vi.mock('./prefs-store', () => ({
  getPref: (key: string, fallback: unknown) => getPref(key, fallback),
}))

type ExecCb = (err: (Error & { killed?: boolean }) | null, stdout: string, stderr: string) => void
const execFile = vi.fn()
vi.mock('node:child_process', () => {
  const mod = { execFile: (...args: unknown[]) => execFile(...args) }
  return { ...mod, default: mod }
})

import {
  SESSION_MEMORY_MAX_PREF,
  BOOT_PROBE_CEILING_MS,
  bootScopeProbeCeilingHits,
  bootScopeProbePending,
  sessionMemoryLimits,
  memoryLimitsFromGB,
  SCOPE_RETRY_BACKOFF_MS,
  armOrphanSweep,
  SYSTEMD_SCOPE_PREF,
  bootScopeProbeSettled,
  ensureScopeProbe,
  isPermanentScopeFailure,
  reportScopeFailure,
  resetScopeProbeForTests,
  scopeState,
  scopeUnitName,
  scopeWrapEnabled,
  startBootScopeProbe,
  sweepOrphanScopes,
  unitOwnerPid,
  wrapInScope,
} from './systemd-scope'

const originalPlatform = process.platform
const originalRuntime = process.env.XDG_RUNTIME_DIR

function setPlatform(p: string): void {
  Object.defineProperty(process, 'platform', { value: p })
}

beforeEach(() => {
  resetScopeProbeForTests()
  getPref.mockReset().mockImplementation((_k: string, fallback: unknown) => fallback)
  execFile.mockReset()
  setPlatform('linux')
  process.env.XDG_RUNTIME_DIR = '/run/user/1000'
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'info').mockImplementation(() => {})
})

afterEach(() => {
  setPlatform(originalPlatform)
  if (originalRuntime === undefined) delete process.env.XDG_RUNTIME_DIR
  else process.env.XDG_RUNTIME_DIR = originalRuntime
})

// Assíncrono como o execFile real: o callback nunca roda dentro da chamada.
function probeExits(err: (Error & { killed?: boolean }) | null, stderr = ''): void {
  execFile.mockImplementation((_cmd: string, _args: string[], _opts: unknown, cb: ExecCb) =>
    setImmediate(() => cb(err, '', stderr)),
  )
}

describe('scopeUnitName', () => {
  it('carrega o pid do main, os 8 primeiros alfanuméricos do id e o timestamp', () => {
    const unit = scopeUnitName('3f2a9c1e-7b4d-4e8a', 1700, 4242)
    expect(unit).toBe('app-pitwall-session-4242-3f2a9c1e-1700')
    expect(unitOwnerPid(unit)).toBe(4242)
  })

  it('descarta caracteres inválidos em nome de unit', () => {
    expect(scopeUnitName('a/b c\\d', 1, 7)).toBe('app-pitwall-session-7-abcd-1')
    expect(scopeUnitName('---', 1, 7)).toBe('app-pitwall-session-7-session-1')
  })

  it('unit sem pid do dono não tem dono', () => {
    expect(unitOwnerPid('app-pitwall-session-abc')).toBeNull()
  })
})

describe('wrapInScope', () => {
  it('envolve o argv do shell de login, não o binário do claude', () => {
    const shellArgs = ['-l', '-i', '-c', 'exec claude --resume x']
    expect(wrapInScope('/usr/bin/zsh', shellArgs, 'app-pitwall-session-1-abc-1')).toEqual({
      command: 'systemd-run',
      args: [
        '--user',
        '--scope',
        '--quiet',
        '--collect',
        '--slice=app.slice',
        '--unit=app-pitwall-session-1-abc-1',
        '--',
        '/usr/bin/zsh',
        ...shellArgs,
      ],
    })
  })
})

describe('probe e estado', () => {
  it('liga o wrapper quando o probe sai com 0', async () => {
    probeExits(null)
    expect(await ensureScopeProbe()).toBe(true)
    expect(scopeWrapEnabled()).toBe(true)
    expect(scopeState()).toEqual({ kind: 'ok' })
    expect(execFile).toHaveBeenCalledWith(
      'systemd-run',
      ['--user', '--scope', '--quiet', '--collect', '--', 'true'],
      { timeout: 2_000 },
      expect.any(Function),
    )
  })

  it('probes concorrentes viram uma execução só', async () => {
    probeExits(null)
    await Promise.all([ensureScopeProbe(), ensureScopeProbe()])
    expect(execFile).toHaveBeenCalledTimes(1)
  })

  it('sem conexão com o user manager → backoff (o manager travado sob pressão volta)', async () => {
    probeExits(
      new Error('Command failed'),
      'Failed to connect to user scope bus via local transport',
    )
    expect(await ensureScopeProbe()).toBe(false)
    expect(scopeState().kind).toBe('backoff')
  })

  it('XDG_RUNTIME_DIR ausente → indisponível, sem rodar o probe', async () => {
    delete process.env.XDG_RUNTIME_DIR
    expect(await ensureScopeProbe()).toBe(false)
    expect(scopeState().kind).toBe('unavailable')
    expect(execFile).not.toHaveBeenCalled()
  })

  it('5 backoffs seguidos sem sucesso viram indisponível', () => {
    for (let i = 0; i < 4; i++) reportScopeFailure('Failed to connect to user scope bus')
    expect(scopeState().kind).toBe('backoff')
    reportScopeFailure('Failed to connect to user scope bus')
    expect(scopeState().kind).toBe('unavailable')
  })

  it('binário ausente → indisponível', async () => {
    probeExits(Object.assign(new Error('spawn systemd-run ENOENT'), { code: 'ENOENT' }))
    await ensureScopeProbe()
    expect(scopeState().kind).toBe('unavailable')
  })

  it('timeout do probe → backoff de 60s e novo probe preguiçoso depois dele', async () => {
    probeExits(Object.assign(new Error('Command failed'), { killed: true }))
    const t0 = Date.now()
    expect(await ensureScopeProbe()).toBe(false)
    const st = scopeState()
    expect(st.kind).toBe('backoff')
    expect(st.kind === 'backoff' && st.retryAt).toBeGreaterThanOrEqual(t0 + SCOPE_RETRY_BACKOFF_MS)

    // Dentro do backoff: spawn direto, sem novo probe.
    expect(scopeWrapEnabled(t0 + 1_000)).toBe(false)
    expect(execFile).toHaveBeenCalledTimes(1)

    // Fim do backoff: este spawn ainda vai direto, mas o probe roda de novo.
    probeExits(null)
    expect(scopeWrapEnabled(t0 + SCOPE_RETRY_BACKOFF_MS + 1)).toBe(false)
    expect(execFile).toHaveBeenCalledTimes(2)
    await ensureScopeProbe()
    expect(scopeWrapEnabled()).toBe(true)
  })

  it('falha de runtime transitória só suspende; só ENOENT desliga', () => {
    expect(
      isPermanentScopeFailure('Failed to start transient scope unit: Unit x.scope already exists.'),
    ).toBe(false)
    reportScopeFailure('Failed to start transient scope unit: Unit x.scope already exists.')
    expect(scopeState().kind).toBe('backoff')
    reportScopeFailure('spawn systemd-run ENOENT')
    expect(scopeState().kind).toBe('unavailable')
  })

  it('fora do Linux é sempre spawn direto', async () => {
    setPlatform('darwin')
    expect(await ensureScopeProbe()).toBe(false)
    expect(execFile).not.toHaveBeenCalled()
  })

  it('a pref desliga sem release, lida a cada spawn', async () => {
    probeExits(null)
    await ensureScopeProbe()
    getPref.mockImplementation((k: string, fallback: unknown) =>
      k === SYSTEMD_SCOPE_PREF ? false : fallback,
    )
    expect(scopeWrapEnabled()).toBe(false)
    getPref.mockImplementation((_k: string, fallback: unknown) => fallback)
    expect(scopeWrapEnabled()).toBe(true)
  })

  it('sem wrapper antes do probe terminar', () => {
    expect(scopeWrapEnabled()).toBe(false)
  })
})

describe('probe do boot', () => {
  it('quem espera o boot só segue com o resultado do probe já gravado', async () => {
    probeExits(null)
    void startBootScopeProbe()
    expect(scopeState().kind).toBe('unknown')
    await bootScopeProbeSettled()
    expect(scopeWrapEnabled()).toBe(true)
  })

  it('é um probe só, mesmo chamado de novo depois de terminar', async () => {
    probeExits(null)
    await startBootScopeProbe()
    await startBootScopeProbe()
    expect(execFile).toHaveBeenCalledTimes(1)
  })

  it('probe que estoura o timeout solta a espera, e o spawn segue direto', async () => {
    const timedOut = Object.assign(new Error('timeout'), { killed: true })
    probeExits(timedOut)
    void startBootScopeProbe()
    await bootScopeProbeSettled()
    expect(scopeState().kind).toBe('backoff')
    expect(scopeWrapEnabled()).toBe(false)
  })

  it('sem probe do boot iniciado, a espera não segura ninguém', async () => {
    await expect(bootScopeProbeSettled()).resolves.toBeUndefined()
    expect(execFile).not.toHaveBeenCalled()
  })
})

describe('teto do probe do boot', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('fica pendente até o probe responder', async () => {
    probeExits(null)
    void startBootScopeProbe()
    expect(bootScopeProbePending()).toBe(true)
    await bootScopeProbeSettled()
    expect(bootScopeProbePending()).toBe(false)
  })

  it('systemd-run pendurado: o boot solta no teto, sem scope, e conta', async () => {
    vi.useFakeTimers()
    execFile.mockImplementation(() => {})
    const settled = vi.fn()
    void startBootScopeProbe()
    void bootScopeProbeSettled().then(settled)

    await vi.advanceTimersByTimeAsync(BOOT_PROBE_CEILING_MS - 1)
    expect(settled).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(settled).toHaveBeenCalledTimes(1)
    expect(bootScopeProbePending()).toBe(false)
    expect(bootScopeProbeCeilingHits()).toBe(1)
    expect(scopeWrapEnabled()).toBe(false)
  })

  it('probe que responde antes do teto não conta', async () => {
    probeExits(null)
    await startBootScopeProbe()
    expect(bootScopeProbeCeilingHits()).toBe(0)
  })
})

describe('sweepOrphanScopes', () => {
  // Prefixo próprio: o sweep nunca alcança as units app-pitwall-session-* reais.
  const PREFIX = `app-pitwall-test-${Math.random().toString(36).slice(2, 10)}-`
  const deadPid = 2 ** 22 + 12345 // acima do pid_max padrão: nunca existe

  function routeList(listing: string): void {
    execFile.mockImplementation((cmd: string, args: string[], opts: unknown, cb?: ExecCb) => {
      const done = (typeof opts === 'function' ? opts : cb) as ExecCb
      if (cmd === 'systemctl' && args.includes('list-units')) done(null, listing, '')
      else done(null, '', '')
    })
  }
  const stopCalls = (): string[][] =>
    execFile.mock.calls
      .filter((c) => c[0] === 'systemctl' && (c[1] as string[]).includes('stop'))
      .map((c) => c[1] as string[])

  it('para só as units cujo main não existe mais', async () => {
    probeExits(null)
    await ensureScopeProbe()
    routeList(
      [
        `${PREFIX}${deadPid}-aaaa1111-1.scope loaded active running zsh`,
        `${PREFIX}${process.pid}-bbbb2222-2.scope loaded active running zsh`,
        `${PREFIX}legacy.scope loaded active running zsh`,
        '',
      ].join('\n'),
    )
    const stopped = await sweepOrphanScopes(PREFIX)
    expect(stopped).toEqual([`${PREFIX}${deadPid}-aaaa1111-1`])
    expect(execFile).toHaveBeenCalledWith(
      'systemctl',
      ['--user', 'stop', '--no-block', `${PREFIX}${deadPid}-aaaa1111-1.scope`],
      expect.any(Function),
    )
  })

  it('com prefixo de teste, não lista nem para nenhuma app-pitwall-session-*', async () => {
    probeExits(null)
    await ensureScopeProbe()
    const realUnit = `app-pitwall-session-${deadPid}-x-1`
    routeList(`${realUnit}.scope loaded active running zsh\n`)
    expect(await sweepOrphanScopes(PREFIX)).toEqual([])
    const list = execFile.mock.calls.find(
      (c) => c[0] === 'systemctl' && (c[1] as string[]).includes('list-units'),
    )?.[1] as string[]
    expect(list).toContain(`${PREFIX}*.scope`)
    expect(list.some((a) => a.startsWith('app-pitwall-session-'))).toBe(false)
    expect(stopCalls()).toEqual([])
  })

  it('rejeita prefixo que não termina em - ou tem caractere fora de [a-z0-9-]', () => {
    expect(() => sweepOrphanScopes('app-pitwall-test')).toThrow(/prefixo/)
    expect(() => sweepOrphanScopes('app-pitwall-*-')).toThrow(/prefixo/)
    expect(() => sweepOrphanScopes('App-pitwall-')).toThrow(/prefixo/)
  })

  it('sem argumento varre o prefixo de produção', async () => {
    probeExits(null)
    await ensureScopeProbe()
    routeList('')
    await sweepOrphanScopes()
    expect(execFile).toHaveBeenCalledWith(
      'systemctl',
      ['--user', 'list-units', '--plain', '--no-legend', 'app-pitwall-session-*.scope'],
      expect.anything(),
      expect.any(Function),
    )
  })

  it('não varre quando os scopes não estão em uso', async () => {
    expect(await sweepOrphanScopes(PREFIX)).toEqual([])
    expect(execFile).not.toHaveBeenCalled()
  })
})

describe('política da varredura de órfãos', () => {
  function routeExec(listing: string): void {
    execFile.mockImplementation((cmd: string, args: string[], opts: unknown, cb?: ExecCb) => {
      const done = (typeof opts === 'function' ? opts : cb) as ExecCb
      setImmediate(() =>
        done(null, cmd === 'systemctl' && args.includes('list-units') ? listing : '', ''),
      )
    })
  }
  const listed = (): number =>
    execFile.mock.calls.filter(
      (c) => c[0] === 'systemctl' && (c[1] as string[]).includes('list-units'),
    ).length

  it('depois de crash/kill, o primeiro probe ok varre uma vez', async () => {
    routeExec('')
    armOrphanSweep(false)
    await ensureScopeProbe()
    await new Promise((r) => setImmediate(r))
    expect(listed()).toBe(1)
    await ensureScopeProbe()
    await new Promise((r) => setImmediate(r))
    expect(listed()).toBe(1)
  })

  it('depois de quit limpo não varre: o que ficou rodando foi de propósito', async () => {
    routeExec('')
    armOrphanSweep(true)
    await ensureScopeProbe()
    await new Promise((r) => setImmediate(r))
    expect(listed()).toBe(0)
  })

  it('boot em backoff varre quando o probe volta a dar ok', async () => {
    probeExits(Object.assign(new Error('Command failed'), { killed: true }))
    armOrphanSweep(false)
    await ensureScopeProbe()
    expect(scopeState().kind).toBe('backoff')
    routeExec('')
    await ensureScopeProbe()
    await new Promise((r) => setImmediate(r))
    expect(listed()).toBe(1)
  })
})

describe('teto de memória por sessão', () => {
  it('Max em GB, sem High nem swap', () => {
    expect(memoryLimitsFromGB(18)).toEqual({ max: '18G', swapMax: '0' })
  })

  it('Max pequeno também fica sem High e sem swap', () => {
    expect(memoryLimitsFromGB(4)).toEqual({ max: '4G', swapMax: '0' })
  })

  it('só 0 explícito desliga; inválido cai no default de 18', () => {
    expect(memoryLimitsFromGB(0)).toBeNull()
    for (const bad of [true, 'abc', null, undefined, Number.NaN, -3, Infinity]) {
      expect(memoryLimitsFromGB(bad)?.max).toBe('18G')
    }
  })

  it('arredonda para inteiro ≥ 2', () => {
    expect(memoryLimitsFromGB(0.5)).toEqual({ max: '2G', swapMax: '0' })
    expect(memoryLimitsFromGB(13.6)?.max).toBe('14G')
  })

  it('nunca passa de 90% da RAM total', () => {
    const ram32 = 32 * 1024 ** 3
    expect(memoryLimitsFromGB(18, 16 * 1024 ** 3)?.max).toBe('14G')
    expect(memoryLimitsFromGB(undefined, 8 * 1024 ** 3)?.max).toBe('7G')
    expect(memoryLimitsFromGB(1e21, ram32)).toEqual({ max: '28G', swapMax: '0' })
    expect(memoryLimitsFromGB(14, ram32)?.max).toBe('14G')
  })

  it('a pref lida a cada spawn passa pela mesma validação', () => {
    for (const [stored, expected] of [
      [true, '18G'],
      ['abc', '18G'],
      [null, '18G'],
      [8, '8G'],
    ] as const) {
      getPref.mockImplementation((k: string, fallback: unknown) =>
        k === SESSION_MEMORY_MAX_PREF ? stored : fallback,
      )
      expect(sessionMemoryLimits()?.max).toBe(expected)
    }
    getPref.mockImplementation((k: string, fallback: unknown) =>
      k === SESSION_MEMORY_MAX_PREF ? 0 : fallback,
    )
    expect(sessionMemoryLimits()).toBeNull()
  })

  it('"Failed to parse" do systemd-run não entra no backoff', async () => {
    probeExits(null)
    await ensureScopeProbe()
    reportScopeFailure('Failed to parse MemoryMax= value: 1e21G')
    expect(scopeState().kind).toBe('ok')
  })

  it('as propriedades vão antes do --, no argv do systemd-run', () => {
    const { args } = wrapInScope('/usr/bin/zsh', ['-l'], 'u', memoryLimitsFromGB(18))
    const sep = args.indexOf('--')
    expect(args.slice(0, sep)).toEqual(
      expect.arrayContaining(['-p', 'MemoryMax=18G', 'MemorySwapMax=0']),
    )
    // MemoryHigh estrangula perto do teto e faz o systemd-oomd matar o scope inteiro.
    expect(args.some((a) => a.startsWith('MemoryHigh='))).toBe(false)
    expect(args.slice(sep + 1)).toEqual(['/usr/bin/zsh', '-l'])
  })

  it('com teto de memória, OOMPolicy=continue: o kernel matar um processo não para o scope', () => {
    const { args } = wrapInScope('/usr/bin/zsh', ['-l'], 'u', memoryLimitsFromGB(14))
    const sep = args.indexOf('--')
    const props = args.slice(0, sep)
    expect(props[props.indexOf('OOMPolicy=continue') - 1]).toBe('-p')
  })

  it('argv final completo: só MemoryMax, swap 0 e OOMPolicy=continue', () => {
    expect(wrapInScope('/usr/bin/zsh', ['-l'], 'app-u', memoryLimitsFromGB(18)).args).toEqual([
      '--user',
      '--scope',
      '--quiet',
      '--collect',
      '--slice=app.slice',
      '--unit=app-u',
      '-p',
      'MemoryMax=18G',
      '-p',
      'MemorySwapMax=0',
      '-p',
      'OOMPolicy=continue',
      '--',
      '/usr/bin/zsh',
      '-l',
    ])
  })

  it('sem limites, o argv é o de antes', () => {
    expect(wrapInScope('sh', [], 'u').args).not.toContain('-p')
  })
})

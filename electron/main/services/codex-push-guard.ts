// `git push origin x` nem sempre publica em x: push.default=upstream e remote.origin.push
// escolhem outra branch, um pushurl, outro repositório, e push.followTags leva tags
// junto. O push só é aceito sozinho
// quando a configuração em vigor comprova o destino.
import type { CodexPushRef } from './codex-approval-policy'
import { git } from './codex-hooks-guard'

const RISK =
  'Pitwall: a configuração do git não garante que este push vá só para a mesma branch na origin.'
// Publicam mais do que a branch: tags anotadas e commits dos submódulos.
const EXTRAS = ['push.followtags', 'push.recursesubmodules', 'submodule.recurse']
const OFF = /^(?:false|no|off|0|check)$/i
const SAME_NAME = new Set(['simple', 'current'])

async function originConfig(cwd: string, env: NodeJS.ProcessEnv): Promise<Map<string, string>> {
  // A url está sempre lá, então nenhuma chave encontrada também é erro.
  const pattern =
    '^(push\\.(default|followtags|recursesubmodules)|submodule\\.recurse|remote\\.origin\\.(url|push|mirror))$'
  const listed = await git(cwd, env, 'config', '--null', '--get-regexp', pattern)
  return new Map(
    listed
      .split('\0')
      .filter(Boolean)
      .map((entry) => {
        const [key, ...value] = entry.split('\n')
        return [key.toLowerCase(), value.join('\n')]
      }),
  )
}

// Por que o push precisa do humano; null = vai para a mesma branch na origin.
export async function pushRisk(
  refs: readonly CodexPushRef[],
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<string | null> {
  if (!refs.length) return null
  try {
    const config = await originConfig(cwd, env)
    if (config.has('remote.origin.mirror')) return RISK
    if (EXTRAS.some((key) => !OFF.test(config.get(key) ?? 'false'))) return RISK
    const urls = (...flags: string[]) => git(cwd, env, 'remote', 'get-url', ...flags, '--all', 'origin')
    const url = await urls()
    if (!url || url.includes('\n') || url !== (await urls('--push'))) return RISK
    const pushDefault = config.get('push.default')
    const mapped =
      config.has('remote.origin.push') || (pushDefault !== undefined && !SAME_NAME.has(pushDefault))
    for (const { branch, explicit } of refs) {
      if (mapped && !explicit) return RISK
      // Uma ref simbólica publicaria a branch para a qual aponta.
      const ref = `refs/heads/${branch}`
      const found = await git(cwd, env, 'for-each-ref', '--format=%(refname) %(symref)', ref)
      if (found !== `${ref} `) return RISK
    }
    return null
  } catch {
    return RISK
  }
}

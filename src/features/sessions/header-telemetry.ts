import { MODEL_LABELS, modelAliasFromId } from '../../../shared/models'

// Nome do modelo na faixa de telemetria: 'claude-opus-5-5' → 'Opus 5.5'. A
// versão só entra quando vem logo depois da família; o resto (id antigo, id de
// outro provider) cai no id sem o prefixo 'claude-' e sem a data, em vez de um
// nome inventado.
export function modelDisplayName(id: string): string {
  const bare = id
    .replace(/\[[^\]]*\]$/, '')
    .replace(/^claude-/, '')
    .replace(/-\d{8}$/, '')
  const alias = modelAliasFromId(bare)
  if (!alias) return bare
  const afterFamily = bare.toLowerCase().split(alias)[1] ?? ''
  const version = afterFamily.match(/^-(\d+)(?:-(\d+))?/)
  if (!version) return MODEL_LABELS[alias]
  return `${MODEL_LABELS[alias]} ${version[2] ? `${version[1]}.${version[2]}` : version[1]}`
}

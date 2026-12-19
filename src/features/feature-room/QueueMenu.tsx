import { useRegisterCommands, type ContextCommand } from '../command-palette/context-commands'
import { MenuRow, MoreMenu } from './room-ui'

export function QueueMenu({
  id,
  who,
  testId,
  disabled,
  commands,
}: {
  id: string
  who: string
  testId: string
  disabled: boolean
  commands: ContextCommand[]
}) {
  useRegisterCommands(disabled ? null : { id, group: `Fila da sala · ${who}`, commands })
  return (
    <MoreMenu label="Mais ações" testId={testId} disabled={disabled}>
      {commands.map(({ label, icon, danger, run }) => (
        <MenuRow key={label} label={label} icon={icon} danger={danger} onClick={run} />
      ))}
    </MoreMenu>
  )
}

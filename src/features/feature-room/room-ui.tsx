import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type ReactNode,
} from 'react'
import { Ellipsis, type LucideIcon } from 'lucide-react'
import { Icon } from '@/components/ui/Icon'
import { IconButton, Popover } from '@/components/ui/primitives'
import { cx } from '@/features/brand/cx'
import { TONE_COLOR } from '@/features/session-canvas/card-indicator'
import type { HandoffStatus } from '../../../shared/types/ipc'
import type { GlyphShape } from './room-labels'
import type { ExecState, RoomSessionRow } from './room-model'

// A espera não leva matiz aqui: na Room a cor da atenção é só da fila.
const GLYPH_COLOR: Record<GlyphShape, string> = {
  needs: 'var(--color-text-dim)',
  run: TONE_COLOR.working,
  ok: TONE_COLOR.done,
  warn: 'var(--color-danger)',
  stop: TONE_COLOR.interrupted,
  dim: TONE_COLOR.ended,
}

// Forma + cor: dá para ler sem depender só da cor.
export function Glyph({
  shape,
  color = GLYPH_COLOR[shape],
}: {
  shape: GlyphShape
  color?: string
}) {
  const base = 'relative inline-block h-g3 w-g3 shrink-0'
  if (shape === 'ok')
    return (
      <span aria-hidden className={`${base} text-center text-label font-bold`} style={{ color }}>
        ✓
      </span>
    )
  const inner: Record<Exclude<GlyphShape, 'ok'>, CSSProperties> = {
    needs: { inset: 2, background: color, transform: 'rotate(45deg)', borderRadius: 1 },
    run: { inset: 2, background: color, borderRadius: '50%' },
    warn: { inset: 1, background: color, clipPath: 'polygon(50% 0, 100% 100%, 0 100%)' },
    stop: { inset: 2.5, background: color, borderRadius: 1 },
    dim: { inset: 2, border: `1.5px solid ${color}`, borderRadius: '50%' },
  }
  return (
    <span aria-hidden className={base}>
      <span className="absolute" style={inner[shape]} />
    </span>
  )
}

const WORK_GLYPH: Record<HandoffStatus, GlyphShape> = {
  needs_input: 'needs',
  pending: 'run',
  approved: 'run',
  running: 'run',
  done: 'ok',
  failed: 'warn',
  interrupted: 'stop',
  rejected: 'dim',
}

export function rowGlyph(row: RoomSessionRow): GlyphShape {
  if (row.work) return WORK_GLYPH[row.work.status]
  return row.exec === 'working' || row.exec === 'starting' ? 'run' : 'dim'
}

const EXEC_COLOR: Record<ExecState, string> = {
  starting: TONE_COLOR.starting,
  working: TONE_COLOR.working,
  waiting: 'var(--color-text-dim)',
  idle: TONE_COLOR.ended,
  ended: TONE_COLOR.ended,
  gone: TONE_COLOR.ended,
}

// Ponto da execução da PTY: indicador separado do status do trabalho (handoff).
export function ExecDot({ exec, color = EXEC_COLOR[exec] }: { exec: ExecState; color?: string }) {
  return (
    <span
      aria-hidden
      className="inline-block h-g1 w-g1 shrink-0 rounded-full"
      style={{ background: color }}
    />
  )
}

export function SectionHead({
  id,
  title,
  children,
}: {
  id: string
  title: string
  children?: ReactNode
}) {
  return (
    <div className="mb-g2 flex min-w-0 items-baseline gap-g2 [&>span]:min-w-0 [&>span]:truncate">
      <h2
        id={id}
        className="m-0 shrink-0 whitespace-nowrap text-caption font-medium text-text-dim"
      >
        {title}
      </h2>
      {children}
    </div>
  )
}

// Fecha o "…" antes da ação da linha: o foco volta ao trigger e a ação (um Peek
// que abre painel, por exemplo) ainda pode levá-lo adiante.
const CloseMenu = createContext<() => void>(() => {})

// O "…" das ações secundárias (molde do PistaMenu): o que sai da vista fica a um
// clique, com o mesmo nome acessível de antes.
export function MoreMenu({
  label,
  testId,
  disabled = false,
  children,
}: {
  label: string
  testId: string
  disabled?: boolean
  children: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const anchorRef = useRef<HTMLButtonElement>(null)
  const shown = open && !disabled
  const close = useCallback(() => {
    setOpen(false)
    anchorRef.current?.focus()
  }, [])
  return (
    <>
      <IconButton
        ref={anchorRef}
        size="sm"
        variant="ghost"
        label={label}
        icon={<Icon as={Ellipsis} size={16} />}
        aria-haspopup="dialog"
        aria-expanded={shown}
        data-testid={testId}
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
      />
      <Popover
        open={shown}
        onOpenChange={setOpen}
        anchorRef={anchorRef}
        align="end"
        aria-label={label}
        className="flex min-w-g48 flex-col p-g1"
      >
        <CloseMenu.Provider value={close}>{children}</CloseMenu.Provider>
      </Popover>
    </>
  )
}

export function MenuRow({
  label,
  icon,
  danger = false,
  onClick,
  className,
  ...rest
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> & {
  label: string
  icon?: LucideIcon
  danger?: boolean
  'data-testid'?: string
}) {
  const close = useContext(CloseMenu)
  return (
    <button
      type="button"
      {...rest}
      onClick={(e) => {
        close()
        onClick?.(e)
      }}
      className={cx(
        'focus-ring flex h-g8 w-full items-center gap-g2 rounded-control px-g2 text-left text-ui transition-colors duration-(--duration-fast) hover:bg-fill-hover active:bg-fill-active',
        danger ? 'text-danger' : 'text-text',
        className,
      )}
    >
      {icon && (
        <Icon
          as={icon}
          size={14}
          className={cx('shrink-0', danger ? 'text-danger' : 'text-text-dim')}
        />
      )}
      <span className="min-w-0 flex-1 truncate">{label}</span>
    </button>
  )
}

// Componentes de outras áreas montados na Room (chat e Terminal da mãe, menu de
// atenção, composer do tile) ainda não têm foco visível em todos os controles.
// O contêiner que os hospeda desenha o anel até a origem ganhar focus-ring.
export const HOSTED_FOCUS =
  '[&_:focus-visible]:outline-solid [&_:focus-visible]:outline-2 [&_:focus-visible]:outline-offset-2 [&_:focus-visible]:outline-focus-ring'

// Painel da mãe: o composer do chat já desenha o próprio halo (focus-within), então
// o anel do hospedeiro fica só nos controles; no campo ele virava um segundo anel.
export const HOSTED_FOCUS_CONTROLS =
  '[&_:focus-visible:not(textarea)]:outline-solid [&_:focus-visible:not(textarea)]:outline-2 [&_:focus-visible:not(textarea)]:outline-offset-2 [&_:focus-visible:not(textarea)]:outline-focus-ring'

const CLOCK_MS = 30_000

// Um relógio por superfície (não um timer por tile): "parada há X min", "há 2 min".
// intervalMs null = relógio parado (nada na tela depende da hora).
export function useNow(intervalMs: number | null = CLOCK_MS): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (intervalMs == null) return
    const t = window.setInterval(() => setNow(Date.now()), intervalMs)
    return () => window.clearInterval(t)
  }, [intervalMs])
  return now
}

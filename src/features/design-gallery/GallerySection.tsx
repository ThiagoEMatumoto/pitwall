import type { ReactNode } from 'react'

interface Props {
  id: string
  title: string
  description?: ReactNode
  children: ReactNode
}

export function GallerySection({ id, title, description, children }: Props) {
  return (
    <section data-testid={`gallery-${id}`} aria-labelledby={`gallery-${id}-title`}>
      <h2 id={`gallery-${id}-title`} className="text-title text-text">
        {title}
      </h2>
      {description && <p className="mt-g1 max-w-3xl text-ui text-text-dim">{description}</p>}
      <div className="mt-g4">{children}</div>
    </section>
  )
}

// Nome do token em mono + valor lido em runtime.
export function TokenLabel({ name, value }: { name: string; value?: string }) {
  return (
    <span className="flex min-w-0 flex-col">
      <span className="truncate font-mono text-label text-text">{name}</span>
      {value !== undefined && (
        <span className="truncate font-mono text-caption text-text-dim" title={value}>
          {value || '—'}
        </span>
      )}
    </span>
  )
}

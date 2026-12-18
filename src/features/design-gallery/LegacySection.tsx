import type { ReactNode } from 'react'
import { Button as UiButton } from '@/components/ui/Button'
import { Button as BrandButton } from '@/features/brand'
import { GallerySection } from './GallerySection'

const UI_VARIANTS = ['primary', 'ghost', 'danger'] as const
const BRAND_VARIANTS = ['primary', 'secondary', 'ghost', 'danger'] as const
const BRAND_SIZES = ['sm', 'md'] as const

function Column({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-g3 rounded-panel border border-hairline p-g4">
      <h3 className="font-mono text-label text-text">{title}</h3>
      {children}
    </div>
  )
}

export function LegacySection() {
  return (
    <GallerySection
      id="legacy"
      title="Botões legados"
      description="Os dois Buttons antigos, que viram adaptadores dos primitivos. Lado a lado para comparar."
    >
      <div className="grid grid-cols-2 gap-g4">
        <Column title="@/components/ui/Button">
          <div className="flex flex-wrap items-center gap-g3">
            {UI_VARIANTS.map((variant) => (
              <UiButton key={variant} variant={variant}>
                {variant}
              </UiButton>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-g3">
            {UI_VARIANTS.map((variant) => (
              <UiButton key={variant} variant={variant} disabled>
                {variant} disabled
              </UiButton>
            ))}
            <UiButton loading>loading</UiButton>
          </div>
        </Column>
        <Column title="@/features/brand Button">
          {BRAND_SIZES.map((size) => (
            <div key={size} className="flex flex-wrap items-center gap-g3">
              {BRAND_VARIANTS.map((variant) => (
                <BrandButton key={variant} variant={variant} size={size}>
                  {variant} {size}
                </BrandButton>
              ))}
            </div>
          ))}
          <div className="flex flex-wrap items-center gap-g3">
            {BRAND_VARIANTS.map((variant) => (
              <BrandButton key={variant} variant={variant} disabled>
                {variant} disabled
              </BrandButton>
            ))}
          </div>
        </Column>
      </div>
    </GallerySection>
  )
}

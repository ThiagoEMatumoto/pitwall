import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { GpuStatus } from '../../shared/types/ipc'

const status = vi.fn<() => Promise<GpuStatus>>()
vi.mock('@/lib/ipc', () => ({ gpuApi: { status: () => status() } }))

const { applyGpuClass } = await import('./gpu-class')

function gpuStatus(hwAccelDisabled: boolean): GpuStatus {
  return {
    hwAccelDisabled,
    envDisabled: false,
    ozoneWayland: false,
    prefDisabled: hwAccelDisabled,
    prefOzone: false,
    autoDisabled: null,
  }
}

describe('applyGpuClass', () => {
  beforeEach(() => {
    document.documentElement.classList.remove('gpu-off')
    status.mockReset()
  })

  it('marks <html> when hardware acceleration is off in this process', async () => {
    status.mockResolvedValue(gpuStatus(true))
    await applyGpuClass()
    expect(document.documentElement.classList.contains('gpu-off')).toBe(true)
  })

  it('leaves <html> unmarked when the GPU is on', async () => {
    document.documentElement.classList.add('gpu-off')
    status.mockResolvedValue(gpuStatus(false))
    await applyGpuClass()
    expect(document.documentElement.classList.contains('gpu-off')).toBe(false)
  })

  it('keeps the blur path when gpu:status fails', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    status.mockRejectedValue(new Error('ipc down'))
    await applyGpuClass()
    expect(document.documentElement.classList.contains('gpu-off')).toBe(false)
  })
})

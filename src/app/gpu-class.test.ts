import { beforeEach, describe, expect, it } from 'vitest'
import { applyGpuClass } from './gpu-class'

describe('applyGpuClass', () => {
  beforeEach(() => {
    document.documentElement.classList.remove('gpu-off')
  })

  it('marks <html> when hardware acceleration is off in this process', () => {
    applyGpuClass(true)
    expect(document.documentElement.classList.contains('gpu-off')).toBe(true)
  })

  it('leaves <html> unmarked when the GPU is on', () => {
    document.documentElement.classList.add('gpu-off')
    applyGpuClass(false)
    expect(document.documentElement.classList.contains('gpu-off')).toBe(false)
  })

  it('keeps the blur path when the boot prefs are missing', () => {
    applyGpuClass(undefined)
    expect(document.documentElement.classList.contains('gpu-off')).toBe(false)
  })
})

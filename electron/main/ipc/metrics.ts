import { ipcMain } from 'electron'
import { getMetrics, refreshMetrics } from '../services/metrics-service'
import type { MetricsSnapshot, MetricsWindow } from '../../../shared/types/ipc'

// metrics:get(window) agrega sem rescan; metrics:refresh só força o rescan.
// O progresso do scan é broadcast em 'metrics:progress' pelo metrics-service.
export function registerMetricsIpc(): void {
  ipcMain.handle('metrics:get', (_e, window: MetricsWindow): Promise<MetricsSnapshot> => {
    return getMetrics(window)
  })

  ipcMain.handle('metrics:refresh', (): Promise<void> => {
    return refreshMetrics()
  })
}

import type { DeviceProfile } from '#shared/types'
import { requireAdmin } from '../../utils/auth'

export default defineEventHandler(async (event) => {
  requireAdmin(event)
  const body = await readBody<Partial<DeviceProfile>>(event)
  const device: DeviceProfile = {
    id: newId('dev'),
    name: body.name || '未命名设备',
    descriptor: body.descriptor || {
      viewport: { width: 393, height: 852 },
      deviceScaleFactor: 3,
      isMobile: true,
      hasTouch: true,
      userAgent: '',
    },
    network: body.network || { offline: false, downloadThroughput: 1.6e6, uploadThroughput: 7.5e5, latency: 150 },
    cpuThrottle: body.cpuThrottle ?? 1,
  }
  const devices = getDevices()
  devices.push(device)
  saveDevices(devices)
  return device
})

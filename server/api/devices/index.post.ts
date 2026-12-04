/** 新增设备预设：归属于当前账号，成员也可添加自己的设备 */
import type { DeviceProfile } from '#shared/types'
import { requireUser } from '../../utils/auth'
import { getDevicesAll, saveDevices, newId } from '../../utils/store'

export default defineEventHandler(async (event) => {
  const user = requireUser(event)
  const body = await readBody<Partial<DeviceProfile>>(event)
  const device: DeviceProfile = {
    id: newId('dev'),
    ownerId: user.id,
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
    category: body.category,
  }
  const devices = getDevicesAll()
  devices.push(device)
  saveDevices(devices)
  return device
})

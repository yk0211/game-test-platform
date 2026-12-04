import { DEVICE_PRESETS } from '#shared/device-presets'
import { getDevicesAll, saveDevices, getUsers, newId } from './store'
import type { DeviceProfile } from '#shared/types'

/**
 * 给指定账号补齐一套设备预设（幂等：按 ownerId + 名称判重）。
 * 每个账号拥有独立的设备副本，新账号首次访问 /api/devices 或创建时自动获得。
 */
export function ensureDevicesForUser(ownerId: string): number {
  const all = getDevicesAll()
  let changed = 0
  for (const preset of DEVICE_PRESETS) {
    if (all.some(d => d.ownerId === ownerId && d.name === preset.name)) continue
    const copy = JSON.parse(JSON.stringify(preset)) as DeviceProfile
    all.push({ ...copy, id: newId('dev'), ownerId })
    changed++
  }
  if (changed) saveDevices(all)
  return changed
}

/**
 * 启动时给所有已有账号补齐设备预设。
 * 新账号由 users POST 与 devices GET 按需补齐，无需重启。
 */
export function seedDevicePresets(): number {
  let total = 0
  for (const user of getUsers()) total += ensureDevicesForUser(user.id)
  return total
}

import { DEVICE_PRESETS } from '#shared/device-presets'
import { getDevices, saveDevices } from './store'

/**
 * 幂等 seed：按「名称」去重，把主流设备预设补进 devices.json。
 * - 已存在同名设备（如旧的 iPhone 15）：保留用户数据，仅补齐缺失的 category / 尺寸信息。
 * - 不存在的预设：直接追加。
 * 这样既不会因为重复 seed 产生一堆副本，也不会覆盖用户手工调整过的设备。
 */
export function seedDevicePresets(): number {
  const devices = getDevices()
  let changed = 0

  for (const preset of DEVICE_PRESETS) {
    const existing = devices.find(d => d.name === preset.name)
    if (!existing) {
      devices.push({ ...preset })
      changed++
      continue
    }
    // 同名设备：只补分类字段，不动用户已有配置
    if (!existing.category) {
      existing.category = preset.category
      changed++
    }
  }

  if (changed > 0) saveDevices(devices)
  return changed
}

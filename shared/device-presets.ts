/**
 * 主流设备预设库（手机 + 平板）。
 * 启动时由 server/utils/seed-devices.ts 幂等写入 devices.json，
 * 前端从 /api/devices 读取，做「搜索 + 下拉多选」。
 */
import type { DeviceCategory, DeviceProfile, NetworkPreset } from './types'

/** 默认网络：约 4G（1.6Mbps 下行 / 750Kbps 上行 / 150ms） */
const NET_4G: NetworkPreset = {
  offline: false,
  downloadThroughput: 1.6e6,
  uploadThroughput: 7.5e5,
  latency: 150,
}

const UA_IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'
/** iPhone 16/17 系列出厂 iOS 18~26，用较新的 UA 更贴近真机 */
const UA_IPHONE_26 = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1'
const UA_IPAD = 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'
const UA_ANDROID = 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36'

interface PresetInput {
  key: string
  name: string
  category: DeviceCategory
  width: number
  height: number
  dpr: number
  ua: string
}

const INPUTS: PresetInput[] = [
  // ---------- 手机 phone ----------
  // iPhone 17 系列（2025）：视口 = 官方物理像素 ÷ DPR 3
  { key: 'iphone_17_pro_max', name: 'iPhone 17 Pro Max', category: 'phone', width: 440, height: 956, dpr: 3, ua: UA_IPHONE_26 },
  { key: 'iphone_17_pro', name: 'iPhone 17 Pro', category: 'phone', width: 402, height: 874, dpr: 3, ua: UA_IPHONE_26 },
  { key: 'iphone_air', name: 'iPhone Air', category: 'phone', width: 420, height: 912, dpr: 3, ua: UA_IPHONE_26 },
  { key: 'iphone_17', name: 'iPhone 17', category: 'phone', width: 402, height: 874, dpr: 3, ua: UA_IPHONE_26 },
  { key: 'iphone_17e', name: 'iPhone 17e', category: 'phone', width: 390, height: 844, dpr: 3, ua: UA_IPHONE_26 },
  // iPhone 16 系列（2024）
  { key: 'iphone_16_pro_max', name: 'iPhone 16 Pro Max', category: 'phone', width: 440, height: 956, dpr: 3, ua: UA_IPHONE_26 },
  { key: 'iphone_16_pro', name: 'iPhone 16 Pro', category: 'phone', width: 402, height: 874, dpr: 3, ua: UA_IPHONE_26 },
  { key: 'iphone_16_plus', name: 'iPhone 16 Plus', category: 'phone', width: 430, height: 932, dpr: 3, ua: UA_IPHONE_26 },
  { key: 'iphone_16', name: 'iPhone 16', category: 'phone', width: 393, height: 852, dpr: 3, ua: UA_IPHONE_26 },
  { key: 'iphone_16e', name: 'iPhone 16e', category: 'phone', width: 390, height: 844, dpr: 3, ua: UA_IPHONE_26 },
  // iPhone 15 系列（2023）
  { key: 'iphone_15_pro_max', name: 'iPhone 15 Pro Max', category: 'phone', width: 430, height: 932, dpr: 3, ua: UA_IPHONE },
  { key: 'iphone_15_pro', name: 'iPhone 15 Pro', category: 'phone', width: 393, height: 852, dpr: 3, ua: UA_IPHONE },
  { key: 'iphone_15_plus', name: 'iPhone 15 Plus', category: 'phone', width: 430, height: 932, dpr: 3, ua: UA_IPHONE },
  { key: 'iphone_15', name: 'iPhone 15', category: 'phone', width: 393, height: 852, dpr: 3, ua: UA_IPHONE },
  // iPhone 14 系列（2022）
  { key: 'iphone_14_pro_max', name: 'iPhone 14 Pro Max', category: 'phone', width: 430, height: 932, dpr: 3, ua: UA_IPHONE },
  { key: 'iphone_14_pro', name: 'iPhone 14 Pro', category: 'phone', width: 393, height: 852, dpr: 3, ua: UA_IPHONE },
  { key: 'iphone_14_plus', name: 'iPhone 14 Plus', category: 'phone', width: 428, height: 926, dpr: 3, ua: UA_IPHONE },
  { key: 'iphone_14', name: 'iPhone 14', category: 'phone', width: 390, height: 844, dpr: 3, ua: UA_IPHONE },
  // iPhone 13 系列（2021）
  { key: 'iphone_13_pro_max', name: 'iPhone 13 Pro Max', category: 'phone', width: 428, height: 926, dpr: 3, ua: UA_IPHONE },
  { key: 'iphone_13_pro', name: 'iPhone 13 Pro', category: 'phone', width: 390, height: 844, dpr: 3, ua: UA_IPHONE },
  { key: 'iphone_13', name: 'iPhone 13', category: 'phone', width: 390, height: 844, dpr: 3, ua: UA_IPHONE },
  { key: 'iphone_13_mini', name: 'iPhone 13 mini', category: 'phone', width: 375, height: 812, dpr: 3, ua: UA_IPHONE },
  { key: 'iphone_se3', name: 'iPhone SE (3rd)', category: 'phone', width: 375, height: 667, dpr: 2, ua: UA_IPHONE },
  { key: 'pixel_8_pro', name: 'Pixel 8 Pro', category: 'phone', width: 412, height: 915, dpr: 3, ua: UA_ANDROID },
  { key: 'pixel_7', name: 'Pixel 7', category: 'phone', width: 412, height: 915, dpr: 2.6, ua: UA_ANDROID },
  { key: 'xiaomi_14', name: '小米 14', category: 'phone', width: 412, height: 915, dpr: 3, ua: UA_ANDROID },
  { key: 'galaxy_s24', name: '三星 Galaxy S24', category: 'phone', width: 360, height: 800, dpr: 3, ua: UA_ANDROID },
  { key: 'mate60', name: '华为 Mate 60', category: 'phone', width: 393, height: 873, dpr: 3, ua: UA_ANDROID },

  // ---------- 平板 pad ----------
  { key: 'ipad_pro_129', name: 'iPad Pro 12.9 (M2)', category: 'pad', width: 1024, height: 1366, dpr: 2, ua: UA_IPAD },
  { key: 'ipad_pro_11', name: 'iPad Pro 11 (M4)', category: 'pad', width: 834, height: 1194, dpr: 2, ua: UA_IPAD },
  { key: 'ipad_air_109', name: 'iPad Air 10.9', category: 'pad', width: 820, height: 1180, dpr: 2, ua: UA_IPAD },
  { key: 'ipad_109', name: 'iPad 10.9', category: 'pad', width: 820, height: 1180, dpr: 2, ua: UA_IPAD },
  { key: 'ipad_mini_6', name: 'iPad mini 6', category: 'pad', width: 744, height: 1133, dpr: 2, ua: UA_IPAD },
  { key: 'tab_s9', name: '三星 Galaxy Tab S9', category: 'pad', width: 834, height: 1112, dpr: 2, ua: UA_ANDROID },
  { key: 'matepad_pro_11', name: '华为 MatePad Pro 11', category: 'pad', width: 834, height: 1194, dpr: 2, ua: UA_ANDROID },
]

/** 主流设备预设（id 固定为 dev_preset_<key>，便于幂等 seed） */
export const DEVICE_PRESETS: DeviceProfile[] = INPUTS.map(p => ({
  id: `dev_preset_${p.key}`,
  name: p.name,
  category: p.category,
  descriptor: {
    viewport: { width: p.width, height: p.height },
    deviceScaleFactor: p.dpr,
    isMobile: true,
    hasTouch: true,
    userAgent: p.ua,
  },
  network: { ...NET_4G },
  cpuThrottle: 1,
}))

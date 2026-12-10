/**
 * 主流设备预设库（手机 + 平板）。
 * 启动时由 server/utils/seed-devices.ts 幂等写入 devices.json，
 * 前端从 /api/devices 读取，做「搜索 + 下拉多选」。
 *
 * 顺序即页面展示顺序：苹果 / 华为 / 三星 / 小米 / OPPO / vivo / 荣耀，
 * 每个公司内按产品从新到旧排列。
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
const UA_IPHONE_26 = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1'
const UA_IPHONE_27 = 'Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Mobile/15E148 Safari/604.1'
const UA_IPAD = 'Mozilla/5.0 (iPad; CPU OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1'
const UA_HARMONY = 'Mozilla/5.0 (Linux; Android 14; HarmonyOS 6.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36'
const UA_HARMONY_PAD = 'Mozilla/5.0 (Linux; Android 14; HarmonyOS 6.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const UA_ANDROID = 'Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36'
const UA_ANDROID_PAD = 'Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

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
  // ================= 苹果 Apple =================
  // 苹果手机：新 → 旧
  { key: 'apple_iphone_18_pro_max', name: 'iPhone 18 Pro Max', category: 'phone', width: 440, height: 956, dpr: 3, ua: UA_IPHONE_27 },
  { key: 'apple_iphone_18_pro', name: 'iPhone 18 Pro', category: 'phone', width: 402, height: 874, dpr: 3, ua: UA_IPHONE_27 },
  { key: 'apple_iphone_duo_inner', name: 'iPhone Duo 内屏', category: 'phone', width: 626, height: 890, dpr: 3, ua: UA_IPHONE_27 },
  { key: 'apple_iphone_duo_outer', name: 'iPhone Duo 外屏', category: 'phone', width: 466, height: 678, dpr: 3, ua: UA_IPHONE_27 },
  { key: 'apple_iphone_17_pro_max', name: 'iPhone 17 Pro Max', category: 'phone', width: 440, height: 956, dpr: 3, ua: UA_IPHONE_26 },
  { key: 'apple_iphone_17_pro', name: 'iPhone 17 Pro', category: 'phone', width: 402, height: 874, dpr: 3, ua: UA_IPHONE_26 },
  { key: 'apple_iphone_air', name: 'iPhone Air', category: 'phone', width: 420, height: 912, dpr: 3, ua: UA_IPHONE_26 },
  { key: 'apple_iphone_17e', name: 'iPhone 17e', category: 'phone', width: 390, height: 844, dpr: 3, ua: UA_IPHONE_26 },
  { key: 'apple_iphone_16_pro_max', name: 'iPhone 16 Pro Max', category: 'phone', width: 440, height: 956, dpr: 3, ua: UA_IPHONE_26 },
  { key: 'apple_iphone_16_pro', name: 'iPhone 16 Pro', category: 'phone', width: 402, height: 874, dpr: 3, ua: UA_IPHONE_26 },
  { key: 'apple_iphone_16_plus', name: 'iPhone 16 Plus', category: 'phone', width: 430, height: 932, dpr: 3, ua: UA_IPHONE_26 },
  { key: 'apple_iphone_16e', name: 'iPhone 16e', category: 'phone', width: 390, height: 844, dpr: 3, ua: UA_IPHONE_26 },
  { key: 'apple_iphone_15_pro_max', name: 'iPhone 15 Pro Max', category: 'phone', width: 430, height: 932, dpr: 3, ua: UA_IPHONE },
  { key: 'apple_iphone_15_pro', name: 'iPhone 15 Pro', category: 'phone', width: 393, height: 852, dpr: 3, ua: UA_IPHONE },
  { key: 'apple_iphone_15_plus', name: 'iPhone 15 Plus', category: 'phone', width: 430, height: 932, dpr: 3, ua: UA_IPHONE },
  { key: 'apple_iphone_14_pro_max', name: 'iPhone 14 Pro Max', category: 'phone', width: 430, height: 932, dpr: 3, ua: UA_IPHONE },
  { key: 'apple_iphone_14_pro', name: 'iPhone 14 Pro', category: 'phone', width: 393, height: 852, dpr: 3, ua: UA_IPHONE },
  { key: 'apple_iphone_14_plus', name: 'iPhone 14 Plus', category: 'phone', width: 428, height: 926, dpr: 3, ua: UA_IPHONE },
  { key: 'apple_iphone_13_pro_max', name: 'iPhone 13 Pro Max', category: 'phone', width: 428, height: 926, dpr: 3, ua: UA_IPHONE },
  { key: 'apple_iphone_13_pro', name: 'iPhone 13 Pro', category: 'phone', width: 390, height: 844, dpr: 3, ua: UA_IPHONE },
  { key: 'apple_iphone_13', name: 'iPhone 13', category: 'phone', width: 390, height: 844, dpr: 3, ua: UA_IPHONE },
  { key: 'apple_iphone_13_mini', name: 'iPhone 13 mini', category: 'phone', width: 375, height: 812, dpr: 3, ua: UA_IPHONE },
  { key: 'apple_iphone_12_pro_max', name: 'iPhone 12 Pro Max', category: 'phone', width: 428, height: 926, dpr: 3, ua: UA_IPHONE },
  { key: 'apple_iphone_12_pro', name: 'iPhone 12 Pro', category: 'phone', width: 390, height: 844, dpr: 3, ua: UA_IPHONE },
  { key: 'apple_iphone_11_pro_max', name: 'iPhone 11 Pro Max', category: 'phone', width: 414, height: 896, dpr: 3, ua: UA_IPHONE },
  { key: 'apple_iphone_11_pro', name: 'iPhone 11 Pro', category: 'phone', width: 375, height: 812, dpr: 3, ua: UA_IPHONE },
  { key: 'apple_iphone_xs_max', name: 'iPhone XS Max', category: 'phone', width: 414, height: 896, dpr: 3, ua: UA_IPHONE },
  { key: 'apple_iphone_xs', name: 'iPhone XS', category: 'phone', width: 375, height: 812, dpr: 3, ua: UA_IPHONE },
  { key: 'apple_iphone_xr', name: 'iPhone XR', category: 'phone', width: 414, height: 896, dpr: 2, ua: UA_IPHONE },
  { key: 'apple_iphone_x', name: 'iPhone X', category: 'phone', width: 375, height: 812, dpr: 3, ua: UA_IPHONE },
  { key: 'apple_iphone_8_plus', name: 'iPhone 8 Plus', category: 'phone', width: 414, height: 736, dpr: 3, ua: UA_IPHONE },

  // 苹果平板：新 → 旧
  { key: 'apple_ipad_pro_13_m5', name: 'iPad Pro 13 (M5)', category: 'pad', width: 1032, height: 1376, dpr: 2, ua: UA_IPAD },
  { key: 'apple_ipad_pro_11_m5', name: 'iPad Pro 11 (M5)', category: 'pad', width: 834, height: 1210, dpr: 2, ua: UA_IPAD },
  { key: 'apple_ipad_air_13_m4', name: 'iPad Air 13 (M4)', category: 'pad', width: 1024, height: 1366, dpr: 2, ua: UA_IPAD },
  { key: 'apple_ipad_air_13_m3', name: 'iPad Air 13 (M3)', category: 'pad', width: 1024, height: 1366, dpr: 2, ua: UA_IPAD },
  { key: 'apple_ipad_air_11_m4', name: 'iPad Air 11 (M4)', category: 'pad', width: 820, height: 1180, dpr: 2, ua: UA_IPAD },
  { key: 'apple_ipad_air_11_m3', name: 'iPad Air 11 (M3)', category: 'pad', width: 820, height: 1180, dpr: 2, ua: UA_IPAD },
  { key: 'apple_ipad_pro_13_m4', name: 'iPad Pro 13 (M4)', category: 'pad', width: 1032, height: 1376, dpr: 2, ua: UA_IPAD },
  { key: 'apple_ipad_pro_11_m4', name: 'iPad Pro 11 (M4)', category: 'pad', width: 834, height: 1210, dpr: 2, ua: UA_IPAD },
  { key: 'apple_ipad_air_13_m2', name: 'iPad Air 13 (M2)', category: 'pad', width: 1024, height: 1366, dpr: 2, ua: UA_IPAD },
  { key: 'apple_ipad_air_11_m2', name: 'iPad Air 11 (M2)', category: 'pad', width: 820, height: 1180, dpr: 2, ua: UA_IPAD },
  { key: 'apple_ipad_mini_7', name: 'iPad mini 7', category: 'pad', width: 744, height: 1133, dpr: 2, ua: UA_IPAD },
  { key: 'apple_ipad_10', name: 'iPad 10', category: 'pad', width: 820, height: 1180, dpr: 2, ua: UA_IPAD },
  { key: 'apple_ipad_air_109_m1', name: 'iPad Air 10.9 (M1)', category: 'pad', width: 820, height: 1180, dpr: 2, ua: UA_IPAD },
  { key: 'apple_ipad_pro_129_m2', name: 'iPad Pro 12.9 (M2)', category: 'pad', width: 1024, height: 1366, dpr: 2, ua: UA_IPAD },
  { key: 'apple_ipad_pro_11_m2', name: 'iPad Pro 11 (M2)', category: 'pad', width: 834, height: 1194, dpr: 2, ua: UA_IPAD },
  { key: 'apple_ipad_pro_129_m1', name: 'iPad Pro 12.9 (M1)', category: 'pad', width: 1024, height: 1366, dpr: 2, ua: UA_IPAD },
  { key: 'apple_ipad_pro_11_m1', name: 'iPad Pro 11 (M1)', category: 'pad', width: 834, height: 1194, dpr: 2, ua: UA_IPAD },
  { key: 'apple_ipad_pro_129_a12z', name: 'iPad Pro 12.9 (A12Z)', category: 'pad', width: 1024, height: 1366, dpr: 2, ua: UA_IPAD },
  { key: 'apple_ipad_pro_11_a12z', name: 'iPad Pro 11 (A12Z)', category: 'pad', width: 834, height: 1194, dpr: 2, ua: UA_IPAD },
  { key: 'apple_ipad_air_109_a14', name: 'iPad Air 10.9 (A14)', category: 'pad', width: 820, height: 1180, dpr: 2, ua: UA_IPAD },
  { key: 'apple_ipad_pro_129_a12x', name: 'iPad Pro 12.9 (A12X)', category: 'pad', width: 1024, height: 1366, dpr: 2, ua: UA_IPAD },
  { key: 'apple_ipad_pro_11_a12x', name: 'iPad Pro 11 (A12X)', category: 'pad', width: 834, height: 1194, dpr: 2, ua: UA_IPAD },
  { key: 'apple_ipad_pro_129_a10x', name: 'iPad Pro 12.9 (A10X)', category: 'pad', width: 1024, height: 1366, dpr: 2, ua: UA_IPAD },
  { key: 'apple_ipad_pro_105_a10x', name: 'iPad Pro 10.5 (A10X)', category: 'pad', width: 834, height: 1112, dpr: 2, ua: UA_IPAD },
  { key: 'apple_ipad_mini_5', name: 'iPad mini 5', category: 'pad', width: 744, height: 1133, dpr: 2, ua: UA_IPAD },

  // ================= 华为 HUAWEI =================
  // 华为手机：新 → 旧
  { key: 'huawei_mate_80_pro_max', name: '华为 Mate 80 Pro Max', category: 'phone', width: 440, height: 949, dpr: 3, ua: UA_HARMONY },
  { key: 'huawei_pura_80_ultra', name: '华为 Pura 80 Ultra', category: 'phone', width: 425, height: 949, dpr: 3, ua: UA_HARMONY },
  { key: 'huawei_mate_70_pro_plus', name: '华为 Mate 70 Pro+', category: 'phone', width: 439, height: 944, dpr: 3, ua: UA_HARMONY },
  { key: 'huawei_pura_70_ultra', name: '华为 Pura 70 Ultra', category: 'phone', width: 420, height: 948, dpr: 3, ua: UA_HARMONY },
  { key: 'huawei_mate_x6_inner', name: '华为 Mate X6 内屏', category: 'phone', width: 760, height: 900, dpr: 3, ua: UA_HARMONY },
  { key: 'huawei_mate_x6_outer', name: '华为 Mate X6 外屏', category: 'phone', width: 416, height: 900, dpr: 3, ua: UA_HARMONY },
  { key: 'huawei_mate_60_pro_plus', name: '华为 Mate 60 Pro+', category: 'phone', width: 420, height: 907, dpr: 3, ua: UA_HARMONY },
  { key: 'huawei_p60_pro', name: '华为 P60 Pro', category: 'phone', width: 407, height: 900, dpr: 3, ua: UA_HARMONY },
  { key: 'huawei_mate_x5_inner', name: '华为 Mate X5 内屏', category: 'phone', width: 728, height: 884, dpr: 3, ua: UA_HARMONY },
  { key: 'huawei_mate_x5_outer', name: '华为 Mate X5 外屏', category: 'phone', width: 394, height: 884, dpr: 3, ua: UA_HARMONY },
  { key: 'huawei_mate_50_pro', name: '华为 Mate 50 Pro', category: 'phone', width: 404, height: 872, dpr: 3, ua: UA_HARMONY },
  { key: 'huawei_p50_pro', name: '华为 P50 Pro', category: 'phone', width: 411, height: 892, dpr: 3, ua: UA_HARMONY },
  { key: 'huawei_mate_x2_inner', name: '华为 Mate X2 内屏', category: 'phone', width: 827, height: 733, dpr: 3, ua: UA_HARMONY },
  { key: 'huawei_mate_x2_outer', name: '华为 Mate X2 外屏', category: 'phone', width: 448, height: 900, dpr: 3, ua: UA_HARMONY },
  { key: 'huawei_mate_40_pro_plus', name: '华为 Mate 40 Pro+', category: 'phone', width: 440, height: 954, dpr: 3, ua: UA_HARMONY },
  { key: 'huawei_p40_pro_plus', name: '华为 P40 Pro+', category: 'phone', width: 424, height: 920, dpr: 3, ua: UA_HARMONY },
  { key: 'huawei_mate_30_pro', name: '华为 Mate 30 Pro', category: 'phone', width: 416, height: 896, dpr: 3, ua: UA_HARMONY },
  { key: 'huawei_p30_pro', name: '华为 P30 Pro', category: 'phone', width: 410, height: 888, dpr: 3, ua: UA_HARMONY },
  { key: 'huawei_mate_x_inner', name: '华为 Mate X 内屏', category: 'phone', width: 780, height: 880, dpr: 3, ua: UA_HARMONY },
  { key: 'huawei_mate_x_outer', name: '华为 Mate X 外屏', category: 'phone', width: 390, height: 880, dpr: 3, ua: UA_HARMONY },
  { key: 'huawei_mate_20_pro', name: '华为 Mate 20 Pro', category: 'phone', width: 428, height: 928, dpr: 3, ua: UA_HARMONY },
  { key: 'huawei_p20_pro', name: '华为 P20 Pro', category: 'phone', width: 400, height: 868, dpr: 3, ua: UA_HARMONY },
  { key: 'huawei_mate_10_pro', name: '华为 Mate 10 Pro', category: 'phone', width: 402, height: 872, dpr: 3, ua: UA_HARMONY },
  { key: 'huawei_p10_plus', name: '华为 P10 Plus', category: 'phone', width: 400, height: 868, dpr: 3, ua: UA_HARMONY },

  // 华为平板：新 → 旧
  { key: 'huawei_matepad_edge', name: '华为 MatePad Edge 14.2', category: 'pad', width: 900, height: 1440, dpr: 2, ua: UA_HARMONY_PAD },
  { key: 'huawei_matepad_pro_max', name: '华为 MatePad Pro Max 13.2', category: 'pad', width: 920, height: 1440, dpr: 2, ua: UA_HARMONY_PAD },
  { key: 'huawei_matepad_pro_13_2', name: '华为 MatePad Pro 13.2', category: 'pad', width: 920, height: 1440, dpr: 2, ua: UA_HARMONY_PAD },
  { key: 'huawei_matepad_air', name: '华为 MatePad Air', category: 'pad', width: 876, height: 1400, dpr: 2, ua: UA_HARMONY_PAD },
  { key: 'huawei_matepad_pro_11', name: '华为 MatePad Pro 11', category: 'pad', width: 800, height: 1280, dpr: 2, ua: UA_HARMONY_PAD },
  { key: 'huawei_matepad_pro_12_6', name: '华为 MatePad Pro 12.6', category: 'pad', width: 800, height: 1280, dpr: 2, ua: UA_HARMONY_PAD },
  { key: 'huawei_matepad_pro_10_8', name: '华为 MatePad Pro 10.8', category: 'pad', width: 800, height: 1280, dpr: 2, ua: UA_HARMONY_PAD },
  { key: 'huawei_mediapad_m6_pro', name: '华为 MediaPad M6 Pro', category: 'pad', width: 800, height: 1280, dpr: 2, ua: UA_HARMONY_PAD },
  { key: 'huawei_mediapad_m5_pro', name: '华为 MediaPad M5 Pro', category: 'pad', width: 800, height: 1280, dpr: 2, ua: UA_HARMONY_PAD },
  { key: 'huawei_mediapad_m3_pro', name: '华为 MediaPad M3 Pro', category: 'pad', width: 800, height: 1280, dpr: 2, ua: UA_HARMONY_PAD },

  // ================= 三星 Samsung =================
  // 三星手机：新 → 旧
  { key: 'samsung_galaxy_s26_ultra', name: '三星 Galaxy S26 Ultra', category: 'phone', width: 412, height: 915, dpr: 3, ua: UA_ANDROID },
  { key: 'samsung_galaxy_z_fold8_ultra_inner', name: '三星 Galaxy Z Fold8 Ultra 内屏', category: 'phone', width: 784, height: 932, dpr: 3, ua: UA_ANDROID },
  { key: 'samsung_galaxy_z_fold8_ultra_outer', name: '三星 Galaxy Z Fold8 Ultra 外屏', category: 'phone', width: 420, height: 904, dpr: 3, ua: UA_ANDROID },
  { key: 'samsung_galaxy_z_fold8_inner', name: '三星 Galaxy Z Fold8 内屏', category: 'phone', width: 744, height: 920, dpr: 3, ua: UA_ANDROID },
  { key: 'samsung_galaxy_z_fold8_outer', name: '三星 Galaxy Z Fold8 外屏', category: 'phone', width: 420, height: 880, dpr: 3, ua: UA_ANDROID },
  { key: 'samsung_galaxy_s25_ultra', name: '三星 Galaxy S25 Ultra', category: 'phone', width: 412, height: 915, dpr: 3, ua: UA_ANDROID },
  { key: 'samsung_galaxy_z_fold7_inner', name: '三星 Galaxy Z Fold7 内屏', category: 'phone', width: 712, height: 905, dpr: 3, ua: UA_ANDROID },
  { key: 'samsung_galaxy_z_fold7_outer', name: '三星 Galaxy Z Fold7 外屏', category: 'phone', width: 420, height: 858, dpr: 3, ua: UA_ANDROID },
  { key: 'samsung_galaxy_s24_ultra', name: '三星 Galaxy S24 Ultra', category: 'phone', width: 412, height: 915, dpr: 3, ua: UA_ANDROID },
  { key: 'samsung_galaxy_z_fold6_inner', name: '三星 Galaxy Z Fold6 内屏', category: 'phone', width: 712, height: 905, dpr: 3, ua: UA_ANDROID },
  { key: 'samsung_galaxy_z_fold6_outer', name: '三星 Galaxy Z Fold6 外屏', category: 'phone', width: 420, height: 858, dpr: 3, ua: UA_ANDROID },
  { key: 'samsung_galaxy_s23_ultra', name: '三星 Galaxy S23 Ultra', category: 'phone', width: 412, height: 915, dpr: 3, ua: UA_ANDROID },
  { key: 'samsung_galaxy_z_fold5_inner', name: '三星 Galaxy Z Fold5 内屏', category: 'phone', width: 712, height: 905, dpr: 3, ua: UA_ANDROID },
  { key: 'samsung_galaxy_z_fold5_outer', name: '三星 Galaxy Z Fold5 外屏', category: 'phone', width: 420, height: 858, dpr: 3, ua: UA_ANDROID },
  { key: 'samsung_galaxy_s22_ultra', name: '三星 Galaxy S22 Ultra', category: 'phone', width: 412, height: 915, dpr: 3, ua: UA_ANDROID },
  { key: 'samsung_galaxy_z_fold4_inner', name: '三星 Galaxy Z Fold4 内屏', category: 'phone', width: 719, height: 905, dpr: 3, ua: UA_ANDROID },
  { key: 'samsung_galaxy_z_fold4_outer', name: '三星 Galaxy Z Fold4 外屏', category: 'phone', width: 420, height: 858, dpr: 3, ua: UA_ANDROID },
  { key: 'samsung_galaxy_s21_ultra', name: '三星 Galaxy S21 Ultra', category: 'phone', width: 412, height: 915, dpr: 3, ua: UA_ANDROID },
  { key: 'samsung_galaxy_z_fold3_inner', name: '三星 Galaxy Z Fold3 内屏', category: 'phone', width: 716, height: 906, dpr: 3, ua: UA_ANDROID },
  { key: 'samsung_galaxy_z_fold3_outer', name: '三星 Galaxy Z Fold3 外屏', category: 'phone', width: 420, height: 858, dpr: 3, ua: UA_ANDROID },
  { key: 'samsung_galaxy_note20_ultra', name: '三星 Galaxy Note20 Ultra', category: 'phone', width: 412, height: 915, dpr: 3, ua: UA_ANDROID },
  { key: 'samsung_galaxy_s20_ultra', name: '三星 Galaxy S20 Ultra', category: 'phone', width: 412, height: 915, dpr: 3, ua: UA_ANDROID },
  { key: 'samsung_galaxy_note10_plus', name: '三星 Galaxy Note10+', category: 'phone', width: 414, height: 902, dpr: 3, ua: UA_ANDROID },
  { key: 'samsung_galaxy_s10_plus', name: '三星 Galaxy S10+', category: 'phone', width: 414, height: 902, dpr: 3, ua: UA_ANDROID },
  { key: 'samsung_galaxy_note9', name: '三星 Galaxy Note9', category: 'phone', width: 414, height: 902, dpr: 3, ua: UA_ANDROID },
  { key: 'samsung_galaxy_s9_plus', name: '三星 Galaxy S9+', category: 'phone', width: 414, height: 902, dpr: 3, ua: UA_ANDROID },
  { key: 'samsung_galaxy_note8', name: '三星 Galaxy Note8', category: 'phone', width: 415, height: 833, dpr: 3, ua: UA_ANDROID },
  { key: 'samsung_galaxy_s8_plus', name: '三星 Galaxy S8+', category: 'phone', width: 415, height: 833, dpr: 3, ua: UA_ANDROID },

  // 三星平板：新 → 旧
  { key: 'samsung_galaxy_tab_s12_ultra', name: '三星 Galaxy Tab S12 Ultra', category: 'pad', width: 912, height: 1480, dpr: 2, ua: UA_ANDROID_PAD },
  { key: 'samsung_galaxy_tab_s11_ultra', name: '三星 Galaxy Tab S11 Ultra', category: 'pad', width: 912, height: 1480, dpr: 2, ua: UA_ANDROID_PAD },
  { key: 'samsung_galaxy_tab_s11', name: '三星 Galaxy Tab S11', category: 'pad', width: 840, height: 1210, dpr: 2, ua: UA_ANDROID_PAD },
  { key: 'samsung_galaxy_tab_s10_ultra', name: '三星 Galaxy Tab S10 Ultra', category: 'pad', width: 912, height: 1480, dpr: 2, ua: UA_ANDROID_PAD },
  { key: 'samsung_galaxy_tab_s10_plus', name: '三星 Galaxy Tab S10+', category: 'pad', width: 880, height: 1408, dpr: 2, ua: UA_ANDROID_PAD },
  { key: 'samsung_galaxy_tab_s9_ultra', name: '三星 Galaxy Tab S9 Ultra', category: 'pad', width: 912, height: 1480, dpr: 2, ua: UA_ANDROID_PAD },
  { key: 'samsung_galaxy_tab_s9_plus', name: '三星 Galaxy Tab S9+', category: 'pad', width: 880, height: 1408, dpr: 2, ua: UA_ANDROID_PAD },
  { key: 'samsung_galaxy_tab_s8_ultra', name: '三星 Galaxy Tab S8 Ultra', category: 'pad', width: 912, height: 1480, dpr: 2, ua: UA_ANDROID_PAD },
  { key: 'samsung_galaxy_tab_s8_plus', name: '三星 Galaxy Tab S8+', category: 'pad', width: 880, height: 1408, dpr: 2, ua: UA_ANDROID_PAD },
  { key: 'samsung_galaxy_tab_s7_plus', name: '三星 Galaxy Tab S7+', category: 'pad', width: 825, height: 1185, dpr: 2, ua: UA_ANDROID_PAD },
  { key: 'samsung_galaxy_tab_s7_fe', name: '三星 Galaxy Tab S7 FE', category: 'pad', width: 753, height: 1160, dpr: 2, ua: UA_ANDROID_PAD },
  { key: 'samsung_galaxy_tab_s7', name: '三星 Galaxy Tab S7', category: 'pad', width: 800, height: 1280, dpr: 2, ua: UA_ANDROID_PAD },
  { key: 'samsung_galaxy_tab_s6', name: '三星 Galaxy Tab S6', category: 'pad', width: 834, height: 1112, dpr: 2, ua: UA_ANDROID_PAD },
  { key: 'samsung_galaxy_tab_s4', name: '三星 Galaxy Tab S4', category: 'pad', width: 800, height: 1280, dpr: 2, ua: UA_ANDROID_PAD },
  { key: 'samsung_galaxy_tab_s3', name: '三星 Galaxy Tab S3', category: 'pad', width: 800, height: 1280, dpr: 2, ua: UA_ANDROID_PAD },

  // ================= 小米 Xiaomi =================
  // 小米手机：新 → 旧
  { key: 'xiaomi_17_ultra', name: '小米 17 Ultra', category: 'phone', width: 400, height: 869, dpr: 3, ua: UA_ANDROID },
  { key: 'xiaomi_15_ultra', name: '小米 15 Ultra', category: 'phone', width: 411, height: 915, dpr: 3, ua: UA_ANDROID },
  { key: 'xiaomi_14_ultra', name: '小米 14 Ultra', category: 'phone', width: 411, height: 915, dpr: 3, ua: UA_ANDROID },
  { key: 'xiaomi_mix_fold_4_inner', name: '小米 MIX Fold 4 内屏', category: 'phone', width: 794, height: 1160, dpr: 3, ua: UA_ANDROID },
  { key: 'xiaomi_mix_fold_4_outer', name: '小米 MIX Fold 4 外屏', category: 'phone', width: 420, height: 916, dpr: 3, ua: UA_ANDROID },
  { key: 'xiaomi_13_ultra', name: '小米 13 Ultra', category: 'phone', width: 411, height: 915, dpr: 3, ua: UA_ANDROID },
  { key: 'xiaomi_mix_fold_3_inner', name: '小米 MIX Fold 3 内屏', category: 'phone', width: 794, height: 1160, dpr: 3, ua: UA_ANDROID },
  { key: 'xiaomi_mix_fold_3_outer', name: '小米 MIX Fold 3 外屏', category: 'phone', width: 420, height: 916, dpr: 3, ua: UA_ANDROID },
  { key: 'xiaomi_12s_ultra', name: '小米 12S Ultra', category: 'phone', width: 411, height: 915, dpr: 3, ua: UA_ANDROID },
  { key: 'xiaomi_mix_fold_2_inner', name: '小米 MIX Fold 2 内屏', category: 'phone', width: 794, height: 1160, dpr: 3, ua: UA_ANDROID },
  { key: 'xiaomi_mix_fold_2_outer', name: '小米 MIX Fold 2 外屏', category: 'phone', width: 420, height: 916, dpr: 3, ua: UA_ANDROID },
  { key: 'xiaomi_11_ultra', name: '小米 11 Ultra', category: 'phone', width: 411, height: 915, dpr: 3, ua: UA_ANDROID },
  { key: 'xiaomi_mix_fold_inner', name: '小米 MIX Fold 内屏', category: 'phone', width: 794, height: 1160, dpr: 3, ua: UA_ANDROID },
  { key: 'xiaomi_mix_fold_outer', name: '小米 MIX Fold 外屏', category: 'phone', width: 420, height: 916, dpr: 3, ua: UA_ANDROID },
  { key: 'xiaomi_10_ultra', name: '小米 10 Ultra', category: 'phone', width: 411, height: 915, dpr: 3, ua: UA_ANDROID },
  { key: 'xiaomi_10_pro', name: '小米 10 Pro', category: 'phone', width: 360, height: 780, dpr: 3, ua: UA_ANDROID },
  { key: 'xiaomi_9_pro', name: '小米 9 Pro', category: 'phone', width: 393, height: 851, dpr: 3, ua: UA_ANDROID },
  { key: 'xiaomi_8', name: '小米 8', category: 'phone', width: 393, height: 851, dpr: 3, ua: UA_ANDROID },
  { key: 'xiaomi_mix_2s', name: '小米 MIX 2S', category: 'phone', width: 360, height: 720, dpr: 3, ua: UA_ANDROID },
  { key: 'xiaomi_mix_2', name: '小米 MIX 2', category: 'phone', width: 360, height: 640, dpr: 3, ua: UA_ANDROID },
  { key: 'xiaomi_6', name: '小米 6', category: 'phone', width: 393, height: 851, dpr: 3, ua: UA_ANDROID },

  // 小米平板：新 → 旧
  { key: 'xiaomi_pad_9_pro_max', name: '小米 Pad 9 Pro Max', category: 'pad', width: 1068, height: 1600, dpr: 2, ua: UA_ANDROID_PAD },
  { key: 'xiaomi_pad_8_pro', name: '小米 Pad 8 Pro', category: 'pad', width: 1068, height: 1600, dpr: 2, ua: UA_ANDROID_PAD },
  { key: 'xiaomi_pad_7_ultra', name: '小米 Pad 7 Ultra', category: 'pad', width: 1068, height: 1600, dpr: 2, ua: UA_ANDROID_PAD },
  { key: 'xiaomi_pad_7_pro', name: '小米 Pad 7 Pro', category: 'pad', width: 1068, height: 1600, dpr: 2, ua: UA_ANDROID_PAD },
  { key: 'xiaomi_pad_6s_pro', name: '小米 Pad 6S Pro', category: 'pad', width: 1016, height: 1524, dpr: 2, ua: UA_ANDROID_PAD },
  { key: 'xiaomi_pad_6_pro', name: '小米 Pad 6 Pro', category: 'pad', width: 996, height: 1452, dpr: 2, ua: UA_ANDROID_PAD },
  { key: 'xiaomi_pad_5_pro_124', name: '小米 Pad 5 Pro 12.4', category: 'pad', width: 876, height: 1400, dpr: 2, ua: UA_ANDROID_PAD },
  { key: 'xiaomi_pad_5_pro', name: '小米 Pad 5 Pro', category: 'pad', width: 876, height: 1400, dpr: 2, ua: UA_ANDROID_PAD },
  { key: 'xiaomi_pad_4_plus', name: '小米 Pad 4 Plus', category: 'pad', width: 600, height: 960, dpr: 2, ua: UA_ANDROID_PAD },
  { key: 'xiaomi_pad_4', name: '小米 Pad 4', category: 'pad', width: 600, height: 960, dpr: 2, ua: UA_ANDROID_PAD },
  { key: 'xiaomi_mi_pad_3', name: '小米 Mi Pad 3', category: 'pad', width: 600, height: 960, dpr: 2, ua: UA_ANDROID_PAD },

  // ================= OPPO =================
  // OPPO 手机：新 → 旧
  { key: 'oppo_find_x9_ultra', name: 'OPPO Find X9 Ultra', category: 'phone', width: 480, height: 1056, dpr: 3, ua: UA_ANDROID },
  { key: 'oppo_find_x8_ultra', name: 'OPPO Find X8 Ultra', category: 'phone', width: 480, height: 1056, dpr: 3, ua: UA_ANDROID },
  { key: 'oppo_find_n5_inner', name: 'OPPO Find N5 内屏', category: 'phone', width: 749, height: 827, dpr: 3, ua: UA_ANDROID },
  { key: 'oppo_find_n5_outer', name: 'OPPO Find N5 外屏', category: 'phone', width: 380, height: 872, dpr: 3, ua: UA_ANDROID },
  { key: 'oppo_find_x7_ultra', name: 'OPPO Find X7 Ultra', category: 'phone', width: 480, height: 1056, dpr: 3, ua: UA_ANDROID },
  { key: 'oppo_find_x7', name: 'OPPO Find X7', category: 'phone', width: 421, height: 927, dpr: 3, ua: UA_ANDROID },
  { key: 'oppo_find_x6_pro', name: 'OPPO Find X6 Pro', category: 'phone', width: 413, height: 924, dpr: 3, ua: UA_ANDROID },
  { key: 'oppo_find_n3_inner', name: 'OPPO Find N3 内屏', category: 'phone', width: 733, height: 827, dpr: 3, ua: UA_ANDROID },
  { key: 'oppo_find_n3_outer', name: 'OPPO Find N3 外屏', category: 'phone', width: 360, height: 840, dpr: 3, ua: UA_ANDROID },
  { key: 'oppo_find_x5_pro', name: 'OPPO Find X5 Pro', category: 'phone', width: 480, height: 1072, dpr: 3, ua: UA_ANDROID },
  { key: 'oppo_find_n_inner', name: 'OPPO Find N 内屏', category: 'phone', width: 379, height: 640, dpr: 3, ua: UA_ANDROID },
  { key: 'oppo_find_n_outer', name: 'OPPO Find N 外屏', category: 'phone', width: 360, height: 657, dpr: 3, ua: UA_ANDROID },
  { key: 'oppo_find_x3_pro', name: 'OPPO Find X3 Pro', category: 'phone', width: 480, height: 1072, dpr: 3, ua: UA_ANDROID },
  { key: 'oppo_find_x3', name: 'OPPO Find X3', category: 'phone', width: 360, height: 804, dpr: 3, ua: UA_ANDROID },
  { key: 'oppo_find_x2_pro', name: 'OPPO Find X2 Pro', category: 'phone', width: 480, height: 1056, dpr: 3, ua: UA_ANDROID },
  { key: 'oppo_find_x2', name: 'OPPO Find X2', category: 'phone', width: 360, height: 800, dpr: 3, ua: UA_ANDROID },
  { key: 'oppo_reno_10x_zoom', name: 'OPPO Reno 10x Zoom', category: 'phone', width: 360, height: 780, dpr: 3, ua: UA_ANDROID },
  { key: 'oppo_find_x', name: 'OPPO Find X', category: 'phone', width: 360, height: 780, dpr: 3, ua: UA_ANDROID },
  { key: 'oppo_r11_plus', name: 'OPPO R11 Plus', category: 'phone', width: 360, height: 640, dpr: 3, ua: UA_ANDROID },

  // OPPO 平板：新 → 旧
  { key: 'oppo_pad_5_pro', name: 'OPPO Pad 5 Pro', category: 'pad', width: 1200, height: 1696, dpr: 2, ua: UA_ANDROID_PAD },
  { key: 'oppo_pad_6', name: 'OPPO Pad 6', category: 'pad', width: 1200, height: 1700, dpr: 2, ua: UA_ANDROID_PAD },
  { key: 'oppo_pad_4_pro', name: 'OPPO Pad 4 Pro', category: 'pad', width: 1000, height: 1472, dpr: 2, ua: UA_ANDROID_PAD },
  { key: 'oppo_pad_3_pro', name: 'OPPO Pad 3 Pro', category: 'pad', width: 1000, height: 1483, dpr: 2, ua: UA_ANDROID_PAD },
  { key: 'oppo_pad_2_pro', name: 'OPPO Pad 2 Pro', category: 'pad', width: 876, height: 1400, dpr: 2, ua: UA_ANDROID_PAD },
  { key: 'oppo_pad_pro', name: 'OPPO Pad Pro', category: 'pad', width: 876, height: 1400, dpr: 2, ua: UA_ANDROID_PAD },
  { key: 'oppo_pad_air', name: 'OPPO Pad Air', category: 'pad', width: 600, height: 960, dpr: 2, ua: UA_ANDROID_PAD },
  { key: 'oppo_pad', name: 'OPPO Pad', category: 'pad', width: 600, height: 1000, dpr: 2, ua: UA_ANDROID_PAD },

  // ================= vivo =================
  // vivo 手机：新 → 旧
  { key: 'vivo_x300_ultra', name: 'vivo X300 Ultra', category: 'phone', width: 480, height: 1056, dpr: 3, ua: UA_ANDROID },
  { key: 'vivo_x300_pro', name: 'vivo X300 Pro', category: 'phone', width: 420, height: 933, dpr: 3, ua: UA_ANDROID },
  { key: 'vivo_x200_ultra', name: 'vivo X200 Ultra', category: 'phone', width: 420, height: 933, dpr: 3, ua: UA_ANDROID },
  { key: 'vivo_x200_pro', name: 'vivo X200 Pro', category: 'phone', width: 420, height: 933, dpr: 3, ua: UA_ANDROID },
  { key: 'vivo_x_fold5_inner', name: 'vivo X Fold5 内屏', category: 'phone', width: 827, height: 733, dpr: 3, ua: UA_ANDROID },
  { key: 'vivo_x_fold5_outer', name: 'vivo X Fold5 外屏', category: 'phone', width: 916, height: 391, dpr: 3, ua: UA_ANDROID },
  { key: 'vivo_x100_ultra', name: 'vivo X100 Ultra', category: 'phone', width: 420, height: 933, dpr: 3, ua: UA_ANDROID },
  { key: 'vivo_x100_pro', name: 'vivo X100 Pro', category: 'phone', width: 420, height: 933, dpr: 3, ua: UA_ANDROID },
  { key: 'vivo_x_fold3_pro_inner', name: 'vivo X Fold3 Pro 内屏', category: 'phone', width: 827, height: 733, dpr: 3, ua: UA_ANDROID },
  { key: 'vivo_x_fold3_pro_outer', name: 'vivo X Fold3 Pro 外屏', category: 'phone', width: 916, height: 391, dpr: 3, ua: UA_ANDROID },
  { key: 'vivo_x90_pro_plus', name: 'vivo X90 Pro+', category: 'phone', width: 480, height: 1067, dpr: 3, ua: UA_ANDROID },
  { key: 'vivo_x_fold2_inner', name: 'vivo X Fold2 内屏', category: 'phone', width: 720, height: 639, dpr: 3, ua: UA_ANDROID },
  { key: 'vivo_x_fold2_outer', name: 'vivo X Fold2 外屏', category: 'phone', width: 360, height: 840, dpr: 3, ua: UA_ANDROID },
  { key: 'vivo_x80_pro', name: 'vivo X80 Pro', category: 'phone', width: 480, height: 1067, dpr: 3, ua: UA_ANDROID },
  { key: 'vivo_x_note', name: 'vivo X Note', category: 'phone', width: 360, height: 780, dpr: 3, ua: UA_ANDROID },
  { key: 'vivo_x70_pro_plus', name: 'vivo X70 Pro+', category: 'phone', width: 480, height: 1067, dpr: 3, ua: UA_ANDROID },
  { key: 'vivo_x60_pro_plus', name: 'vivo X60 Pro+', category: 'phone', width: 360, height: 792, dpr: 3, ua: UA_ANDROID },
  { key: 'vivo_nex_3s', name: 'vivo NEX 3S', category: 'phone', width: 376, height: 752, dpr: 3, ua: UA_ANDROID },
  { key: 'vivo_x50_pro_plus', name: 'vivo X50 Pro+', category: 'phone', width: 360, height: 780, dpr: 3, ua: UA_ANDROID },
  { key: 'vivo_nex_3', name: 'vivo NEX 3', category: 'phone', width: 376, height: 752, dpr: 3, ua: UA_ANDROID },
  { key: 'vivo_nex', name: 'vivo NEX', category: 'phone', width: 360, height: 780, dpr: 3, ua: UA_ANDROID },
  { key: 'vivo_xplay6', name: 'vivo Xplay6', category: 'phone', width: 480, height: 853, dpr: 3, ua: UA_ANDROID },

  // vivo 平板：新 → 旧
  { key: 'vivo_pad6_pro', name: 'vivo Pad6 Pro', category: 'pad', width: 1200, height: 1920, dpr: 2, ua: UA_ANDROID_PAD },
  { key: 'vivo_pad5_pro', name: 'vivo Pad5 Pro', category: 'pad', width: 1032, height: 1483, dpr: 2, ua: UA_ANDROID_PAD },
  { key: 'vivo_pad3_pro', name: 'vivo Pad3 Pro', category: 'pad', width: 984, height: 1400, dpr: 2, ua: UA_ANDROID_PAD },
  { key: 'vivo_pad2_pro', name: 'vivo Pad2 Pro', category: 'pad', width: 984, height: 1400, dpr: 2, ua: UA_ANDROID_PAD },
  { key: 'vivo_pad', name: 'vivo Pad', category: 'pad', width: 600, height: 1000, dpr: 2, ua: UA_ANDROID_PAD },
  { key: 'vivo_pad_pro', name: 'vivo Pad Pro', category: 'pad', width: 1400, height: 1000, dpr: 2, ua: UA_ANDROID_PAD },

  // ================= 荣耀 HONOR =================
  // 荣耀手机：新 → 旧
  { key: 'honor_magic8_pro', name: '荣耀 Magic8 Pro', category: 'phone', width: 419, height: 936, dpr: 3, ua: UA_ANDROID },
  { key: 'honor_magic_v5_inner', name: '荣耀 Magic V5 内屏', category: 'phone', width: 784, height: 724, dpr: 3, ua: UA_ANDROID },
  { key: 'honor_magic_v5_outer', name: '荣耀 Magic V5 外屏', category: 'phone', width: 353, height: 792, dpr: 3, ua: UA_ANDROID },
  { key: 'honor_magic7_pro', name: '荣耀 Magic7 Pro', category: 'phone', width: 427, height: 936, dpr: 3, ua: UA_ANDROID },
  { key: 'honor_magic_v3_inner', name: '荣耀 Magic V3 内屏', category: 'phone', width: 784, height: 724, dpr: 3, ua: UA_ANDROID },
  { key: 'honor_magic_v3_outer', name: '荣耀 Magic V3 外屏', category: 'phone', width: 353, height: 792, dpr: 3, ua: UA_ANDROID },
  { key: 'honor_magic6_pro', name: '荣耀 Magic6 Pro', category: 'phone', width: 427, height: 933, dpr: 3, ua: UA_ANDROID },
  { key: 'honor_magic5_pro', name: '荣耀 Magic5 Pro', category: 'phone', width: 427, height: 936, dpr: 3, ua: UA_ANDROID },
  { key: 'honor_magic_v2_inner', name: '荣耀 Magic V2 内屏', category: 'phone', width: 784, height: 724, dpr: 3, ua: UA_ANDROID },
  { key: 'honor_magic_v2_outer', name: '荣耀 Magic V2 外屏', category: 'phone', width: 353, height: 792, dpr: 3, ua: UA_ANDROID },
  { key: 'honor_magic4_pro', name: '荣耀 Magic4 Pro', category: 'phone', width: 412, height: 888, dpr: 3, ua: UA_ANDROID },
  { key: 'honor_magic_v_inner', name: '荣耀 Magic V 内屏', category: 'phone', width: 757, height: 661, dpr: 3, ua: UA_ANDROID },
  { key: 'honor_magic_v_outer', name: '荣耀 Magic V 外屏', category: 'phone', width: 360, height: 780, dpr: 3, ua: UA_ANDROID },
  { key: 'honor_magic3_pro', name: '荣耀 Magic3 Pro', category: 'phone', width: 412, height: 892, dpr: 3, ua: UA_ANDROID },
  { key: 'honor_magic3', name: '荣耀 Magic3', category: 'phone', width: 360, height: 800, dpr: 3, ua: UA_ANDROID },
  { key: 'honor_30_pro_plus', name: '荣耀 30 Pro+', category: 'phone', width: 360, height: 780, dpr: 3, ua: UA_ANDROID },
  { key: 'honor_20_pro', name: '荣耀 20 Pro', category: 'phone', width: 360, height: 780, dpr: 3, ua: UA_ANDROID },
  { key: 'honor_magic2', name: '荣耀 Magic2', category: 'phone', width: 360, height: 780, dpr: 3, ua: UA_ANDROID },
  { key: 'honor_v20', name: '荣耀 V20', category: 'phone', width: 360, height: 770, dpr: 3, ua: UA_ANDROID },
  { key: 'honor_9', name: '荣耀 9', category: 'phone', width: 360, height: 640, dpr: 3, ua: UA_ANDROID },
  { key: 'honor_v10', name: '荣耀 V10', category: 'phone', width: 360, height: 720, dpr: 3, ua: UA_ANDROID },

  // 荣耀平板：新 → 旧
  { key: 'honor_magicpad3_pro', name: '荣耀 MagicPad 3 Pro 12.3', category: 'pad', width: 900, height: 1500, dpr: 2, ua: UA_ANDROID_PAD },
  { key: 'honor_magicpad3', name: '荣耀 MagicPad 3 12.5', category: 'pad', width: 900, height: 1440, dpr: 2, ua: UA_ANDROID_PAD },
  { key: 'honor_magicpad2', name: '荣耀 MagicPad 2 12.3', category: 'pad', width: 840, height: 1260, dpr: 2, ua: UA_ANDROID_PAD },
  { key: 'honor_magicpad', name: '荣耀 MagicPad 12.3', category: 'pad', width: 800, height: 1280, dpr: 2, ua: UA_ANDROID_PAD },
  { key: 'honor_pad_8_pro', name: '荣耀 Pad 8 Pro', category: 'pad', width: 800, height: 1400, dpr: 2, ua: UA_ANDROID_PAD },
  { key: 'honor_pad_8', name: '荣耀 Pad 8', category: 'pad', width: 600, height: 1000, dpr: 2, ua: UA_ANDROID_PAD },
  { key: 'honor_pad_v7_pro', name: '荣耀 Pad V7 Pro', category: 'pad', width: 800, height: 1280, dpr: 2, ua: UA_ANDROID_PAD },
  { key: 'honor_pad_v6_pro', name: '荣耀 Pad V6 Pro', category: 'pad', width: 800, height: 1280, dpr: 2, ua: UA_ANDROID_PAD },
  { key: 'honor_pad_v6', name: '荣耀 Pad V6', category: 'pad', width: 600, height: 960, dpr: 2, ua: UA_ANDROID_PAD },
  { key: 'honor_pad_v5', name: '荣耀 Pad V5', category: 'pad', width: 600, height: 960, dpr: 2, ua: UA_ANDROID_PAD },
  { key: 'honor_pad', name: '荣耀 Pad', category: 'pad', width: 600, height: 960, dpr: 2, ua: UA_ANDROID_PAD },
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

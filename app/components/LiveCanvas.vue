<script setup lang="ts">
import type { DeviceStatus } from '#shared/types'

/** 单设备实时画面 + 点击坐标映射 + 用户手动截图/录屏 */
const props = defineProps<{
  runId: string
  deviceIdx: number
  name: string
  viewport?: { width: number; height: number }
  dpr?: number
  actualViewport?: { width: number; height: number; dpr: number }
  /** 该设备已落盘的截图 key，用于无实时帧时画静态兜底图 */
  screenshots?: string[]
  /** 运行是否进行中：只有进行中才允许点击画面/发送按键进行接管 */
  active?: boolean
  /** 单设备状态：运行整体未结束时，个别设备也可能已收尾 */
  deviceStatus?: DeviceStatus
  /** 服务端持久化的横竖屏状态 */
  landscape?: boolean
}>()

const runId = computed(() => props.runId)
const deviceIdx = computed(() => props.deviceIdx)
/** 横屏状态由服务端持久化；WS 同步后以服务端为准，首次渲染用运行记录里的值 */
const rotated = computed(() => streamLandscapeSynced.value ? streamLandscape.value : !!props.landscape)
/**
 * canvas backing store 对齐服务端真实帧像素：配置视口 × 生效 DPR。
 * 不能用 window.innerWidth：移动端 meta viewport 下它是布局视口（如 980×2130），
 * 会把 1320×2868 的帧放大到 2940×6390，GPU 内存/解码开销放大约 5 倍且更糊。
 * 横屏时宽高互换；旧运行没有配置视口时才退回实测值。
 */
const getBackingSize = (): { width: number; height: number } | null => {
  const vp = props.viewport
    ? { width: props.viewport.width, height: props.viewport.height, dpr: props.dpr || 1 }
    : props.actualViewport
  if (!vp) return null
  const dpr = Math.max(1, Math.min(4, vp.dpr || 1))
  const w = Math.round(vp.width * dpr)
  const h = Math.round(vp.height * dpr)
  return rotated.value ? { width: h, height: w } : { width: w, height: h }
}
const { canvas, status, connected, hasFrame: streamHasFrame, netLatency: streamNetLatency, netLatencySource: streamNetLatencySource, landscape: streamLandscape, landscapeSynced: streamLandscapeSynced, sendTakeover, sendNetwork, sendRotate, sendCapture, sendCopy, finish, drawStill } = useLiveStream(runId, deviceIdx, getBackingSize)

const netLatencyTitle = computed(() => {
  const src = streamNetLatencySource.value === 'resource' ? '真实请求中位数' : '浏览器 RTT 估算'
  return `网络延迟（${src}，每 5 秒采样）`
})

/** 单设备已收尾（ok/failed）后不再允许从设备墙进入该设备日志 */
const deviceEnded = computed(() =>
  props.deviceStatus === 'ok' || props.deviceStatus === 'failed' ||
  status.value === 'ok' || status.value === 'failed'
)
/** 失败窗口即使曾收到白帧，也用明确占位覆盖，避免误以为画面还在加载 */
const deviceFailed = computed(() => props.deviceStatus === 'failed' || status.value === 'failed')
const canOpenLogs = computed(() => props.active && !deviceEnded.value)

/** 点击「日志」：通知父组件切到日志 tab 并定位到本设备 */
const emit = defineEmits<{ openLogs: [deviceIdx: number] }>()
function openLogs() {
  if (!canOpenLogs.value) return
  emit('openLogs', deviceIdx.value)
}

/** 挂载即用最后一张已落盘截图垫底（多为设备墙手动捕获）；实时帧/回放末帧随后覆盖 */
onMounted(() => {
  const shots = props.screenshots || []
  const last = shots[shots.length - 1]
  if (last) drawStill(`/api/artifacts/${last}`)
})
const toast = ref('')
const busy = ref(false)

/** 等比适配：canvas 宽度铺满格子，高度按比例自适应。touch-action:none 阻止浏览器把拖拽解释成页面滚动/缩放 */
const canvasStyle: Record<string, string> = { width: '100%', height: 'auto', touchAction: 'none', userSelect: 'none' }

const networkMode = ref<'normal' | 'weak' | 'offline'>('normal')
const networkBusy = ref(false)

/** 每次都重新下发旋转指令；成功后由服务端广播并持久化状态，本地不再自行修改 */
async function setRotated(value: boolean): Promise<boolean> {
  if (!props.active) { notify('运行已结束，无法旋转'); return false }
  try {
    await sendRotate(value)
    notify(value ? '已旋转为横屏' : '已恢复竖屏')
    return true
  } catch (err: any) {
    notify(`旋转失败：${err?.message || '未知错误'}`)
    return false
  }
}
defineExpose({ setRotated })

async function setNetwork(mode: 'normal' | 'weak' | 'offline') {
  if (!props.active) { notify('运行已结束，无法切换网络'); return }
  if (networkBusy.value || networkMode.value === mode) return
  networkBusy.value = true
  try {
    await sendNetwork(mode)
    networkMode.value = mode
    notify(mode === 'normal' ? '网络已恢复' : mode === 'weak' ? '已切换弱网' : '已模拟断网')
  } catch (err: any) {
    notify(`网络切换失败：${err?.message || '未知错误'}`)
  } finally {
    networkBusy.value = false
  }
}

const sizeLabel = computed(() => {
  if (!props.viewport) return '尺寸未记录（旧运行）'
  const w = rotated.value ? props.viewport.height : props.viewport.width
  const h = rotated.value ? props.viewport.width : props.viewport.height
  return `${w}×${h} @${props.dpr ?? 1}x`
})

const mismatch = computed(() => {
  if (rotated.value || !props.viewport || !props.actualViewport) return false
  return props.actualViewport.width !== props.viewport.width
    || props.actualViewport.height !== props.viewport.height
})

function hasFrame(): boolean {
  const el = canvas.value
  return !!el && el.width > 0 && el.height > 0
}

function notify(msg: string) {
  toast.value = msg
  setTimeout(() => { if (toast.value === msg) toast.value = '' }, 3000)
}

/** 把二进制 blob 上传到对应设备的产物接口 */
async function uploadCapture(blob: Blob, kind: 'screenshot' | 'video') {
  await $fetch(`/api/runs/${runId.value}/devices/${deviceIdx.value}/capture`, {
    method: 'POST',
    query: { kind },
    body: blob,
    headers: { 'content-type': blob.type || (kind === 'video' ? 'video/webm' : 'image/png') },
  })
}

/**
 * 截图：服务端 CDP 抓 PNG 无损落盘。
 * 原先 canvas.toBlob 拿到的是 q80 帧流图的二次编码，细节已经损失；
 * CDP 抓的是浏览器当前真实画面，且不受 canvas 显示缩放影响。
 */
async function captureScreenshot() {
  if (!props.active || !connected.value) { notify('运行未在进行或画面未连接'); return }
  if (busy.value) return
  busy.value = true
  try {
    const key = await sendCapture()
    drawStill(`/api/artifacts/${key}`)
    notify('截图已保存')
  } catch (err: any) {
    notify(`截图失败：${err?.message || '未知错误'}`)
  } finally {
    busy.value = false
  }
}

// ---- 手动录屏：MediaRecorder 捕获 canvas 视频流 ----
const recording = ref(false)
let mediaRecorder: MediaRecorder | null = null
let recordChunks: Blob[] = []
let recordStream: MediaStream | null = null

function pickMime(): string {
  const candidates = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']
  return candidates.find(m => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(m)) || ''
}

function startRecording() {
  const el = canvas.value
  if (!hasFrame() || !el) { notify('暂无画面'); return }
  if (typeof MediaRecorder === 'undefined' || typeof el.captureStream !== 'function') {
    notify('当前浏览器不支持画布录屏'); return
  }
  recordStream = el.captureStream(15)
  const mime = pickMime()
  try {
    mediaRecorder = new MediaRecorder(recordStream, mime ? { mimeType: mime } : undefined)
  } catch {
    notify('录屏初始化失败'); return
  }
  recordChunks = []
  mediaRecorder.ondataavailable = (e) => { if (e.data && e.data.size) recordChunks.push(e.data) }
  mediaRecorder.onstop = async () => {
    const blob = new Blob(recordChunks, { type: mime || 'video/webm' })
    recordStream?.getTracks().forEach(t => t.stop())
    recordStream = null
    if (!blob.size) { notify('录屏为空'); return }
    busy.value = true
    try {
      await uploadCapture(blob, 'video')
      notify('录屏已保存')
    } catch (err: any) {
      notify(`录屏失败：${err?.data?.statusMessage || err?.message || '未知错误'}`)
    } finally {
      busy.value = false
    }
  }
  mediaRecorder.start(1000)
  recording.value = true
  notify('录屏中…')
}

function stopRecording() {
  if (mediaRecorder && mediaRecorder.state !== 'inactive') mediaRecorder.stop()
  recording.value = false
}

function toggleRecording() {
  if (recording.value) stopRecording()
  else if (!busy.value) startRecording()
}

onUnmounted(() => {
  if (mediaRecorder && mediaRecorder.state !== 'inactive') mediaRecorder.stop()
  recordStream?.getTracks().forEach(t => t.stop())
  releaseAllPointers()
  releaseAllKeys()
})

/** 实例结束：停录屏、释放按压触点与按键，避免残留 touch / 按键卡住 */
watch(() => props.active, (active) => {
  if (!active) {
    if (recording.value) stopRecording()
    releaseAllPointers()
    releaseAllKeys()
  }
})

/** 把 canvas 上的鼠标/触摸坐标换算成设备 CSS 视口坐标 */
function toViewportPoint(clientX: number, clientY: number): { x: number; y: number } {
  const el = canvas.value!
  const rect = el.getBoundingClientRect()
  const rx = (clientX - rect.left) / rect.width
  const ry = (clientY - rect.top) / rect.height
  // Playwright 用 CSS 像素；帧像素含 DPR，故以视口尺寸为换算基准
  // 横屏时视口宽高已交换，点击坐标也要跟着交换，否则触摸落点会偏移
  const w = props.viewport ? (rotated.value ? props.viewport.height : props.viewport.width) : el.width
  const h = props.viewport ? (rotated.value ? props.viewport.width : props.viewport.height) : el.height
  return {
    x: Math.round(rx * w),
    y: Math.round(ry * h),
  }
}

/**
 * 拖拽：按下即发 touchStart，移动按节流实时发 touchMove，抬起/取消发 touchEnd。
 * 每个触点独立跟踪（pointerId 作为标识），因此多指和多路窗口互不干扰。
 * 原地按下抬起（无 move）会被浏览器合成 click，等价于一次 tap。
 */
// 16ms(≈60fps) 贴近浏览器 pointer 事件节奏；服务端再用 8ms 窗口合并多余 move，
// 既保留跟手坐标，又不让 CDP touch 队列堆积。
const DRAG_THROTTLE_MS = 16
const activePointers = new Map<number, { x: number; y: number; lastMoveAt: number }>()

function onPointerDown(ev: PointerEvent) {
  if (!props.active || !connected.value) return
  const p = toViewportPoint(ev.clientX, ev.clientY)
  activePointers.set(ev.pointerId, { ...p, lastMoveAt: 0 })
  ;(ev.target as HTMLElement).setPointerCapture?.(ev.pointerId)
  // 点画面即聚焦 canvas，之后可直接敲键盘控制这台设备
  canvas.value?.focus()
  sendTakeover({ action: 'dragStart', pointerId: ev.pointerId, x: p.x, y: p.y })
}

function onPointerMove(ev: PointerEvent) {
  const state = activePointers.get(ev.pointerId)
  if (!state || !props.active || !connected.value) return
  const now = Date.now()
  if (now - state.lastMoveAt < DRAG_THROTTLE_MS) return
  state.lastMoveAt = now
  const p = toViewportPoint(ev.clientX, ev.clientY)
  state.x = p.x; state.y = p.y
  sendTakeover({ action: 'dragMove', pointerId: ev.pointerId, x: p.x, y: p.y })
}

function onPointerUp(ev: PointerEvent) {
  if (!activePointers.has(ev.pointerId)) return
  activePointers.delete(ev.pointerId)
  if (!props.active || !connected.value) return
  // 抬起时用最终坐标收尾，保证轨迹终点准确（最后一次 move 可能被节流丢掉）
  const p = toViewportPoint(ev.clientX, ev.clientY)
  sendTakeover({ action: 'dragMove', pointerId: ev.pointerId, x: p.x, y: p.y })
  sendTakeover({ action: 'dragEnd', pointerId: ev.pointerId, x: p.x, y: p.y })
}

function onPointerCancel(ev: PointerEvent) {
  if (!activePointers.delete(ev.pointerId)) return
  sendTakeover({ action: 'dragEnd', pointerId: ev.pointerId })
}

/** 组件卸载/运行结束时释放所有未抬起的触点，避免服务端残留按压状态 */
function releaseAllPointers() {
  for (const id of activePointers.keys()) {
    sendTakeover({ action: 'dragEnd', pointerId: id })
  }
  activePointers.clear()
}

/**
 * 键盘直控：canvas 聚焦后，把原生 keydown/keyup 实时转发到设备。
 * 这样组合键（Ctrl+A）、长按重复、按键抬起时机都保留，不再依赖「输入框 + 发送」。
 */
const canvasFocused = ref(false)
const heldKeys = new Set<string>()
type Modifiers = { ctrl: boolean; shift: boolean; alt: boolean; meta: boolean }
const NO_MODIFIERS: Modifiers = { ctrl: false, shift: false, alt: false, meta: false }

/** DOM KeyboardEvent.key → Playwright 键名（多数一致，只需处理空格与别名） */
function toPlaywrightKey(key: string): string | null {
  if (key === ' ') return 'Space'
  if (key === 'Esc') return 'Escape'
  if (key === 'Del') return 'Delete'
  if (key === 'Dead' || key === 'Process' || key === 'Unidentified') return null
  return key
}

function currentModifiers(ev: KeyboardEvent): Modifiers {
  return { ctrl: ev.ctrlKey, shift: ev.shiftKey, alt: ev.altKey, meta: ev.metaKey }
}

/** Ctrl/Cmd+C：设备 Chrome 的剪贴板与本机隔离，改为读设备选区后写回本机剪贴板 */
async function requestCopy() {
  try {
    const text = await sendCopy()
    if (!text) { notify('未选中可复制的文本'); return }
    try {
      await navigator.clipboard.writeText(text)
      notify('已复制到剪贴板')
    } catch {
      // 非安全上下文或权限不足时降级：临时 textarea + execCommand
      const ta = document.createElement('textarea')
      ta.value = text
      ta.style.position = 'fixed'
      ta.style.opacity = '0'
      document.body.appendChild(ta)
      ta.select()
      const ok = document.execCommand('copy')
      document.body.removeChild(ta)
      notify(ok ? '已复制到剪贴板' : '复制失败：浏览器未授权剪贴板')
    }
  } catch (err: any) {
    notify(`复制失败：${err?.message || '未知错误'}`)
  }
}

function onKeyDown(ev: KeyboardEvent) {
  if (!props.active || !connected.value) return
  // IME 组字过程中的 keydown 不作为实体键转发：组合完成的文本走 compositionend
  if (ev.isComposing) return
  const key = toPlaywrightKey(ev.key)
  if (!key) return
  // 复制组合键由专用链路处理，不把 c 当普通键打到设备里
  if ((ev.ctrlKey || ev.metaKey) && !ev.shiftKey && !ev.altKey && key.toLowerCase() === 'c') {
    ev.preventDefault()
    void requestCopy()
    return
  }
  // 阻止浏览器默认行为（空格/方向键滚动页面、Tab 切焦点、Backspace 后退）
  if (['Space', 'Tab', 'Backspace', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(key)) {
    ev.preventDefault()
  }
  heldKeys.add(key)
  sendTakeover({ action: 'keyDown', key, modifiers: currentModifiers(ev), repeat: ev.repeat })
}

function onKeyUp(ev: KeyboardEvent) {
  if (!props.active || !connected.value) return
  if (ev.isComposing) return
  const key = toPlaywrightKey(ev.key)
  if (!key) return
  heldKeys.delete(key)
  sendTakeover({ action: 'keyUp', key, modifiers: currentModifiers(ev) })
}

/** IME 组字完成：把最终文本整体插入，比逐字符 key 更准确 */
function onCompositionEnd(ev: CompositionEvent) {
  if (!props.active || !connected.value || !ev.data) return
  sendTakeover({ action: 'insertText', text: ev.data })
}

/**
 * 粘贴：本机剪贴板与设备隔离，直接从 paste 事件取文本注入设备输入框。
 * 必须 preventDefault，否则非可编辑的 canvas 上的粘贴会被浏览器忽略。
 */
function onPaste(ev: ClipboardEvent) {
  if (!props.active || !connected.value) return
  const text = ev.clipboardData?.getData('text/plain') || ''
  if (!text) return
  ev.preventDefault()
  sendTakeover({ action: 'insertText', text })
  notify('已粘贴到设备')
}

function onCanvasFocus() {
  canvasFocused.value = true
}

function onCanvasBlur() {
  canvasFocused.value = false
  releaseAllKeys()
}

/** 失焦/结束/卸载时抬起所有按住的键，避免设备里出现「按键卡住」 */
function releaseAllKeys() {
  for (const key of heldKeys) {
    sendTakeover({ action: 'keyUp', key, modifiers: NO_MODIFIERS })
  }
  heldKeys.clear()
  sendTakeover({ action: 'keySync', modifiers: NO_MODIFIERS })
}

/** 手动结束本设备测试：DSL 的 manual 步骤收到后即继续/收尾 */
async function finishTest() {
  if (!props.active) { notify('当前不在运行中'); return }
  // 不再依赖 WS 连接状态：finish() 带 HTTP 兜底，WS 断开也能送达
  await finish()
  notify('已发送结束指令，正在收尾…')
}
</script>

<template>
  <div class="tile">
    <div class="tile__head">
      <span class="tile__name"><span class="tile__index">#{{ deviceIdx }}</span>{{ name }}</span>
      <span class="badge" :class="status">{{ status }}</span>
    </div>
    <div class="tile__meta">
      <span>{{ sizeLabel }}</span>
      <div class="tile__meta-detail">
        <span v-if="actualViewport" :class="{ mismatch }">
          实测 {{ actualViewport.width }}×{{ actualViewport.height }}@{{ actualViewport.dpr }}x
        </span>
        <span v-if="streamNetLatency !== null" :title="netLatencyTitle">延迟 {{ streamNetLatency }}ms</span>
      </div>
    </div>
    <div class="tile__stage">
      <div class="tile__screen">
        <canvas
          ref="canvas" :style="canvasStyle" :class="{ clickable: active, focused: canvasFocused }"
          tabindex="0"
          @pointerdown="onPointerDown" @pointermove="onPointerMove" @pointerup="onPointerUp" @pointercancel="onPointerCancel"
          @keydown="onKeyDown" @keyup="onKeyUp" @compositionend="onCompositionEnd" @paste="onPaste"
          @focus="onCanvasFocus" @blur="onCanvasBlur"
        />
      </div>
      <div v-if="!connected" class="overlay">连接中…</div>
      <div v-else-if="deviceEnded && (deviceFailed || !streamHasFrame)" class="overlay overlay--empty">
        {{ deviceFailed ? '运行失败，无可用画面' : '暂无画面（未抓到实时帧）' }}
      </div>
      <div v-if="recording" class="rec-badge">● 录制中</div>
    </div>
    <div class="tile__controls tile__controls--actions">
      <button class="btn btn--secondary btn--sm" :disabled="!active || busy" @click="captureScreenshot">截图</button>
      <button
        class="btn btn--sm"
        :class="recording ? 'btn--primary' : 'btn--secondary'"
        :disabled="!active || busy"
        @click="toggleRecording"
      >{{ recording ? '停止录屏' : '录屏' }}</button>
      <button
        class="btn btn--sm"
        :class="networkMode === 'normal' ? 'btn--active' : 'btn--secondary'"
        :disabled="!active || networkBusy"
        :aria-pressed="networkMode === 'normal'"
        title="恢复正常网络"
        @click="setNetwork('normal')"
      >正常</button>
      <button
        class="btn btn--sm"
        :class="networkMode === 'weak' ? 'btn--active' : 'btn--secondary'"
        :disabled="!active || networkBusy"
        :aria-pressed="networkMode === 'weak'"
        title="极低速、高延迟、周期性断流"
        @click="setNetwork('weak')"
      >弱网</button>
      <button
        class="btn btn--sm"
        :class="networkMode === 'offline' ? 'btn--active' : 'btn--secondary'"
        :disabled="!active || networkBusy"
        :aria-pressed="networkMode === 'offline'"
        title="完全离线，不发网络请求"
        @click="setNetwork('offline')"
      >断线</button>
      <button
        class="btn btn--secondary btn--sm"
        :disabled="!canOpenLogs"
        :title="canOpenLogs ? '查看本设备 Console 日志' : '当前设备已结束，无法查看日志'"
        @click="openLogs"
      >日志</button>
      <button v-if="active" class="btn btn--danger btn--sm" @click="finishTest">结束</button>
    </div>
    <div v-if="toast" class="tile__tip">{{ toast }}</div>
  </div>
</template>

<style scoped>
/* 紧凑模式：压缩卡片内边距、信息行间距与画面上方留白 */
.tile { padding: 10px; }
.tile__head { line-height: 1.2; }
/* 实测与延迟同列上下对齐：左侧配置尺寸，右侧两行分别显示实测与延迟 */
.tile__meta { display: grid; grid-template-columns: 1fr auto; align-items: center; column-gap: 8px; row-gap: 0; margin-top: 3px; }
.tile__meta-detail { display: flex; flex-direction: column; align-items: flex-start; gap: 0; min-width: 0; font-family: var(--font-mono); font-size: 11px; line-height: 1.2; }
.tile__stage { margin-top: 6px; min-height: 80px; }
.overlay--empty { padding: 4px 10px; border-radius: 6px; background: color-mix(in oklab, var(--surface) 88%, transparent); }
/* 键盘直控：聚焦中的画面加一圈提示，避免用户不知道按键发给哪一路 */
.tile canvas.focused { outline: 2px solid var(--accent, #4f9cf9); outline-offset: -2px; }
.tile__controls--actions { flex-wrap: nowrap; gap: 4px; }
.tile__controls--actions .btn { width: auto; padding-inline: 8px; font-size: 12px; }
@media (max-width: 360px) {
  .tile__controls--actions { gap: 2px; }
  .tile__controls--actions .btn { padding-inline: 6px; font-size: 11px; }
}
</style>

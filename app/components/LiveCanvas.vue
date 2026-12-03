<script setup lang="ts">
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
}>()

const runId = computed(() => props.runId)
const deviceIdx = computed(() => props.deviceIdx)
const { canvas, status, connected, sendTakeover, finish, drawStill } = useLiveStream(runId, deviceIdx)

/** 挂载即用最后一张已落盘截图垫底（多为设备墙手动捕获）；实时帧/回放末帧随后覆盖 */
onMounted(() => {
  const shots = props.screenshots || []
  const last = shots[shots.length - 1]
  if (last) drawStill(`/api/artifacts/${last}`)
})
const keyInput = ref('')
const toast = ref('')
const busy = ref(false)

/** 等比适配：canvas 宽度铺满格子，高度按比例自适应 */
const canvasStyle = { width: '100%', height: 'auto' }

const sizeLabel = computed(() => {
  if (!props.viewport) return '尺寸未记录（旧运行）'
  return `${props.viewport.width}×${props.viewport.height} @${props.dpr ?? 1}x`
})

const mismatch = computed(() => {
  if (!props.viewport || !props.actualViewport) return false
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
    headers: { 'content-type': blob.type || (kind === 'video' ? 'video/webm' : 'image/jpeg') },
  })
}

/** 截图：把当前 canvas 帧编码成 JPEG 落盘 */
async function captureScreenshot() {
  const el = canvas.value
  if (!hasFrame() || !el) { notify('暂无画面'); return }
  if (busy.value) return
  busy.value = true
  try {
    const blob = await new Promise<Blob | null>(resolve => el.toBlob(resolve, 'image/jpeg', 0.85))
    if (!blob) { notify('截图失败'); return }
    await uploadCapture(blob, 'screenshot')
    notify('截图已保存')
  } catch (err: any) {
    notify(`截图失败：${err?.data?.statusMessage || err?.message || '未知错误'}`)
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
})

/** 把 canvas 上的鼠标/触摸坐标换算成设备 CSS 视口坐标 */
function toViewportPoint(clientX: number, clientY: number): { x: number; y: number } {
  const el = canvas.value!
  const rect = el.getBoundingClientRect()
  const rx = (clientX - rect.left) / rect.width
  const ry = (clientY - rect.top) / rect.height
  // Playwright 用 CSS 像素；screencast 帧像素可能含 DPR，故以视口尺寸为换算基准
  return {
    x: Math.round(rx * (props.viewport?.width || el.width)),
    y: Math.round(ry * (props.viewport?.height || el.height)),
  }
}

// 手势识别：按下-移动-抬起。位移小于阈值算 tap，否则算 swipe（下拉/滚动）。
const SWIPE_THRESHOLD = 12 // CSS 视口像素
let gestureStart: { x: number; y: number } | null = null

function onPointerDown(ev: PointerEvent) {
  if (!props.active || !connected.value) return
  gestureStart = toViewportPoint(ev.clientX, ev.clientY)
  ;(ev.target as HTMLElement).setPointerCapture?.(ev.pointerId)
}

function onPointerUp(ev: PointerEvent) {
  if (!gestureStart) return
  const start = gestureStart
  gestureStart = null
  if (!props.active || !connected.value) return
  const end = toViewportPoint(ev.clientX, ev.clientY)
  const dx = end.x - start.x
  const dy = end.y - start.y
  if (Math.hypot(dx, dy) < SWIPE_THRESHOLD) {
    sendTakeover({ action: 'tap', x: end.x, y: end.y })
  } else {
    // 滑动方向：从起点到终点，服务端据此模拟手指拖动
    sendTakeover({ action: 'swipe', fromX: start.x, fromY: start.y, toX: end.x, toY: end.y })
  }
}

function onPointerCancel() { gestureStart = null }

function sendKey() {
  if (!keyInput.value) return
  if (!props.active) { notify('运行已结束，无法发送按键'); return }
  if (!connected.value) { notify('画面未连接，请稍候'); return }
  sendTakeover({ action: 'key', key: keyInput.value })
  keyInput.value = ''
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
      <span v-if="actualViewport" :class="{ mismatch }">
        实测 {{ actualViewport.width }}×{{ actualViewport.height }}@{{ actualViewport.dpr }}x
      </span>
    </div>
    <div class="tile__stage">
      <div class="tile__screen">
        <canvas
          ref="canvas" :style="canvasStyle" :class="{ clickable: active }"
          @pointerdown="onPointerDown" @pointerup="onPointerUp" @pointercancel="onPointerCancel"
        />
      </div>
      <div v-if="!connected" class="overlay">连接中…</div>
      <div v-if="recording" class="rec-badge">● 录制中</div>
    </div>
    <div class="tile__controls">
      <input v-model="keyInput" class="grow" placeholder="按键或文本，如 Enter / hello" :disabled="!active" @keyup.enter="sendKey" />
      <button class="btn btn--secondary btn--sm" :disabled="!active" @click="sendKey">发送</button>
    </div>
    <div class="tile__controls">
      <button class="btn btn--secondary btn--sm" :disabled="busy" @click="captureScreenshot">截图</button>
      <button
        class="btn btn--sm"
        :class="recording ? 'btn--primary' : 'btn--secondary'"
        :disabled="busy"
        @click="toggleRecording"
      >{{ recording ? '停止录屏' : '录屏' }}</button>
      <button v-if="active" class="btn btn--danger btn--sm" @click="finishTest">结束测试</button>
    </div>
    <div v-if="toast" class="tile__tip">{{ toast }}</div>
  </div>
</template>

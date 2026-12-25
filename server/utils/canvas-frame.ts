/**
 * 页内 canvas 取帧脚本（路线 A）。
 *
 * 绕开 Page.captureScreenshot 的合成器同步与 surface 拷贝，直接在页面里对游戏主 canvas
 * 取 JPEG（浏览器原生编码），base64 作为 evaluate 返回值经 CDP 回传 Node。
 *
 * 编码路径分三级，按可用性自动降级（via 字段标明实际路径）：
 *   1) worker：createImageBitmap(canvas) 异步快照 → Transfer 给 Blob Worker →
 *      OffscreenCanvas(2d).drawImage + convertToBlob 在 Worker 线程完成 JPEG 编码 →
 *      FileReaderSync 转 base64 回传。游戏脚本线程只发起快照，不承担编码/转码。
 *      ⚠️ Worker 依赖 iframe 自身 CSP 允许 blob: Worker（worker-src / script-src），
 *      被拦截或环境不支持时自动降级，不影响出帧。
 *   2) blob：canvas.toBlob 异步编码 + FileReader 转 base64（编码在浏览器后台线程，
 *      主线程只承担快照与字符串接收）。
 *   3) dataurl：同步 toDataURL 兜底（会阻塞游戏线程，仅作最后手段）。
 *
 * 同时强制 WebGL 上下文带 preserveDrawingBuffer: true：默认情况下浏览器合成后会清空
 * 绘制缓冲，跨帧抓取只能拿到空白帧；同时 createImageBitmap / toBlob 的快照也依赖它。
 *
 * __gtGrabCanvasFrame 返回 Promise（Playwright evaluate 自动 await），结构化结果：
 *   { status: 'ok', data, w, h, via, rect, vp }     via='worker' | 'blob' | 'dataurl'
 *                                                   rect={x,y,w,h} 为 canvas 在本 frame 内的 CSS 矩形，
 *                                                   vp={vw,vh} 为该 frame 的 innerWidth/innerHeight
 *                                                   （游戏在 iframe 里时帧只覆盖 iframe，上层据此换算主视口位置）
 *   { status: 'no-canvas', count, sample?, tags }  还没有 canvas / canvas 尺寸不达标
 *                                                   count=页面上 canvas 总数；sample=前几个 canvas 的尺寸摘要；
 *                                                   tags=页面常见渲染标签数量（用来判断是否非 canvas 渲染）
 *   { status: 'blank', w, h, bytes }                内容几乎是空白（压缩后过小）
 *   { status: 'error', w?, h?, msg }               取帧抛错（典型：跨域图片污染 canvas）
 */
export const CANVAS_FRAME_SOURCE = /* js */ `
(() => {
  const originalGetContext = HTMLCanvasElement.prototype.getContext
  HTMLCanvasElement.prototype.getContext = function (type, attrs) {
    if (type === 'webgl' || type === 'webgl2' || type === 'experimental-webgl') {
      const next = Object.assign({}, attrs || {}, { preserveDrawingBuffer: true })
      return originalGetContext.call(this, type, next)
    }
    return originalGetContext.call(this, type, attrs)
  }
  // 有些引擎把 canvas 放进 Shadow DOM，普通选择器看不到
  const collectShadowCanvases = (root, out, depth) => {
    if (depth > 8) return
    for (const el of root.querySelectorAll('*')) {
      if (el.shadowRoot) {
        for (const c of el.shadowRoot.querySelectorAll('canvas')) out.push(c)
        collectShadowCanvases(el.shadowRoot, out, depth + 1)
      }
    }
  }
  const desc = (c) => {
    const r = c.getBoundingClientRect()
    return c.width + 'x' + c.height + '@' + Math.round(r.width) + 'x' + Math.round(r.height)
  }
  const pickCanvas = () => {
    let list = Array.from(document.querySelectorAll('canvas'))
    if (!list.length) {
      const shadow = []
      collectShadowCanvases(document, shadow, 0)
      if (shadow.length) list = shadow
    }
    const vpArea = Math.max(1, window.innerWidth * window.innerHeight)
    let best = null
    let bestArea = 0
    let bestRect = null
    for (const c of list) {
      const r = c.getBoundingClientRect()
      const area = Math.max(0, r.width) * Math.max(0, r.height)
      if (c.width < 64 || c.height < 64 || area < 64 * 64) continue
      // 只看显示面积 ≥ 视口 15% 的 canvas：列表页的 198x198 缩略图（约占 5%）不是游戏主画布，
      // 误选会让帧源只剩缩略图像素（用户以为画面不动/点了没反应）
      if (area / vpArea < 0.15) continue
      if (area > bestArea) {
        best = c
        bestArea = area
        // 记录 canvas 在本 frame 里的矩形（CSS 像素）：游戏常嵌在 iframe 里，
        // 该帧只覆盖 iframe 区域而非整屏，上层据此把画面摆回视口正确位置并换算点击坐标
        bestRect = { x: r.x, y: r.y, w: r.width, h: r.height }
      }
    }
    return { best, rect: bestRect, vp: { vw: window.innerWidth, vh: window.innerHeight }, count: list.length, sample: list.slice(0, 4).map(desc).join(',') }
  }
  const tagsOf = () => {
    const q = (s) => { try { return document.querySelectorAll(s).length } catch { return -1 } }
    return { img: q('img'), svg: q('svg'), video: q('video'), div: q('div'), iframe: q('iframe') }
  }
  // 该元素是否在视觉上会遮住下面的 canvas（排除透明/不可见/无内容的占位或输入捕获层）
  const looksVisible = (el) => {
    try {
      if (!(el && el.tagName)) return false
      const tag = el.tagName.toUpperCase()
      if (tag === 'IMG' || tag === 'VIDEO' || tag === 'CANVAS' || tag === 'IFRAME' || tag === 'SVG' || tag === 'PICTURE') return true
      const cs = window.getComputedStyle(el)
      if (!cs || cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity || '1') < 0.05) return false
      if (cs.backgroundImage && cs.backgroundImage !== 'none') return true
      const m = /rgba?\\(([^)]+)\\)/.exec(cs.backgroundColor || '')
      if (m) {
        const parts = m[1].split(',').map((v) => parseFloat(v))
        const a = parts.length >= 4 ? parts[3] : 1
        if (a > 0.05) return true
      }
      if (cs.boxShadow && cs.boxShadow !== 'none') return true
      const txt = el.textContent || ''
      if (txt.trim().length > 0) return true
      return false
    } catch (e) {
      return false
    }
  }
  // 帧内 DOM 覆盖层探测：在 canvas 可见矩形内采样，看 canvas 上方是否压着本 frame 自己的 DOM
  // （游戏加载页 / 进度条 / 奖励弹窗 / 广告浮层等）。这些像素不在 canvas 里，若仍用 canvas 帧，
  // 覆盖层会被原始 canvas 画面盖住 —— 表现就是 loading 阶段整块黑屏或弹窗消失。
  const probeDomOverlay = (c, rect) => {
    try {
      if (!rect || !(rect.w > 4) || !(rect.h > 4)) return null
      // Shadow DOM 里的 canvas 不在 document 的 elementsFromPoint 结果里，无法判断遮挡，跳过
      if (c.getRootNode && c.getRootNode() !== document) return null
      const cols = 4
      const rows = 6
      const vw = window.innerWidth
      const vh = window.innerHeight
      let covered = 0
      let total = 0
      for (let i = 0; i < cols; i++) {
        for (let j = 0; j < rows; j++) {
          const x = rect.x + rect.w * (0.1 + 0.8 * (i + 0.5) / cols)
          const y = rect.y + rect.h * (0.1 + 0.8 * (j + 0.5) / rows)
          if (x < 0 || y < 0 || x >= vw || y >= vh) continue
          total++
          const stack = document.elementsFromPoint(x, y) || []
          for (let k = 0; k < stack.length; k++) {
            const el = stack[k]
            if (el === c) break
            // 到达 canvas 的祖先容器：说明上方没有实质元素
            if (el.contains && el.contains(c)) break
            if (looksVisible(el)) { covered++; break }
          }
        }
      }
      const hit = total >= 4 && covered >= Math.max(2, Math.ceil(total * 0.15))
      return { covered, total, hit }
    } catch (e) {
      return null
    }
  }
  // 画布内容是否「空白」：纯色或近黑（未开始渲染 / loading 黑屏 / 转场黑帧）。
  // 8x8 降采样后计算亮度极差与均值，极差很小说明整帧都是同一个颜色，没有可用画面信息。
  const isBlankStats = (st) => !!st && (st.range <= 6 || st.mean <= 3)
  const brightnessStats = (src) => {
    try {
      const s = document.createElement('canvas')
      s.width = 8
      s.height = 8
      const x = s.getContext('2d', { willReadFrequently: true })
      if (!x) return null
      x.drawImage(src, 0, 0, 8, 8)
      const data = x.getImageData(0, 0, 8, 8).data
      let minL = 255
      let maxL = 0
      let sum = 0
      for (let i = 0; i < data.length; i += 4) {
        const l = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]
        if (l < minL) minL = l
        if (l > maxL) maxL = l
        sum += l
      }
      return { mean: sum / 64, range: maxL - minL }
    } catch (e) {
      return null
    }
  }
  // 输入事件到达探针：记录本 frame 内 document 收到的输入事件计数（判断 CDP 触摸有没有送达该 frame、click 有没有被合成）
  const inputProbe = { touchstart: 0, touchmove: 0, touchend: 0, touchcancel: 0, pointerdown: 0, pointerup: 0, mousedown: 0, mouseup: 0, click: 0, last: '' }
  ;['touchstart', 'touchmove', 'touchend', 'touchcancel', 'pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click'].forEach((t) => {
    window.addEventListener(t, (e) => {
      const ev = e
      inputProbe[t]++
      // touchend 时 touches 已清空，坐标在 changedTouches 里；pointer/mouse 直接用 clientX/Y
      const pt = (ev.changedTouches && ev.changedTouches[0]) || (ev.touches && ev.touches[0])
      const px = pt ? pt.clientX : ev.clientX
      const py = pt ? pt.clientY : ev.clientY
      let tgt = ''
      try {
        const el = ev.target
        if (el) tgt = el.tagName.toLowerCase() + (el.id ? '#' + el.id : '')
      } catch (ee) {}
      inputProbe.last = t + '@' + Math.round(px || 0) + ',' + Math.round(py || 0) + ':' + tgt
    }, true)
  })
  window.__gtInputProbe = () => inputProbe

  // —— 编码路径 1：Blob Worker + OffscreenCanvas（编码/转码全部离开游戏脚本线程）——
  // 注意：Worker 源码由 workerMain.toString() 拼出，函数体内不能用模板字符串（会被外层模板插值）
  const workerMain = () => {
    self.onmessage = (e) => {
      const d = e.data || {}
      const id = d.id
      const bmp = d.bmp
      try {
        const w = bmp.width
        const h = bmp.height
        // 空白帧判定：8x8 降采样后亮度极差很小（纯色/近黑）或均值接近纯黑，
        // 说明 canvas 还没画出有效内容（loading 遮罩下 / 转场黑帧），直接回 blank，
        // 上层改用整屏截图而不是把这张黑帧铺到页面上；同时省掉整帧 convertToBlob 编码
        try {
          const small = new OffscreenCanvas(8, 8)
          const sx = small.getContext('2d')
          if (sx) {
            sx.drawImage(bmp, 0, 0, 8, 8)
            const px = sx.getImageData(0, 0, 8, 8).data
            let minL = 255
            let maxL = 0
            let sum = 0
            for (let i = 0; i < px.length; i += 4) {
              const l = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]
              if (l < minL) minL = l
              if (l > maxL) maxL = l
              sum += l
            }
            if (maxL - minL <= 6 || sum / 64 <= 3) {
              if (bmp.close) bmp.close()
              self.postMessage({ id, status: 'blank', w, h, bytes: 0 })
              return
            }
          }
        } catch (e2) {}
        const off = new OffscreenCanvas(w, h)
        const ctx = off.getContext('2d')
        ctx.drawImage(bmp, 0, 0)
        if (bmp.close) bmp.close()
        off.convertToBlob({ type: d.type, quality: d.quality }).then(async (blob) => {
          if (!blob || blob.size <= 1500) {
            self.postMessage({ id, status: 'blank', w, h, bytes: blob ? blob.size : 0 })
            return
          }
          let data = ''
          if (typeof FileReaderSync === 'function') {
            const fr = new FileReaderSync()
            const url = fr.readAsDataURL(blob)
            const i = url.indexOf(',')
            data = i < 0 ? '' : url.slice(i + 1)
          } else {
            // 极端环境没有 FileReaderSync：在 Worker 里用 btoa 分块转 base64（仍在 Worker 线程）
            const bytes = new Uint8Array(await blob.arrayBuffer())
            let bin = ''
            for (let k = 0; k < bytes.length; k += 0x8000) {
              bin += String.fromCharCode.apply(null, bytes.subarray(k, k + 0x8000))
            }
            data = btoa(bin)
          }
          if (!data || data.length <= 2000) {
            self.postMessage({ id, status: 'blank', w, h, bytes: data ? data.length : 0 })
            return
          }
          self.postMessage({ id, status: 'ok', data, w, h, via: 'worker' })
        }).catch((err) => {
          self.postMessage({ id, status: 'error', w, h, msg: String((err && err.message) || err) })
        })
      } catch (err) {
        if (bmp && bmp.close) { try { bmp.close() } catch (e2) {} }
        self.postMessage({ id, status: 'error', msg: String((err && err.message) || err) })
      }
    }
  }
  let worker = null
  let workerBroken = false   // 不支持 / CSP 拦截 / 连续超时：本页生命周期内不再尝试
  let workerTimeouts = 0
  let workerSeq = 0
  // Worker 不可用原因（随结果回传上层打日志，用来区分 CSP 拦截 / 环境不支持 / 快照失败）
  let workerDiag = ''
  const workerPending = {}
  const breakWorker = () => {
    workerBroken = true
    const w = worker
    worker = null
    try { if (w) w.terminate() } catch (e) {}
    const keys = Object.keys(workerPending)
    for (const k of keys) {
      const cb = workerPending[k]
      delete workerPending[k]
      try { cb({ status: 'worker-error', msg: 'worker broken' }) } catch (e) {}
    }
  }
  const ensureWorker = () => {
    if (worker || workerBroken) return worker
    // 注意：FileReaderSync 只在 Worker 作用域存在，页面 window 上没有，不能在这里检查
    if (typeof Worker !== 'function' || typeof OffscreenCanvas !== 'function' || typeof createImageBitmap !== 'function') {
      workerBroken = true
      workerDiag = '环境不支持（页面侧缺少 Worker/OffscreenCanvas/createImageBitmap）'
      return null
    }
    try {
      const blob = new Blob(['(' + workerMain.toString() + ')()'], { type: 'text/javascript' })
      const url = URL.createObjectURL(blob)
      const w = new Worker(url)
      w.onmessage = (e) => {
        const d = e.data || {}
        const cb = workerPending[d.id]
        if (cb) { delete workerPending[d.id]; cb(d) }
      }
      w.onerror = (e) => {
        const msg = (e && (e.message || (e.error && e.error.message))) || ''
        if (!workerDiag) workerDiag = 'Worker 脚本报错（多为 iframe CSP 拦截 blob: Worker）' + (msg ? ': ' + msg : '')
        breakWorker()
      }
      worker = w
    } catch (e) {
      workerBroken = true
      worker = null
      workerDiag = 'new Worker 抛错（多为 iframe CSP 禁止 blob: Worker）: ' + String((e && e.message) || e)
    }
    return worker
  }
  const grabWorker = (c, type, quality) => new Promise((resolve) => {
    const w = ensureWorker()
    if (!w) return resolve(null)
    let settled = false
    const settle = (r) => { if (!settled) { settled = true; resolve(r) } }
    let bmpPromise
    try { bmpPromise = createImageBitmap(c) } catch (e) {
      workerDiag = 'createImageBitmap 同步抛错: ' + String((e && e.message) || e)
      breakWorker()
      return settle(null)
    }
    bmpPromise.then((bmp) => {
      const id = ++workerSeq
      const timer = setTimeout(() => {
        if (!workerPending[id]) return
        delete workerPending[id]
        try { bmp.close && bmp.close() } catch (e) {}
        if (!workerDiag) workerDiag = 'Worker 响应超时（2.5s）'
        if (++workerTimeouts >= 2) {
          workerDiag = 'Worker 连续 2 次超时（2.5s）'
          breakWorker()
        }
        settle(null)
      }, 2500)
      workerPending[id] = (msg) => {
        clearTimeout(timer)
        if (!msg || msg.status === 'worker-error') return settle(null)
        workerTimeouts = 0
        // 收到 Worker 回包即说明编码链路正常（无论是 ok / blank / error，都是业务结果）
        workerDiag = 'ok'
        if (msg.status === 'ok') { msg.w = msg.w || c.width; msg.h = msg.h || c.height }
        settle(msg)
      }
      try {
        w.postMessage({ id, bmp, type, quality }, [bmp])
      } catch (e) {
        clearTimeout(timer)
        delete workerPending[id]
        try { bmp.close && bmp.close() } catch (e2) {}
        workerDiag = 'postMessage 失败: ' + String((e && e.message) || e)
        settle(null)
      }
    }).catch((e) => {
      // createImageBitmap 失败（画布被污染/不支持等）：不走 worker，交给 toBlob 返回明确错误
      workerDiag = 'createImageBitmap 失败: ' + String((e && e.message) || e)
      settle(null)
    })
  })

  // —— 编码路径 2/3：toBlob 异步编码；不可用/超时降级同步 toDataURL ——
  // base64 装载：FileReader 异步编码，不占脚本线程
  const blobToBase64 = (blob) => new Promise((resolve, reject) => {
    const fr = new FileReader()
    fr.onload = () => {
      const s = String(fr.result || '')
      const i = s.indexOf(',')
      resolve(i < 0 ? '' : s.slice(i + 1))
    }
    fr.onerror = () => reject(fr.error || new Error('FileReader failed'))
    fr.readAsDataURL(blob)
  })
  // 同步降级：仅用于 toBlob 不可用 / 超时；会阻塞脚本线程
  const grabSync = (c, type, quality) => {
    try {
      const url = c.toDataURL(type, quality)
      const i = url.indexOf(',')
      if (i < 0) return { status: 'error', w: c.width, h: c.height, msg: 'empty data url' }
      const b64 = url.slice(i + 1)
      if (b64.length <= 2000) return { status: 'blank', w: c.width, h: c.height, bytes: b64.length }
      return { status: 'ok', data: b64, w: c.width, h: c.height, via: 'dataurl' }
    } catch (e) {
      return { status: 'error', w: c.width, h: c.height, msg: String((e && e.message) || e) }
    }
  }
  const grabAsync = (c, type, quality) => {
    const w = c.width
    const h = c.height
    if (typeof c.toBlob !== 'function') return grabSync(c, type, quality)
    return new Promise((resolve) => {
      let settled = false
      const finish = (r) => { if (!settled) { settled = true; resolve(r) } }
      // 兜底：toBlob 回调长时间不来时降级同步 toDataURL（只触发一次）
      const fallbackTimer = setTimeout(() => {
        if (!settled) finish(grabSync(c, type, quality))
      }, 2500)
      try {
        c.toBlob((blob) => {
          if (settled) return
          if (!blob) {
            clearTimeout(fallbackTimer)
            return finish({ status: 'error', w, h, msg: 'toBlob returned null' })
          }
          if (blob.size <= 1500) {
            clearTimeout(fallbackTimer)
            return finish({ status: 'blank', w, h, bytes: blob.size })
          }
          blobToBase64(blob).then((b64) => {
            clearTimeout(fallbackTimer)
            if (!b64 || b64.length <= 2000) return finish({ status: 'blank', w, h, bytes: b64 ? b64.length : 0 })
            finish({ status: 'ok', data: b64, w, h, via: 'blob' })
          }).catch((e) => {
            clearTimeout(fallbackTimer)
            finish({ status: 'error', w, h, msg: String((e && e.message) || e) })
          })
        }, type, quality)
      } catch (e) {
        clearTimeout(fallbackTimer)
        // toBlob 本身抛错（参数不支持等）：降级同步
        finish(grabSync(c, type, quality))
      }
    })
  }

  window.__gtGrabCanvasFrame = (type, quality) => {
    const picked = pickCanvas()
    const c = picked.best
    if (!c) return Promise.resolve({ status: 'no-canvas', count: picked.count, sample: picked.sample, tags: tagsOf() })
    // 帧内 DOM 覆盖层（游戏自带 loading 页 / 弹窗 / 浮层）压住 canvas 时，本帧不走 canvas：
    // 否则只含 canvas 像素的帧会把 DOM 覆盖层整个盖掉（loading 变黑、弹窗消失）
    const ov = probeDomOverlay(c, picked.rect)
    if (ov && ov.hit) {
      return Promise.resolve({
        status: 'dom-overlay',
        overlay: { covered: ov.covered, total: ov.total },
        count: picked.count,
        rect: picked.rect,
        vp: picked.vp,
      })
    }
    // 取帧成功时附带 canvas 在本 frame 里的矩形与视口尺寸：游戏嵌在 iframe 时该帧只覆盖
    // iframe 区域，上层要据此把画面摆回视口正确位置（否则整屏拉伸 + 点击坐标偏移）
    const withGeom = (res) => {
      if (res && typeof res === 'object' && res.status === 'ok') {
        res.rect = picked.rect
        res.vp = picked.vp
      }
      return res
    }
    return grabWorker(c, type, quality).then((r) => {
      if (r) return withGeom(r)
      // Worker 不可用（CSP 等）走页面侧编码前，先做同样的空白帧判定
      const st = brightnessStats(c)
      if (isBlankStats(st)) {
        return withGeom({ status: 'blank', w: c.width, h: c.height, bytes: 0 })
      }
      return grabAsync(c, type, quality).then((res) => {
        // wdiag 告诉上层 Worker 为什么没生效（ok=生效；否则是具体原因）
        if (res && typeof res === 'object') res.wdiag = workerDiag || '未尝试（createImageBitmap 被跳过）'
        return withGeom(res)
      })
    })
  }
})()
`

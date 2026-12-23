/**
 * 页内 canvas 取帧脚本（路线 A）。
 *
 * 绕开 Page.captureScreenshot 的合成器同步与 surface 拷贝，直接在页面里对游戏主 canvas
 * 调 toDataURL 取 JPEG（浏览器原生编码），base64 作为 evaluate 返回值经 CDP 回传 Node。
 *
 * 同时强制 WebGL 上下文带 preserveDrawingBuffer: true：默认情况下浏览器合成后会清空
 * 绘制缓冲，异步/跨帧调用 toDataURL 只能拿到空白帧。
 *
 * 返回结构化结果便于上层诊断：
 *   { status: 'ok', b64, w, h }
 *   { status: 'no-canvas', count, sample?, tags }  还没有 canvas / canvas 尺寸不达标
 *                                                   count=页面上 canvas 总数；sample=前几个 canvas 的尺寸摘要；
 *                                                   tags=页面常见渲染标签数量（用来判断是否非 canvas 渲染）
 *   { status: 'blank', w, h, bytes }                toDataURL 成功但内容几乎是空白（压缩后过小）
 *   { status: 'error', w?, h?, msg }                toDataURL 抛错（典型：跨域图片污染 canvas）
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
    let best = null
    let bestArea = 0
    for (const c of list) {
      const r = c.getBoundingClientRect()
      const area = Math.max(0, r.width) * Math.max(0, r.height)
      if (c.width >= 64 && c.height >= 64 && area >= 64 * 64 && area > bestArea) {
        best = c
        bestArea = area
      }
    }
    return { best, count: list.length, sample: list.slice(0, 4).map(desc).join(',') }
  }
  const tagsOf = () => {
    const q = (s) => { try { return document.querySelectorAll(s).length } catch { return -1 } }
    return { img: q('img'), svg: q('svg'), video: q('video'), div: q('div'), iframe: q('iframe') }
  }
  window.__gtGrabCanvasFrame = (type, quality) => {
    const picked = pickCanvas()
    const c = picked.best
    if (!c) return { status: 'no-canvas', count: picked.count, sample: picked.sample, tags: tagsOf() }
    const w = c.width
    const h = c.height
    let url
    try {
      url = c.toDataURL(type, quality)
    } catch (e) {
      return { status: 'error', w, h, msg: String((e && e.message) || e) }
    }
    const i = url.indexOf(',')
    if (i < 0) return { status: 'error', w, h, msg: 'empty data url' }
    const b64 = url.slice(i + 1)
    // 过小的 base64 基本是空白帧（统一纯色被压没了），交给上层诊断/回退
    if (b64.length <= 2000) return { status: 'blank', w, h, bytes: b64.length }
    return { status: 'ok', b64, w, h }
  }
})()
`

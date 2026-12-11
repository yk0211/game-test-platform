/**
 * Cocos Bridge 注入脚本源码（以字符串的形式随 context.addInitScript 注入）。
 * 职责：在页面暴露 window.__GAME_TEST__，提供引擎就绪检测、节点树读取、
 * 节点→屏幕坐标换算与 FPS 采样。兼容 Cocos 2.x 与 3.x。
 *
 * 生产包若不暴露 cc，需要测试包挂 window.__GAME_TEST__ 或走纯视觉模式。
 */
export const COCOS_BRIDGE_SOURCE = /* js */ `
(function () {
  if (window.__GAME_TEST__) return
  var api = {}

  function engine() {
    if (!window.cc) return null
    if (cc.game && typeof cc.game.isInited === 'function') return 3
    if (cc.game && '_isEngineInited' in cc.game) return 2
    return cc.VERSION && String(cc.VERSION).charAt(0) === '3' ? 3 : 2
  }
  api.engine = engine

  api.ready = function () {
    var e = engine()
    if (!e) return false
    if (e === 3) {
      return !!(cc.game && cc.game.isInited && cc.director && cc.director.getScene())
    }
    return !!(cc.game && cc.game._isEngineInited && cc.director && cc.director.getScene())
  }

  // 通用 DOM 就绪探测：适用于非 Cocos 的 H5 页面（Next.js / React / 普通站点）。
  // 判定：文档已解析完成 + body 有实际可见内容（排除只有骨架的空壳）。
  api.domReady = function () {
    if (!document.body) return false
    if (document.readyState !== 'complete' && document.readyState !== 'interactive') return false
    var style = window.getComputedStyle(document.body)
    if (style && (style.display === 'none' || style.visibility === 'hidden')) return false
    var text = (document.body.innerText || document.body.textContent || '').trim()
    // 只要求有实际可见文本，排除只有骨架/loader 的空壳；并发下慢启动的页面不会过早判就绪
    if (text.length < 20) return false
    return document.body.children.length > 0
  }

  api.canvasRect = function () {
    var c = document.querySelector('canvas')
    if (!c) return null
    var r = c.getBoundingClientRect()
    return { x: r.x, y: r.y, width: r.width, height: r.height }
  }

  // 世界坐标 → 页面 client 坐标（Cocos 2.x / 3.x 公式不同）
  api.nodeToClient = function (node) {
    var rect = api.canvasRect()
    if (!rect || !node) return null
    var e = engine()
    var wp
    try {
      if (e === 3) {
        var p = node.getWorldPosition ? node.getWorldPosition() : node.worldPosition
        wp = { x: p.x, y: p.y }
        var view = cc.view
        var sc = view && view.getScale ? view.getScale() : { x: 1, y: 1 }
        return {
          x: rect.x + (wp.x / (view._designResolutionWidth || 1280)) * rect.width * (sc.x || 1),
          y: rect.y + rect.height - (wp.y / (view._designResolutionHeight || 720)) * rect.height * (sc.y || 1)
        }
      }
      wp = node.convertToWorldSpaceAR ? node.convertToWorldSpaceAR(cc.Vec2.ZERO) : { x: 0, y: 0 }
      var size = cc.director.getWinSize ? cc.director.getWinSize() : { width: 1280, height: 720 }
      return {
        x: rect.x + (wp.x / size.width) * rect.width,
        y: rect.y + rect.height - (wp.y / size.height) * rect.height
      }
    } catch (err) {
      return null
    }
  }

  api.getTree = function (depth) {
    depth = depth || 4
    var e = engine()
    if (!e) return []
    var scene = cc.director.getScene && cc.director.getScene()
    if (!scene) return []
    var out = []
    function walk(node, path, level) {
      if (!node || level > depth) return
      var rect = api.nodeToClient(node)
      var comp = node.getComponent && (node.getComponent(cc.Label) || node.getComponent('cc.Label'))
      out.push({
        path: path,
        name: node.name,
        active: node.active !== false,
        components: node._components ? node._components.map(function (c) { return c.constructor && c.constructor.name }).filter(Boolean) : [],
        text: comp && comp.string ? comp.string : undefined,
        x: rect ? rect.x : undefined,
        y: rect ? rect.y : undefined
      })
      var children = node.children || []
      for (var i = 0; i < children.length; i++) {
        walk(children[i], path + '/' + children[i].name, level + 1)
      }
    }
    walk(scene, scene.name || 'Scene', 0)
    return out
  }

  api.findNode = function (path) {
    var nodes = api.getTree(10)
    for (var i = 0; i < nodes.length; i++) {
      if (nodes[i].path === path) return nodes[i]
    }
    return null
  }

  // FPS 采样：自挂 rAF 计数器，输出最近 N 次采样
  // 注意：这里必须显式加分号，且 IIFE 前置分号。否则 "api.fps = []" 与下一行
  // "(function...)" 会被 ASI 解析为 "api.fps = [](function...)()"，抛出
  // "[] is not a function"，导致整个 IIFE 中断、window.__GAME_TEST__ 无法挂载。
  api.fps = [];
  ;(function loop() {
    var last = performance.now()
    var frames = 0
    function tick() {
      frames++
      var now = performance.now()
      if (now - last >= 1000) {
        api.fps.push(Math.round((frames * 1000) / (now - last)))
        if (api.fps.length > 120) api.fps.shift()
        frames = 0
        last = now
      }
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })()

  window.__GAME_TEST__ = api
})();
`

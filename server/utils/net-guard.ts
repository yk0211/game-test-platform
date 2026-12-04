/**
 * 网络守卫注入脚本源码（随 context.addInitScript 注入到每个 frame）。
 *
 * 背景：CDP 的 Network.emulateNetworkConditions({offline:true}) 只拦截
 * 新发起的 HTTP/WS 握手，对页面里**已经建立**的 WebSocket 长连接不会立即断开。
 * 游戏普遍用 WS 收服务器推送，所以表现为“点了断线还能收到消息”。
 *
 * 做法：包装 window.WebSocket，记录所有实例；
 * - offline()：关闭全部存活连接，并阻止之后新建的连接（新建后立刻关）
 * - online()：解除阻止，让游戏自身的重连逻辑恢复通信
 * 用 Proxy 保留 WebSocket 的静态常量与 instanceof 行为，对业务代码透明。
 */
export const NET_GUARD_SOURCE = /* js */ `
(function () {
  if (window.__GT_NET_GUARD__) return
  window.__GT_NET_GUARD__ = true

  var Native = window.WebSocket
  var sockets = []
  var blocked = false

  function track(ws) {
    sockets.push(ws)
    ws.addEventListener('close', function () {
      var i = sockets.indexOf(ws)
      if (i >= 0) sockets.splice(i, 1)
    })
    return ws
  }

  // 新建连接时若处于断线态：注册 open 后立刻关闭，覆盖 CONNECTING 状态
  // 直接 close() 会抛 INVALID_STATE_ERR 的情况。
  function forceClose(ws) {
    ws.addEventListener('open', function () {
      try { ws.close(1000, 'network offline') } catch (e) {}
    })
    try { ws.close(1000, 'network offline') } catch (e) {}
  }

  window.WebSocket = new Proxy(Native, {
    construct: function (Target, args) {
      var ws = track(Reflect.construct(Target, args))
      if (blocked) forceClose(ws)
      return ws
    }
  })

  window.__GT_NET__ = {
    /** 关闭全部存活连接并阻止新建，返回实际关闭的连接数 */
    offline: function () {
      blocked = true
      var n = 0
      sockets.slice().forEach(function (ws) {
        if (ws.readyState === 0 || ws.readyState === 1) {
          forceClose(ws)
          n++
        }
      })
      return n
    },
    online: function () { blocked = false },
    isBlocked: function () { return blocked }
  }
})()
`

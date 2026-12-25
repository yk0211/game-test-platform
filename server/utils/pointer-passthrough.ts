/**
 * 活动页交互兼容注入脚本（装饰层穿透 + 触摸点击纠偏）。
 *
 * 背景：Cocos WebView 内嵌的 H5 活动页在「多层 iframe + transform: scale()」下，
 * 由 CDP touch 合成的 click 坐标会少算一层 iframe 偏移（实测约 204px = 游戏 iframe
 * 主视口 y 偏移 117px ÷ scale 0.5729），导致 touchend 落点正确、但浏览器合成的 click
 * 整体上移而点空按钮：关闭 X 的 click handler 从不触发、宿主收不到 activity_guidance，
 * 表现为「画面看得到按钮却点不动」。此外活动页的 lottie 光效/引导手指 <svg> 没有
 * pointer-events:none，会盖在按钮上方吞掉触摸。
 *
 * 处理：
 * 1. 白名单把纯装饰性 lottie 容器及其后代设为 pointer-events:none；
 * 2. 在 touchend 捕获阶段，用 changedTouches 的正确坐标 elementFromPoint 找真实命中元素，
 *    若命中可交互按钮则直接对该元素派发 click 并 preventDefault 抑制错位的合成 click，
 *    保证每个手势恰好触发一次（不依赖浏览器在嵌套缩放 iframe 下的 click 坐标合成）。
 *
 * 白名单避免误伤：.turntable_m_btn / .event-area / .close-prize / .play-btn /
 * .van-popup / .van-overlay 等可交互元素不在装饰层名单内；点击纠偏只作用于真实命中按钮。
 *
 * 通过 context.addInitScript 注入，每个 frame（含动态创建的跨域活动 iframe）都会执行；
 * document_start 时 head 可能未就绪，失败则等 DOMContentLoaded 补挂。
 */
export const POINTER_PASSTHROUGH_SOURCE = `(() => {
  try {
    // 1) 装饰层穿透：只穿透装饰性 lottie 容器；这些 ID 来自活动页模板，不涉及按钮/弹窗
    const sel = '#largeAperture,#shine,#centerBurst,#sectorCircle,#exteriorLighting,#finger,#standby';
    const all = sel + ',' + sel.split(',').map(s => s + ' *').join(',');
    const css = all + '{pointer-events:none!important}';
    const add = () => {
      if (document.getElementById('__gt_decor_passthrough')) return true;
      const root = document.head || document.documentElement;
      if (!root) return false;
      const st = document.createElement('style');
      st.id = '__gt_decor_passthrough';
      st.textContent = css;
      root.appendChild(st);
      return true;
    };
    if (!add()) document.addEventListener('DOMContentLoaded', add, { once: true });

    // 2) 触摸点击纠偏：活动页可交互按钮白名单（关闭 X / 抽奖 / 奖励按钮）
    const clickable = 'section.close,.close,.close-prize,.play-btn,.turntable_m_btn,.event-area,.turntable_m_close,button,a,[role="button"]';
    let installed = false;
    const install = () => {
      if (installed) return;
      installed = true;
      window.addEventListener('touchend', (e) => {
        // 只在活动页 frame 生效，避免影响宿主 App / 主站的正常按钮行为
        if (!document.querySelector('.turntable_m, main.turntable')) return;
        const t = e.changedTouches && e.changedTouches[0];
        if (!t) return;
        // 用 touchend 的正确坐标找真实落点，避免依赖被浏览器错位的合成 click
        let hit = document.elementFromPoint(t.clientX, t.clientY);
        if (!hit || !(hit.closest && hit.closest(clickable))) hit = e.target;
        if (!hit || !hit.closest || !hit.closest(clickable)) return;
        // 抑制浏览器随后合成的（坐标错位的）click，改由这里对真实命中元素派发一次
        e.preventDefault();
        hit.click();
      }, { capture: true, passive: false });
    };
    install();
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', install, { once: true });
  } catch (e) {}
})();`

// 两步式登录脚本（TS 函数体，形参 args，可 await，须 return { ok, data?, error? }）。
// 由同级 login.yaml 通过 scriptFile 引用；加载器用 typescript 擦除类型，改本文件热加载无需重启。
//
// 结构：CONFIG 常量 → 类型 → DOM 工具 → 诊断 → 输入/点击 → 流程步骤 → 主流程。
// 每个步骤独立捕获错误，失败立即返回并标注步骤名，不执行后续步骤。

// ---------------------------------------------------------------- 配置
const CONFIG = {
  stepTimeout: Number((args as LoginArgs).stepTimeout) || 15000,
  pollMs: 150,
  pauseMs: 500,
  maxWaitRounds: Math.ceil(15000 / 150),
  codeWaitRounds: 134,    // 点 Continue 后等验证码页（20s，并发时 OTP 请求可能较慢）
  codeEnterRounds: 40,    // 确认未提交时回退按 Enter 后再等（6s）
  loginConfirmRounds: 60, // 点 Log In 后确认登录态（9s）
  loginConfirmMinRounds: 20,
  labels: {
    register: 'Login/Register',
    email: 'Email/Mobile',
    continue: 'Continue',
    code: 'Verification code',
    login: 'Log In',
  },
} as const

// ---------------------------------------------------------------- 类型
type LoginArgs = { account: string; code: string; stepTimeout?: number | string }
type ActionResult = { ok: boolean; data?: unknown; error?: string }
type Element = {
  tagName: string
  textContent?: string | null
  value?: string | null
  validationMessage?: string
  getAttribute(name: string): string | null
  focus(): void
  blur(): void
  select?(): void
  click(): void
  dispatchEvent(evt: Event): boolean
}
type Locator = () => Element | null

const { account, code } = args as LoginArgs

// ---------------------------------------------------------------- DOM 工具
function norm(value: unknown): string {
  return String(value == null ? '' : value).trim().toLowerCase()
}
function matched(value: unknown, target: string): boolean {
  const v = norm(value)
  return !!v && (v === target || v.indexOf(target) >= 0 || target.indexOf(v) >= 0)
}
const ATTR_KEYS = ['name', 'aria-label', 'placeholder', 'id', 'data-name', 'data-testid', 'title'] as const
function attrs(el: Element): Array<string | null> {
  return ATTR_KEYS.map(k => el.getAttribute(k))
}
function query(selector: string): Element[] {
  return Array.from(document.querySelectorAll(selector)) as unknown as Element[]
}
function findByLabel(nodes: Element[], target: string, includeText: boolean): Element | null {
  // 精确优先，其次包含匹配
  const exactReason = (el: Element) =>
    attrs(el).some(a => norm(a) === target) ||
    (includeText && (norm(el.textContent) === target || norm(el.value) === target))
  const looseReason = (el: Element) =>
    attrs(el).some(a => matched(a, target)) ||
    (includeText && (matched(el.textContent, target) || matched(el.value, target)))
  return nodes.find(exactReason) || nodes.find(looseReason) || null
}
function findButton(label: string): Element | null {
  return findByLabel(
    query('button, a, [role="button"], input[type="button"], input[type="submit"]'),
    norm(label), true,
  )
}
function findInput(label: string): Element | null {
  return findByLabel(query('input, textarea, [contenteditable="true"]'), norm(label), false)
}
function selectorOf(el: Element): string {
  const id = el.getAttribute('id')
  if (id) return '#' + CSS.escape(id)
  for (const key of ['placeholder', 'name', 'aria-label'] as const) {
    const v = el.getAttribute(key)
    if (v) return `${el.tagName.toLowerCase()}[${key}="${v.replace(/"/g, '\\"')}"]`
  }
  return el.tagName.toLowerCase()
}
function sleep(ms: number): Promise<void> {
  return new Promise(r => setTimeout(r, ms))
}

// ---------------------------------------------------------------- 诊断
function dumpInputs(): string {
  return query('input, textarea, button, [role="button"]')
    .slice(0, 25).map(el => {
      const txt = norm(el.textContent) ? `[${norm(el.textContent).slice(0, 20)}]` : ''
      return `${el.tagName.toLowerCase()}{${attrs(el).filter(Boolean).join(',')}${txt}}`
    }).join(' | ')
}
function pageText(): string {
  try {
    const t = (document.body ? document.body.innerText || '' : '').replace(/\s+/g, ' ')
    const m = t.match(/.{0,80}(valid|invalid|error|required|phone|mobile|otp|code).{0,120}/i)
    return (m ? `[命中] ${m[0]} || ` : '') + t.slice(0, 400)
  } catch { return '' }
}
function inputDiag(el: Element | null): string {
  if (!el) return 'no-input'
  let v = '', msg = ''
  try { v = String(el.value ?? '') } catch { /* 忽略不可读元素 */ }
  try { msg = el.validationMessage || '' } catch { /* 忽略无校验元素 */ }
  return `value=${JSON.stringify(v)}${msg ? ` validity=${msg}` : ''}`
}
function countryDiag(): string {
  const nodes = query('select, [role="combobox"], [data-country], [aria-label*="ountry"], [placeholder*="ountry"]')
    .slice(0, 10).map(el => `${el.tagName.toLowerCase()}{${attrs(el).filter(Boolean).join(',')}=${el.value || ''}}`)
  return nodes.length ? nodes.join(' | ') : 'no-country-select'
}

// ---------------------------------------------------------------- 输入 / 点击
async function waitFor(locator: Locator, label: string): Promise<Element> {
  const start = Date.now()
  for (;;) {
    const el = locator()
    if (el) return el
    if (Date.now() - start > CONFIG.stepTimeout) {
      throw new Error(`等待元素超时：${label}；元素：${dumpInputs()}；页面文本：${pageText()}`)
    }
    await sleep(CONFIG.pollMs)
  }
}
async function waitUntil(locator: Locator, rounds: number): Promise<Element | null> {
  for (let i = 0; i < rounds; i++) {
    const el = locator()
    if (el) return el
    await sleep(CONFIG.pollMs)
  }
  return null
}
function fireInput(el: Element, data: string): void {
  let evt: Event
  try {
    evt = new InputEvent('input', { bubbles: true, data, inputType: data ? 'insertText' : 'insertReplacementText' })
  } catch {
    evt = new Event('input', { bubbles: true })
  }
  el.dispatchEvent(evt)
}
async function fill(el: Element, value: string): Promise<void> {
  const str = String(value ?? '')
  // 首选 Playwright 原生输入（真实事件，React 受控组件可靠）
  if (typeof (window as any).__gtFill === 'function') {
    if (await (window as any).__gtFill(selectorOf(el), str)) return
  }
  // 回退：execCommand 原生插入
  el.focus()
  let done = false
  try {
    if (typeof el.select === 'function') el.select()
    done = document.execCommand('insertText', false, str)
  } catch { done = false }
  if (!done || String(el.value) !== str) {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')
    const setValue = (v: string) => {
      if (setter && setter.set) setter.set.call(el, v)
      else el.value = v
    }
    setValue('')
    fireInput(el, '')
    for (let i = 0; i < str.length; i++) {
      setValue(str.slice(0, i + 1))
      fireInput(el, str.charAt(i))
    }
  }
  el.dispatchEvent(new Event('change', { bubbles: true }))
  try { el.blur() } catch { /* 忽略不可失焦元素 */ }
}
function click(el: Element | null, label: string): void {
  if (!el) throw new Error(`未找到按钮：${label}`)
  el.click()
}
async function pressNative(el: Element, key: string): Promise<void> {
  if (typeof (window as any).__gtPress === 'function') {
    await (window as any).__gtPress(selectorOf(el), key)
  }
}
function fail(step: string, err: unknown): ActionResult {
  const message = err && (err as Error).message ? (err as Error).message : String(err)
  return { ok: false, error: `步骤「${step}」失败：${message}` }
}

// ---------------------------------------------------------------- 流程步骤
async function openRegister(): Promise<void> {
  const label = CONFIG.labels.register
  click(await waitFor(() => findButton(label), `${label} 按钮`), `${label} 按钮`)
  await sleep(CONFIG.pauseMs)
}

let filledDiag = 'n/a'
async function submitAccount(): Promise<void> {
  const email = await waitFor(() => findInput(CONFIG.labels.email), `${CONFIG.labels.email} 输入框`)
  await fill(email, account)
  filledDiag = `${inputDiag(email)}；国家=${countryDiag()}`
  const cont = CONFIG.labels.continue
  click(await waitFor(() => findButton(cont), `${cont} 按钮`), `${cont} 按钮`)
  await sleep(CONFIG.pauseMs)
}

/** Continue 是否处于提交中（文本出现 ...、aria-busy、disabled）——此时不能再点/按 Enter */
function isSubmitting(btn: Element | null): boolean {
  if (!btn) return false
  const text = norm(btn.textContent || btn.value || '')
  return /\.\.\.|…|loading|submitting|pending/.test(text)
    || norm(btn.getAttribute('aria-busy')) === 'true'
    || (btn as any).disabled === true
}
async function waitCodeScreen(): Promise<Element> {
  // 等待验证码页；期间按钮 loading 说明请求已发出，继续耐心等，绝不重复提交
  const el = await waitUntil(() => findInput(CONFIG.labels.code), CONFIG.codeWaitRounds)
  if (el) return el

  const btn = findButton(CONFIG.labels.continue)
  if (isSubmitting(btn)) {
    throw new Error(
      `提交 Continue 后一直处于 loading，未进入验证码界面（${CONFIG.codeWaitRounds * CONFIG.pollMs / 1000}s）；` +
      `账号=${account}；当前页面文本：${pageText()}`,
    )
  }
  // 20s 后仍未进入且按钮不在 loading：才回退按一次 Enter 提交
  const email = findInput(CONFIG.labels.email)
  if (email) await pressNative(email, 'Enter')
  const codeEl = await waitUntil(() => findInput(CONFIG.labels.code), CONFIG.codeEnterRounds)
  if (!codeEl) {
    throw new Error(
      `提交 Continue 后未进入验证码界面（按钮+Enter 均失败）；账号=${account}；` +
      `填入后=${filledDiag}；当前页面文本：${pageText()}；元素：${dumpInputs()}`,
    )
  }
  return codeEl
}

function loginState(): { formGone: boolean; signed: boolean } {
  return {
    formGone: !findInput(CONFIG.labels.code) && !findButton(CONFIG.labels.login),
    signed: !!findButton('Log Out') || !!findButton('Logout') || /logout|sign\s*out|我的|账户/i.test(pageText()),
  }
}
async function submitCode(codeInput: Element): Promise<void> {
  await fill(codeInput, code)
  const label = CONFIG.labels.login
  click(await waitFor(() => findButton(label), `${label} 按钮`), `${label} 按钮`)
  // 等表单消失；出现登录态立即通过，或等若干轮后仅凭表单消失也通过（与原逻辑一致）
  for (let i = 0; i < CONFIG.loginConfirmRounds; i++) {
    const s = loginState()
    if (s.formGone && (s.signed || i >= CONFIG.loginConfirmMinRounds)) return
    await sleep(CONFIG.pollMs)
  }
  throw new Error(`点击 Log In 后未确认登录完成（表单未消失也未出现登录态）；页面文本：${pageText()}`)
}

// ---------------------------------------------------------------- 主流程
let codeInput: Element | null = null
const steps: Array<{ name: string; run: () => Promise<void> }> = [
  { name: `点击 ${CONFIG.labels.register}`, run: openRegister },
  { name: `填写账号并点击 ${CONFIG.labels.continue}`, run: submitAccount },
  { name: '进入验证码界面', run: async () => { codeInput = await waitCodeScreen() } },
  { name: `填写验证码并点击 ${CONFIG.labels.login}`, run: async () => {
      if (!codeInput) throw new Error('验证码输入框尚未就绪')
      await submitCode(codeInput)
    } },
]
for (const step of steps) {
  try { await step.run() } catch (err) { return fail(step.name, err) }
}
return { ok: true, data: { account, code } }

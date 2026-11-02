'use strict'

const { sleep, clamp, randInt } = require('./util')
const { log } = require('./log')
const { settings } = require('./settings')
const pacing = require('./pacing')

/**
 * Bridge to the game page.
 *
 * poi shows the game either inside a `<webview>` in its own window or in a
 * separate BrowserWindow; both cases give us an Electron webContents, which is
 * enough to measure the play area and to inject real mouse/keyboard input.
 *
 * Coordinates used everywhere else in this plugin are "game coordinates" in the
 * classic 1200x720 KanColle space.  They are converted to viewport pixels right
 * before the click using the measured play area, so zooming/resizing poi does
 * not change recorded macros.
 */

const GAME_WIDTH = 1200
const GAME_HEIGHT = 720

let remoteModule
let lastError = null
let lastErrorAt = 0

function getRemote() {
  if (remoteModule) return remoteModule
  try {
    // eslint-disable-next-line global-require
    remoteModule = require('@electron/remote')
  } catch (err) {
    log.error(`无法加载 @electron/remote：${err && err.message}`)
    remoteModule = null
  }
  return remoteModule
}

function noteError(message) {
  const now = Date.now()
  // avoid spamming the log every second when the game is simply not open
  if (message !== lastError || now - lastErrorAt > 60000) {
    lastError = message
    lastErrorAt = now
    log.warn(message)
  }
}

function isGameUrl(url) {
  return /dmm\.com|kancolle|kcs2|osapi|\/kcsapi/i.test(String(url || ''))
}

/** Resolve the webContents that renders the game, or null. */
function getGameWebContents() {
  if (typeof document === 'undefined') return null
  const remote = getRemote()
  if (!remote) return null

  // 1) embedded <webview> (default poi layout)
  try {
    const webviews = Array.from(document.querySelectorAll('webview'))
    for (const webview of webviews) {
      let id = null
      try {
        id = typeof webview.getWebContentsId === 'function' ? webview.getWebContentsId() : null
      } catch (_) {
        id = null
      }
      if (!id) continue
      const contents = remote.webContents.fromId(id)
      if (contents && !contents.isDestroyed()) return contents
    }
  } catch (err) {
    noteError(`查找 webview 失败：${err && err.message}`)
  }

  // 2) separate game window (poi "window mode")
  try {
    const { BrowserWindow } = remote
    for (const win of BrowserWindow.getAllWindows()) {
      const contents = win.webContents
      if (!contents || contents.isDestroyed()) continue
      let url = ''
      try {
        url = contents.getURL()
      } catch (_) {
        url = ''
      }
      if (isGameUrl(url)) return contents
    }
  } catch (err) {
    noteError(`查找游戏窗口失败：${err && err.message}`)
  }

  return null
}

/**
 * Ask the page where the playable area is.
 * Returns `{ x, y, width, height, vw, vh, kind }` in CSS pixels of the page.
 */
async function measure(contents) {
  const wc = contents || getGameWebContents()
  if (!wc) return null
  const script = `(() => {
    const vw = window.innerWidth, vh = window.innerHeight
    const big = (r) => r && r.width > 320 && r.height > 240
    let best = null
    const consider = (el, kind) => {
      try {
        const r = el.getBoundingClientRect()
        if (!big(r)) return
        const area = r.width * r.height
        if (!best || area > best.area) {
          best = { x: r.left, y: r.top, width: r.width, height: r.height, kind, area, src: el.src || '' }
        }
      } catch (e) {}
    }
    document.querySelectorAll('iframe').forEach(el => consider(el, 'iframe'))
    document.querySelectorAll('canvas').forEach(el => consider(el, 'canvas'))
    if (!best) best = { x: 0, y: 0, width: vw, height: vh, kind: 'viewport', area: vw * vh }
    delete best.area
    return JSON.stringify({ rect: best, vw, vh })
  })()`
  try {
    const raw = await wc.executeJavaScript(script, true)
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw
    if (!parsed || !parsed.rect) return null
    return { ...parsed.rect, vw: parsed.vw, vh: parsed.vh }
  } catch (err) {
    noteError(`测量游戏区域失败：${err && err.message}`)
    return null
  }
}

/**
 * Ratio between screenshot pixels and the page's CSS pixels.
 *
 * poi renders the game with a zoom factor so the CSS viewport is 1200x720 while
 * the widget (and therefore `capturePage()` and `sendInputEvent`) works in a
 * smaller device space — measured at 800x480 on a default install.  Everything
 * that mixes screenshots with clicks has to go through this scale or it is off
 * by the zoom factor.
 */
let scaleCache = { at: 0, sx: 1, sy: 1, vw: 0, vh: 0 }

async function frameScale(contents) {
  const wc = contents || getGameWebContents()
  if (!wc) return { sx: 1, sy: 1, vw: GAME_WIDTH, vh: GAME_HEIGHT }
  const now = Date.now()
  if (scaleCache.sx && now - scaleCache.at < 10000) return scaleCache
  try {
    const viewport = await wc.executeJavaScript('JSON.stringify({ vw: innerWidth, vh: innerHeight })', true)
    const { vw, vh } = typeof viewport === 'string' ? JSON.parse(viewport) : viewport
    const image = await wc.capturePage()
    const size = image.getSize()
    if (vw > 0 && vh > 0 && size.width > 0) {
      scaleCache = { at: now, sx: size.width / vw, sy: size.height / vh, vw, vh }
    }
  } catch (err) {
    noteError(`测量缩放失败：${err && err.message}`)
  }
  return scaleCache
}

/** Map game coordinates (1200x720 CSS space) into viewport pixels. */
function toViewport(gx, gy, rect, scale) {
  const coords = settings.get().coords || {}
  const userScale = clamp(coords.scale || 1, 0.2, 5)
  const offsetX = Number(coords.offsetX) || 0
  const offsetY = Number(coords.offsetY) || 0
  const width = rect && rect.width ? rect.width : GAME_WIDTH
  const height = rect && rect.height ? rect.height : GAME_HEIGHT
  const baseX = rect ? rect.x : 0
  const baseY = rect ? rect.y : 0
  const cssX = baseX + (clamp(gx, 0, GAME_WIDTH) / GAME_WIDTH) * width * userScale + offsetX
  const cssY = baseY + (clamp(gy, 0, GAME_HEIGHT) / GAME_HEIGHT) * height * userScale + offsetY
  // convert CSS pixels into the widget space used by capturePage/sendInputEvent
  const sx = scale && scale.sx ? scale.sx : 1
  const sy = scale && scale.sy ? scale.sy : 1
  return { x: Math.round(cssX * sx), y: Math.round(cssY * sy), cssX, cssY }
}

/** True when the plugin can actually drive the game right now. */
async function status() {
  const wc = getGameWebContents()
  if (!wc) {
    return { ok: false, reason: '没有找到游戏页面（poi 是否已经打开游戏？）' }
  }
  let url = ''
  try {
    url = wc.getURL()
  } catch (_) {
    url = ''
  }
  const rect = await measure(wc)
  return { ok: Boolean(rect), reason: rect ? '' : '无法测量游戏区域', url, rect }
}

/**
 * Last known cursor position in widget pixels.
 *
 * Tracked so consecutive clicks can be connected by a movement path instead of
 * teleporting.  The game page *can* see every `mousemove` (it has to, for hover
 * effects), so a single jump from A to B is a distinguishable pattern.
 */
let cursor = { x: null, y: null }

/**
 * Move the cursor to `to` along a slightly curved path.
 *
 * A real hand produces a stream of intermediate points with easing; one
 * `mouseMove` followed by a click does not.  The path is a quadratic bezier with
 * a random control point, sampled with smoothstep easing and jittered timing.
 */
async function glideMouse(wc, to) {
  const from =
    cursor.x === null
      ? { x: Math.round(to.x * 0.5), y: Math.round(to.y * 0.5) }
      : { x: cursor.x, y: cursor.y }
  const dx = to.x - from.x
  const dy = to.y - from.y
  const distance = Math.hypot(dx, dy)
  if (distance < 6) {
    wc.sendInputEvent({ type: 'mouseMove', x: to.x, y: to.y })
    cursor = { x: to.x, y: to.y }
    return 1
  }

  const steps = Math.max(5, Math.min(22, Math.round(distance / 38)))
  const ctrl = {
    x: (from.x + to.x) / 2 + (Math.random() * 2 - 1) * Math.min(70, distance * 0.3),
    y: (from.y + to.y) / 2 + (Math.random() * 2 - 1) * Math.min(50, distance * 0.25),
  }
  for (let i = 1; i <= steps; i += 1) {
    const t = i / steps
    const e = t * t * (3 - 2 * t) // smoothstep: slow start, fast middle, slow end
    const x = (1 - e) * (1 - e) * from.x + 2 * (1 - e) * e * ctrl.x + e * e * to.x
    const y = (1 - e) * (1 - e) * from.y + 2 * (1 - e) * e * ctrl.y + e * e * to.y
    wc.sendInputEvent({ type: 'mouseMove', x: Math.round(x), y: Math.round(y) })
    // eslint-disable-next-line no-await-in-loop
    await sleep(randInt(6, 18))
  }
  cursor = { x: to.x, y: to.y }
  return steps
}
/**
 * Click at game coordinates.
 *
 * Delegates to `clickGameDirect`, which derives the viewport from a screenshot
 * instead of `measure()`: on the DMM webview `executeJavaScript` can hang, and a
 * hung click is worse than a slightly less precise one.
 *
 * The aim offset used to be applied here, which meant clicks made through this entry
 * point and clicks made straight through `clickGameDirect` behaved differently.  It now
 * lives in `clickGameDirect` only, so every click is aimed the same way.
 */
async function clickGame(gx, gy, options = {}) {
  return clickGameDirect(gx, gy, options)
}

/**
 * May we touch the game right now?
 *
 * This is the single choke point for every real input event.  The engine checks
 * the master switch too, but relying on that alone is not enough: the expedition
 * flow, the anchor layer and the panel's test button all reach the input
 * functions directly, and any one of them could be triggered while the switch is
 * off.  Checking here means "off" really means nothing moves.
 *
 * @returns {{ok: boolean, reason?: string}}
 */
/**
 * Emergency stop.
 *
 * Unlike the master switch, this cannot be overridden: it exists so the player can stop
 * *everything* the instant something goes wrong, including a flow they started by hand
 * and including clicks already in flight.  Every input primitive checks it.
 */
let emergencyStopped = false

function emergencyStop() {
  emergencyStopped = true
  return { ok: true, stopped: true }
}

function resumeFromEmergency() {
  emergencyStopped = false
  return { ok: true, stopped: false }
}

function isEmergencyStopped() {
  return emergencyStopped
}

/**
 * Abort the current flow if the emergency stop is engaged.
 *
 * Flows call this between steps (right after each wait), so pressing the button stops a
 * run within one step instead of letting it finish a whole fleet or expedition cycle.
 * It throws on purpose: every flow wraps its body in try/finally to release its lock, so
 * the error unwinds cleanly instead of being swallowed.
 */
function assertNotStopped() {
  if (emergencyStopped) {
    const err = new Error('紧急停止')
    err.emergency = true
    throw err
  }
}

/**
 * Is input allowed right now?
 *
 * Two gates, in this order:
 *   1. the emergency stop — absolute, not overridable by `manual`
 *   2. the master switch — governs automatic behaviour; `manual` bypasses it
 *
 * @returns {{ok: boolean, reason?: string}}
 */
function inputAllowed(options = {}) {
  if (emergencyStopped) return { ok: false, reason: '紧急停止中' }
  const cfg = settings.get()
  if (!cfg.master && !options.manual) return { ok: false, reason: '总开关已关闭' }
  return { ok: true }
}

/** Throw unless input is allowed; used by the event senders. */
function assertInputAllowed(options = {}) {
  const check = inputAllowed(options)
  if (!check.ok) throw new Error(check.reason)
  return check
}

/**
 * Reload the game, the way poi's 重新载入游戏 menu entry does.
 *
 * poi has three different operations behind those two buttons, and they are not interchangeable
 * (read out of poi's own `views/services/utils.js`):
 *
 *   刷新游戏页面        webview.getWebContents().reload()
 *   刷新游戏页面（清缓存）  webview.reloadIgnoringCache()
 *   重新载入游戏        executeJavaScript: htmlWrap.contentWindow.location.reload()
 *
 * The third one is what the player asked for, and it is a different thing: it reloads the *game canvas
 * iframe* rather than the outer page.  Reloading the outer webContents tears down the whole poi view —
 * the game, the plugin panes, everything — and that is why it looked like "just a normal page refresh"
 * rather than the menu entry the player meant.
 *
 * The iframe lookup mirrors poi's own code (`game_frame` when the client is embedded, otherwise the
 * document itself), so this keeps working whichever way poi is hosting the game.
 *
 * The client restarts either way and the player has to log in again, which the farming flow does itself.
 *
 * @returns {Promise<{ok: boolean, id?: number, reason?: string}>}
 */
async function reloadGame() {
  const wc = getGameWebContents()
  if (!wc) return { ok: false, reason: '找不到游戏页面' }
  if (isEmergencyStopped()) return { ok: false, reason: '已紧急停止' }
  try {
    await wc.executeJavaScript(`
      var doc;
      if (document.getElementById('game_frame')) {
        doc = document.getElementById('game_frame').contentDocument;
      } else {
        doc = document;
      }
      var game = doc.getElementById('htmlWrap');
      if (game) {
        game.contentWindow.location.reload();
      }
    `)
    return { ok: true, id: wc.id }
  } catch (err) {
    return { ok: false, reason: `重新载入游戏失败：${err.message}` }
  }
}

/**
 * Click at game coordinates without asking the page for its layout.
 *
 * `measure()` needs `executeJavaScript`, which can hang on the DMM game webview
 * (cross-process, nested iframes).  `capturePage()` always works and reports the
 * exact viewport size, and because the game scales to fill that viewport the
 * mapping is a plain proportional one.
 */
async function gameViewportSize(wc) {
  const contents = wc || getGameWebContents()
  if (!contents) throw new Error('没有找到游戏页面')
  const image = await contents.capturePage()
  const size = image.getSize()
  return { width: size.width, height: size.height }
}

/**
 * Click audit trail.
 *
 * Every physical click is recorded with its origin (caller stack), because the
 * question "why did the game receive two clicks on 出撃" can only be answered by
 * seeing who sent them.  The buffer is readable from the panel and the log.
 */
const CLICK_LOG_LIMIT = 120
const clickLog = []

function recordClick(entry) {
  clickLog.push(entry)
  if (clickLog.length > CLICK_LOG_LIMIT) clickLog.splice(0, clickLog.length - CLICK_LOG_LIMIT)
  return entry
}

/** Recent clicks, newest last. */
function recentClicks(limit = 40) {
  return clickLog.slice(-limit)
}

function clearClickLog() {
  clickLog.length = 0
}

/** Human readable caller chain, skipping bridge internals. */
function callerChain(depth = 4) {
  const stack = String(new Error().stack || '')
    .split('\n')
    .slice(2)
    .map(line => {
      const hit = /(?:at\s+)?(?:.*?\()?([^()\s]+:\d+:\d+)\)?$/.exec(line.trim())
      return hit ? hit[1] : line.trim()
    })
    .filter(line => line && !/bridge\.js|node:internal/.test(line))
    .map(line => line.replace(/^.*poi-plugin-kan-auto[\\/]/, ''))
  return stack.slice(0, depth)
}

/**
 * Last click, for debouncing.
 *
 * Two clicks on the same spot within a few hundred milliseconds read as a double
 * click to the game, which can open a menu and immediately close it again.  The
 * flow never intends that, so repeats are dropped.
 */
let lastClick = { x: -1, y: -1, at: 0 }
const CLICK_DEBOUNCE_MS = 350

async function clickGameDirect(gx, gy, options = {}) {
  assertInputAllowed(options)
  const now = Date.now()
  const at = `(${Math.round(gx)}, ${Math.round(gy)})`
  const sameSpot =
    Math.abs(gx - lastClick.x) < 6 && Math.abs(gy - lastClick.y) < 6 && now - lastClick.at < CLICK_DEBOUNCE_MS
  if (sameSpot && !options.force) {
    log.warn(`忽略重复点击 ${at}：距上次 ${now - lastClick.at}ms 来源=${(options.source || '未知')}`)
    recordClick({ at: now, x: Math.round(gx), y: Math.round(gy), skipped: true, source: options.source || '未知', callers: callerChain() })
    return { x: Math.round(gx), y: Math.round(gy), skipped: true }
  }
  // The repeat guard compares the *asked for* points, and the aim offset is applied
  // afterwards.  Jittering first would make two presses of the same button look like two
  // different places and quietly defeat the guard.
  lastClick = { x: gx, y: gy, at: now }

  // Aim inside the control instead of at its exact centre: centre-biased, ±5 game pixels
  // by default.  `jitter: 0` opts a click out (used where the exact pixel matters).
  let aimX = gx
  let aimY = gy
  if (options.jitter !== 0) {
    const aimed = pacing.aim(gx, gy, options.jitter)
    aimX = aimed.gx
    aimY = aimed.gy
  }
  recordClick({ at: now, x: Math.round(aimX), y: Math.round(aimY), source: options.source || '未知', callers: callerChain() })
  log.debug(`点击 ${at} 来源=${options.source || '未知'}`)
  const wc = getGameWebContents()
  if (!wc) throw new Error('没有找到游戏页面')
  const view = await gameViewportSize(wc)
  const x = Math.round((Number(aimX) / GAME_WIDTH) * view.width)
  const y = Math.round((Number(aimY) / GAME_HEIGHT) * view.height)
  try {
    wc.focus()
  } catch (_) {
    /* best effort */
  }
  const safety = settings.get().safety || {}
  if (safety.humanMove !== false) {
    await glideMouse(wc, { x, y })
  } else {
    wc.sendInputEvent({ type: 'mouseMove', x, y })
    cursor = { x, y }
  }
  await sleep(randInt(30, 90))
  wc.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 })
  await sleep(options.holdMs || randInt(50, 90))
  wc.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 })
  return { x, y, view }
}

/**
 * Scroll at a game-space point.
 *
 * Lists in KanColle (the expedition list, the ship roster) scroll with the wheel,
 * so scrolling needs no draggable scrollbar and therefore no calibrated anchor —
 * only a point inside the list.
 */
/**
 * Move the pointer somewhere harmless without clicking.
 *
 * Needed after returning to the port: the click that pressed 「母港」 leaves the
 * cursor on the button, and KanColle highlights whatever the pointer rests on.  A
 * highlighted neighbour made the 出撃 template stop matching, so the next flow
 * decided it was not on the port and stalled.
 */
async function hoverAway(options = {}) {
  // Moving the pointer presses nothing and costs nothing, so it is not gated by the master
  // switch.  It still respects the emergency stop: that is an instruction to stop touching the
  // client at all.
  if (isEmergencyStopped()) return { gx: 0, gy: 0, skipped: true }
  const wc = getGameWebContents()
  if (!wc) throw new Error('没有找到游戏页面')
  const view = await gameViewportSize(wc)
  const point = options.point || { gx: 10, gy: 10 }
  const x = Math.round((Number(point.gx) / GAME_WIDTH) * view.width)
  const y = Math.round((Number(point.gy) / GAME_HEIGHT) * view.height)
  wc.sendInputEvent({ type: 'mouseMove', x, y })
  await sleep(options.settleMs || 220)
  return point
}

/**
 * Send one wheel notch over the game.
 *
 * The client only reacts to a real wheel *sequence*, not to a single large delta: one
 * `mouseWheel` event with deltaY 120 changed nothing, which is why paging silently
 * failed while scrolling by hand worked.  The notch is therefore emitted the way a
 * mouse emits it — a few small events in quick succession.
 */
async function scrollGame(gx, gy, deltaY, options = {}) {
  assertInputAllowed(options)
  const wc = getGameWebContents()
  if (!wc) throw new Error('没有找到游戏页面')
  const view = await gameViewportSize(wc)
  const x = Math.round((Number(gx) / GAME_WIDTH) * view.width)
  const y = Math.round((Number(gy) / GAME_HEIGHT) * view.height)
  wc.sendInputEvent({ type: 'mouseMove', x, y })
  await sleep(60)

  const total = Number(deltaY) || 120
  const steps = options.steps || 4
  const perStep = Math.round(total / steps) || (total >= 0 ? 30 : -30)
  for (let i = 0; i < steps; i += 1) {
    wc.sendInputEvent({
      type: 'mouseWheel',
      x,
      y,
      deltaX: 0,
      deltaY: perStep,
      canScroll: true,
    })
    await sleep(25)
  }
  await sleep(options.settleMs || 420)
  return { x, y }
}

/** Send a single key press (e.g. Escape to close a dialog). */
async function pressKey(key, keyCode) {
  assertInputAllowed()
  const wc = getGameWebContents()
  if (!wc) throw new Error('没有找到游戏页面')
  const code = keyCode || key
  wc.sendInputEvent({ type: 'keyDown', keyCode: code })
  await sleep(40)
  wc.sendInputEvent({ type: 'char', keyCode: code })
  wc.sendInputEvent({ type: 'keyUp', keyCode: code })
}

/** Type digits into the focused game input (used by the build macro). */
async function typeText(text) {
  assertInputAllowed()
  const wc = getGameWebContents()
  if (!wc) throw new Error('没有找到游戏页面')
  for (const ch of String(text)) {
    wc.sendInputEvent({ type: 'char', keyCode: ch })
    // humans type at an uneven pace
    await sleep(randInt(45, 130))
  }
}

/* ------------------------------------------------------------------ *
 * Click recording (used by the macro recorder)
 * ------------------------------------------------------------------ */

const RECORDER_SCRIPT = `(() => {
  if (window.__kanAutoRecorder) return 'exists'
  const clicks = []
  window.__kanAutoRecorder = clicks
  const handler = (event) => {
    try {
      clicks.push({ x: event.clientX, y: event.clientY, t: Date.now() })
    } catch (e) {}
  }
  window.addEventListener('pointerdown', handler, true)
  return 'installed'
})()`

const POLL_SCRIPT = `(() => {
  const clicks = window.__kanAutoRecorder
  if (!Array.isArray(clicks)) return '[]'
  return JSON.stringify(clicks.splice(0, 100))
})()`

function listFrames(wc) {
  const frames = []
  try {
    const main = wc.mainFrame
    if (!main) return frames
    const subtree = main.framesInSubtree || main.frames || []
    frames.push(main)
    for (const frame of subtree) {
      if (frame === main) continue
      frames.push(frame)
    }
  } catch (err) {
    noteError(`枚举 frame 失败：${err && err.message}`)
  }
  return frames
}

/**
 * Install the click listener into every frame of the game page.  KanColle runs
 * inside an iframe on the DMM page, so listening on the top frame alone is not
 * enough.
 */
async function startRecorder() {
  const wc = getGameWebContents()
  if (!wc) throw new Error('没有找到游戏页面')
  const frames = listFrames(wc)
  const installed = []
  for (const [index, frame] of frames.entries()) {
    try {
      const result = await frame.executeJavaScript(RECORDER_SCRIPT, true)
      installed.push({ index, url: frame.url, result })
    } catch (err) {
      // cross-origin frames are expected to fail on some Electron builds
      log.debug(`recorder 注入失败（frame ${index}）：${err && err.message}`)
    }
  }
  if (!installed.length) throw new Error('无法在游戏页面注入录制脚本')
  log.info(`录制已启动（${installed.length} 个 frame）`)
  return installed
}

/** Drain the clicks captured since the last call. */
async function drainRecordedClicks() {
  const wc = getGameWebContents()
  if (!wc) return []
  const frames = listFrames(wc)
  const out = []
  for (const [index, frame] of frames.entries()) {
    try {
      const raw = await frame.executeJavaScript(POLL_SCRIPT, true)
      if (!raw || raw === '[]') continue
      const clicks = JSON.parse(raw)
      // the top frame is the reference; sub-frames report their own coordinates
      for (const click of clicks) out.push({ ...click, frame: index })
    } catch (_) {
      /* frame gone */
    }
  }
  return out
}

async function stopRecorder() {
  const wc = getGameWebContents()
  if (!wc) return
  for (const frame of listFrames(wc)) {
    try {
      await frame.executeJavaScript('window.__kanAutoRecorder = undefined; 1', true)
    } catch (_) {
      /* ignore */
    }
  }
}

module.exports = {
  GAME_WIDTH,
  GAME_HEIGHT,
  emergencyStop,
  resumeFromEmergency,
  isEmergencyStopped,
  assertNotStopped,
  getGameWebContents,
  reloadGame,
  getRemote,
  measure,
  frameScale,
  toViewport,
  status,
  clickGame,
  clickGameDirect,
  recentClicks,
  clearClickLog,
  gameViewportSize,
  hoverAway,
  scrollGame,
  pressKey,
  typeText,
  startRecorder,
  drainRecordedClicks,
  stopRecorder,
  isGameUrl,
}

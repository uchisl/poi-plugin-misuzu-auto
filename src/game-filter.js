'use strict'

/**
 * The in-game page filter: pushes a plan into the client's `/kcs2` frame, where
 * `game-filter-runtime` makes the 編成 ship picker show only the ships the plan needs and the
 * 改装 equipment list show only the items that slot needs.
 *
 * Everything here is page-side: the runtime wraps two of the client's own filter functions, so
 * there is no game request, no API call, and nothing the server can see.  The automation keeps
 * clicking exactly as before — the list it clicks on is simply shorter and ordered by plan.
 *
 * The plan is remembered in `settings` data so a poi restart, or a game page reload, puts the
 * filter back without the player having to do anything.
 */

const crypto = require('crypto')
const { log } = require('./log')
const { settings } = require('./settings')
const { gameFilterRuntime } = require('./game-filter-runtime')

/**
 * The version is derived from the runtime's own source.
 *
 * A hand-maintained number gets forgotten, and a stale runtime keeps its old hooks installed —
 * two copies of the wrapper then filter each other's output.  Deriving it means any edit to
 * `game-filter-runtime` replaces the copy in the page on the next push.
 */
const VERSION = `kanauto-${crypto.createHash('sha1').update(gameFilterRuntime.toString()).digest('hex').slice(0, 8)}`

const DATA_KEY = 'gameFilter'

/** How often the page is re-checked while the filter is on, in ms. */
const REPOLL_MS = 6000

let lastPollAt = 0
let lastPush = null
let lastError = ''
let lastErrorAt = 0

function noteError(message) {
  const now = Date.now()
  if (message !== lastError || now - lastErrorAt > 60000) {
    lastError = message
    lastErrorAt = now
    log.warn(`游戏内筛选：${message}`)
  }
}

function framesOf(contents) {
  try {
    if (contents && contents.mainFrame && contents.mainFrame.framesInSubtree) {
      return Array.from(contents.mainFrame.framesInSubtree)
    }
    return contents && contents.mainFrame ? [contents.mainFrame] : []
  } catch (_) {
    return []
  }
}

/**
 * The frame that renders the client.
 *
 * The game is not the webview's own page: DMM wraps it, and `/kcs2/index.php` lives in a child
 * frame on another origin.  Only that child has the canvas and the PIXI stage, so the frame — not
 * the webContents — is what the runtime is evaluated in.
 */
function findGameFrame() {
  if (typeof document === 'undefined') return null
  let bridge
  try {
    // eslint-disable-next-line global-require
    bridge = require('./bridge')
  } catch (_) {
    return null
  }
  const contents = bridge.getGameWebContents()
  if (!contents) return null
  for (const frame of framesOf(contents)) {
    const url = String((frame && frame.url) || '')
    if (/\/kcs2\//.test(url) || /kcs2\/index\.php/.test(url)) return frame
  }
  return null
}

/**
 * Turn a deck draft into the runtime's payload.
 *
 * `equips` is indexed by deck slot and holds equipment *master* ids, which is the shape the 編成
 * and 編隊 tabs already work in.  Index 6 is 補強増設, so the list is padded to seven.
 *
 * @param {{ships?: Array<number>, equips?: Array<Array<number>>, masterIdOf?: Function, nameOf?: Function}} input
 */
function buildPlan(input) {
  const ships = Array.isArray(input && input.ships) ? input.ships : []
  const equips = Array.isArray(input && input.equips) ? input.equips : []
  const masterIdOf = (input && input.masterIdOf) || (() => 0)
  const nameOf = (input && input.nameOf) || (() => '')
  const out = []
  for (let i = 0; i < ships.length; i += 1) {
    // `api_ship` pads an empty slot with -1, so "filled" is `> 0`, not "truthy".
    const rosterId = Number(ships[i]) > 0 ? Number(ships[i]) : 0
    if (!rosterId) continue
    const slots = Array.isArray(equips[i]) ? equips[i] : []
    const list = slots.map(n => Number(n && typeof n === 'object' ? n.masterId : n) || 0)
    const instances = slots.map(n => Number(n && n.instanceId) || 0)
    // Only the automatic loadout passes physical ids. Manual filters still show same-name copies.
    while (list.length < 7) list.push(0)
    out.push({
      rosterId,
      masterId: Number(masterIdOf(rosterId)) || 0,
      name: String(nameOf(rosterId) || ''),
      slot: out.length + 1,
      equips: list.slice(0, 7),
      ...(instances.some(Boolean) ? { equipInstances: instances.slice(0, 7) } : {}),
    })
  }
  return out
}

/**
 * How long one evaluation may take.
 *
 * `executeJavaScript` into a webview can hang (the game's own webview is known to), and this runs
 * from the engine tick — a hang there would freeze the whole scheduler, so every call is raced
 * against a timer and gives up instead.
 */
const EVAL_TIMEOUT_MS = 3000

async function evaluate(frame, script) {
  if (!frame || typeof frame.executeJavaScript !== 'function') throw new Error('该画面不可执行脚本')
  let timer = null
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('执行超时')), EVAL_TIMEOUT_MS)
  })
  try {
    return await Promise.race([frame.executeJavaScript(script, true), timeout])
  } finally {
    clearTimeout(timer)
  }
}

/** Is a runtime of this exact version already installed in the frame? */
async function isAlive(frame) {
  const probe = `!!(window.__kanauto_filter && window.__kanauto_filter.version === ${JSON.stringify(VERSION)})`
  try {
    return Boolean(await evaluate(frame, probe))
  } catch (_) {
    return false
  }
}

function payloadFor(ships, enabled, exclude, extra = {}) {
  const payload = {
    version: VERSION,
    enabled: Boolean(enabled),
    ships: Array.isArray(ships) ? ships : [],
    // Roster ids the picker must not offer.  The client's own list leaves out the ships already
    // in the deck; this filter rebuilds the list from the raw roster, so it has to do the same or
    // the first row is a ship that is already in the fleet.
    exclude: Array.isArray(exclude) ? exclude.map(Number).filter(id => id > 0) : [],
  }
  if (extra.label) payload.label = String(extra.label)
  if (Array.isArray(extra.fodderIds) && extra.fodderIds.length) {
    payload.fodderIds = extra.fodderIds.map(Number).filter(id => id > 0)
  }
  return payload
}

/**
 * Install (or update) the runtime and hand it a plan.
 *
 * @param {Array} ships output of `buildPlan`
 * @param {{enabled?: boolean, silent?: boolean, exclude?: number[], label?: string, fodderIds?: number[]}} [options]
 */
async function push(ships, options = {}) {
  const frame = findGameFrame()
  if (!frame) {
    noteError('找不到游戏画面（/kcs2 尚未打开）')
    return { ok: false, reason: '找不到游戏画面（/kcs2 尚未打开）' }
  }
  const payload = payloadFor(ships, options.enabled !== false, options.exclude, {
    label: options.label,
    fodderIds: options.fodderIds,
  })
  try {
    const alive = await isAlive(frame)
    const script = alive
      ? `window.__kanauto_filter.setPlan(${JSON.stringify(payload)})`
      : `(${gameFilterRuntime.toString()})(${JSON.stringify(payload)})`
    const status = await evaluate(frame, script)
    lastPush = {
      at: Date.now(),
      plan: payload.ships,
      enabled: payload.enabled,
      exclude: payload.exclude,
      label: payload.label || '',
      fodderIds: payload.fodderIds || [],
    }
    lastError = ''
    const count = payload.ships.length || (payload.fodderIds ? payload.fodderIds.length : 0)
    if (!options.silent) {
      log.info(`游戏内筛选：${payload.enabled ? `已推送 ${count} 舰的方案` : '已关闭'}`)
    }
    return { ok: true, installed: !alive, count, status }
  } catch (err) {
    noteError(`注入失败：${err && err.message}`)
    return { ok: false, reason: `注入失败：${err && err.message}` }
  }
}

/** Turn the filter off without forgetting the plan. */
async function setEnabled(on) {
  const saved = read()
  const next = { ...saved, enabled: Boolean(on) }
  write(next)
  if (!next.enabled) {
    // Best effort: the game page may be closed, and a closed page is already "off".
    try {
      const frame = findGameFrame()
      if (frame && (await isAlive(frame))) {
        await evaluate(frame, 'window.__kanauto_filter.setEnabled(false)')
      }
    } catch (_) {}
    log.info('游戏内筛选：已关闭')
    return { ok: true, enabled: false }
  }
  const res = await push(next.plan, { enabled: true, label: next.label, fodderIds: next.fodderIds })
  return { ok: res.ok, enabled: true, reason: res.reason, count: res.count }
}

/** Current plan and switch, as remembered on disk. */
function read() {
  const raw = settings.readData(DATA_KEY, null)
  const plan = raw && Array.isArray(raw.plan) ? raw.plan : []
  const label = raw && typeof raw.label === 'string' ? raw.label : ''
  const fodderIds = raw && Array.isArray(raw.fodderIds) ? raw.fodderIds.map(Number).filter(id => id > 0) : []
  return { enabled: Boolean(raw && raw.enabled), plan, label, fodderIds }
}

function write(next) {
  try {
    settings.writeData(DATA_KEY, {
      enabled: Boolean(next && next.enabled),
      plan: (next && next.plan) || [],
      ...(next && next.label ? { label: String(next.label) } : {}),
      ...(next && Array.isArray(next.fodderIds) && next.fodderIds.length
        ? { fodderIds: next.fodderIds.map(Number).filter(id => id > 0) }
        : {}),
    })
  } catch (err) {
    log.warn(`游戏内筛选：方案保存失败：${err && err.message}`)
  }
}

/**
 * Push a deck draft and remember it.
 *
 * @param {{ships?: Array<number>, equips?: Array<Array<number>>, masterIdOf?: Function, nameOf?: Function}} draft
 * @param {{enabled?: boolean, silent?: boolean}} [options]
 */
async function applyDraft(draft, options = {}) {
  const plan = buildPlan(draft)
  const enabled = options.enabled !== undefined ? Boolean(options.enabled) : read().enabled
  write({ enabled, plan })
  return push(plan, { enabled, silent: options.silent })
}

/**
 * Turn a list of modernizable ships into the runtime's plan payload.
 *
 * @param {Array<object|number>} ships inspected ship objects or roster ids
 */
function buildModernizePlan(ships) {
  if (!Array.isArray(ships)) return []
  const out = []
  for (const item of ships) {
    const rosterId = Number(item && typeof item === 'object' ? item.id || item.rosterId : item) || 0
    if (rosterId <= 0) continue
    out.push({
      rosterId,
      masterId: Number(item && (item.mstId || item.masterId)) || 0,
      name: String((item && item.name) || ''),
      slot: out.length + 1,
      equips: [0, 0, 0, 0, 0, 0, 0],
    })
  }
  return out
}

/**
 * Push a filtered modernizable ship list (by 火力/雷装/对空/装甲/全部) to the game page,
 * mirroring `applyDraft` on the 编队 tab.
 */
async function applyModernizeFilter(ships, options = {}) {
  const plan = buildModernizePlan(ships)
  const label = String(options.label || '近代化改修')
  const fodderIds = Array.isArray(options.fodderIds) ? options.fodderIds.map(Number).filter(n => n > 0) : []
  const enabled = options.enabled !== undefined ? Boolean(options.enabled) : read().enabled
  write({ enabled, plan, label, fodderIds })
  return push(plan, { enabled, silent: options.silent, label, fodderIds })
}

/**
 * Roster ids already sitting in a deck.
 *
 * The 編成 picker never offers a ship that is already in the fleet, and the client refuses the
 * press if one is made anyway.  This filter rebuilds the picker's list from the raw roster, so it
 * has to apply the same rule: without it, row 1 of the filtered list is the ship that was just
 * placed in slot 1, and the automation picks the same ship twice.
 */
function deckShipIds(deckId) {
  try {
    // eslint-disable-next-line global-require
    const poi = require('./poi')
    const deck = (poi.getFleets() || []).find(item => Number(item.api_id) === Number(deckId))
    return ((deck && deck.api_ship) || []).map(Number).filter(id => id > 0)
  } catch (_) {
    return []
  }
}

/**
 * Push a deck's ships and equipment, resolving the master ids and names from the live roster.
 *
 * This is the entry point for the automation: `applyComposition` hands it the composition it is
 * about to write, and the flows then address ships and equipment by their position in the plan
 * instead of by a row computed from the whole roster.
 *
 * @param {number} deckId deck whose equipment the plan describes
 * @param {Array<number>} ships roster ids, in deck-slot order
 * @param {Array<Array<number>>|null} equips per-slot master ids, or null
 * @param {{enabled?: boolean, silent?: boolean, exclude?: number[]}} [options] `exclude` defaults
 *   to the deck's current occupants, and is re-read from the live deck on every push
 */
async function pushForDeck(deckId, ships, equips, options = {}) {
  let masterIdOf = () => 0
  let nameOf = () => ''
  try {
    // eslint-disable-next-line global-require
    const domain = require('./domain')
    const byId = new Map(domain.candidateShips().map(ship => [ship.id, ship]))
    masterIdOf = id => (byId.get(Number(id)) || {}).mstId || 0
    nameOf = id => (byId.get(Number(id)) || {}).name || ''
  } catch (_) {
    // poi is not up yet; the plan still matches on roster ids, the names are cosmetic
  }
  const plan = buildPlan({ ships, equips, masterIdOf, nameOf })
  const enabled = options.enabled !== undefined ? Boolean(options.enabled) : true
  const exclude = Array.isArray(options.exclude) ? options.exclude : deckShipIds(deckId)
  return push(plan, { enabled, silent: options.silent !== false, exclude })
}

/**
 * Put the filter up for one composition/equipment run.
 *
 * Called by `formation-flow.applyDeck` and `remodel-flow.applyDeckEquipment` themselves rather than
 * by their callers, so every path that writes a deck or a loadout gets it: the panel buttons, the
 * engine's scheduled runs, fleet rotation and the sparkle restore.
 *
 * The player's own switch and plan are remembered and put back by `endApply`, so a run leaves the
 * page exactly as it found it — an automation that silently left a filter on would be a surprise
 * the next time the player opened 編成 by hand.
 */
let savedState = null

async function beginForApply(deckId, ships, equips, options = {}) {
  const first = !savedState
  if (first) savedState = read()
  const res = await pushForDeck(deckId, ships, equips, {
    enabled: true,
    silent: true,
    exclude: options.exclude,
  })
  if (first && !res.ok) savedState = null
  return Boolean(res.ok)
}

/** Temporarily push a modernization fodder list while `modernize-flow` runs. */
async function beginForModernize(fodderIds, options = {}) {
  const first = !savedState
  if (first) savedState = read()
  const res = await push([], {
    enabled: true,
    silent: true,
    exclude: options.exclude,
    label: options.label || '近代化素材',
    fodderIds,
  })
  if (first && !res.ok) savedState = null
  return Boolean(res.ok)
}

async function endApply() {
  const previous = savedState
  savedState = null
  if (!previous) return
  try {
    if (previous.enabled && (previous.plan.length || (previous.fodderIds && previous.fodderIds.length))) {
      await push(previous.plan, {
        enabled: true,
        silent: true,
        label: previous.label,
        fodderIds: previous.fodderIds,
      })
    } else await setEnabled(false)
  } catch (_) {
    // the page may be gone; nothing to restore in that case
  }
}

/** Status of the in-game side, or `{ok:false}` when the page is not there. */
async function status() {
  const frame = findGameFrame()
  if (!frame) return { ok: false, reason: '找不到游戏画面' }
  if (!(await isAlive(frame))) return { ok: false, reason: '未注入' }
  try {
    const res = await evaluate(frame, 'window.__kanauto_filter.status()')
    return res && typeof res === 'object' ? { ...res, ok: true } : { ok: false, reason: '无响应' }
  } catch (err) {
    return { ok: false, reason: err && err.message }
  }
}

/**
 * Ask every frame of the game webview one question and take the first real answer.
 *
 * This is how the sibling plugin `poi-plugin-brainoff` reaches the client, and it is the better
 * way round: the plugin never has to guess which frame is the game.  DMM wraps the client in
 * frames of its own, the client's own path has changed before, and a frame that is *not* the game
 * answers `{ok:false, reason:'not-game-frame'}` by itself — the runtime's entry guard does that,
 * so a broadcast costs one cheap evaluation per frame and cannot pick the wrong one.
 *
 * `install` runs once per frame that does not have this exact runtime yet.
 */
async function queryGame(script, install, confirming = false) {
  let bridge
  try {
    // eslint-disable-next-line global-require
    bridge = require('./bridge')
  } catch (_) {
    return null
  }
  const contents = bridge.getGameWebContents()
  const frames = framesOf(contents)
  if (confirming) {
    // Avoid waiting for unrelated wrapper frames before the live dialog.
    const game = frames.findIndex(frame => /\/kcs2\//.test(String(frame?.url || '')))
    if (game > 0) frames.unshift(frames.splice(game, 1)[0])
  }
  for (const frame of frames) {
    try {
      // eslint-disable-next-line no-await-in-loop
      if (install && !(await isAlive(frame))) await evaluate(frame, install)
    } catch (_) {
      // a frame that refuses script is not the game frame; keep looking
    }
    try {
      // eslint-disable-next-line no-await-in-loop
      const res = await evaluate(frame, script)
      if (res && typeof res === 'object' && res.ok) return res
      if (confirming && ['expired-powerup', 'different-powerup'].includes(res?.reason)) return res
    } catch (_) {
      // same: keep looking
    }
  }
  return null
}

/**
 * Which screen the client is on, as the client itself sees it.
 *
 * The runtime is installed on demand here, with whatever plan is already remembered, so this is
 * a passive read: it never pushes a plan and never changes the filter's switch.  A run that starts
 * with the player sitting on 編成 or 改装 gets an answer instead of a packet it will never receive.
 *
 * @returns {Promise<{ok: boolean, overlay?: string, organize?: boolean, remodel?: boolean, reason?: string}>}
 */
async function screen() {
  const saved = read()
  const payload = payloadFor(saved.plan, saved.enabled, null, { label: saved.label, fodderIds: saved.fodderIds })
  const install = `(${gameFilterRuntime.toString()})(${JSON.stringify(payload)})`
  const script = 'window.__kanauto_filter && window.__kanauto_filter.screen ? window.__kanauto_filter.screen() : null'
  // Only a real screen answer counts.  The install itself returns `status()`, which also has
  // `ok: true` but no `overlay`; returning that as the screen made every caller read it as "no
  // overlay" and conclude the 編成 screen was not showing right after the runtime was (re)installed.
  const isScreenAnswer = res => Boolean(res) && typeof res === 'object' && res.ok === true && typeof res.overlay === 'string'

  const first = await queryGame(script, install)
  if (isScreenAnswer(first)) return first
  // The stage is captured from the renderer, so the very first call after an install has no scene
  // graph to walk yet.  One short retry covers that one frame.
  await new Promise(resolve => setTimeout(resolve, 150))
  const second = await queryGame(script, null)
  if (isScreenAnswer(second)) return second
  return { ok: false, reason: '找不到游戏画面' }
}

// Read either the current 改装 target selection or the open fodder picker.
async function readRemodelView(method, arg) {
  const script =
    'window.__kanauto_filter && window.__kanauto_filter.' + method + ' ? window.__kanauto_filter.' + method + '(' + JSON.stringify(arg || null) + ') : null'
  // Never reinstall after prepare: a slow version probe would call setPlan(),
  // which clears the only live reference to the task behind this dialog.
  if (method === 'remodelSelection' && arg === 'confirm') {
    return (await queryGame(script, null, true)) || { ok: false, reason: 'no-powerup-response' }
  }
  const saved = read()
  const payload = payloadFor(saved.plan, saved.enabled, null, { label: saved.label, fodderIds: saved.fodderIds })
  const install = `(${gameFilterRuntime.toString()})(${JSON.stringify(payload)})`
  // Same guard as `screen()`: an install answers `status()`, which is `ok: true` but is not a view.
  const isViewAnswer = res => Boolean(res) && typeof res === 'object' && res.ok === true &&
    (method === 'fodderOrder' ? Array.isArray(res.ids) : (res.selected !== undefined || res.fodder !== undefined))

  const first = await queryGame(script, install)
  if (isViewAnswer(first)) return first
  await new Promise(resolve => setTimeout(resolve, 150))
  const second = await queryGame(script, null)
  if (isViewAnswer(second)) return second
  return second || first || { ok: false, reason: '找不到游戏画面' }
}

/**
 * Keep the filter alive across game page reloads.
 *
 * Called from the engine tick, which runs whether or not the automation is switched on: this is a
 * page-side convenience, not a game action, and it must keep working while `master` is off.
 */
async function tick() {
  // The saved manual filter is master-only. Never overwrite an active physical allocation.
  if (savedState) return { ok: true, skipped: 'applying' }
  const saved = read()
  if (!saved.enabled || (!saved.plan.length && !(saved.fodderIds && saved.fodderIds.length))) {
    return { ok: true, skipped: 'off' }
  }
  const now = Date.now()
  if (now - lastPollAt < REPOLL_MS) return { ok: true, skipped: 'interval' }
  lastPollAt = now
  const frame = findGameFrame()
  if (!frame) return { ok: true, skipped: 'no-frame' }
  const alive = await isAlive(frame)
  if (savedState) return { ok: true, skipped: 'applying' }
  if (alive) {
    // Already there.  Only re-send when the plan changed, so a steady state costs one probe.
    const same =
      lastPush &&
      lastPush.enabled === saved.enabled &&
      (lastPush.label || '') === (saved.label || '') &&
      JSON.stringify(lastPush.fodderIds || []) === JSON.stringify(saved.fodderIds || []) &&
      lastPush.plan.length === saved.plan.length &&
      lastPush.plan.every((ship, i) => JSON.stringify(ship) === JSON.stringify(saved.plan[i]))
    if (same) return { ok: true, skipped: 'unchanged' }
    return push(saved.plan, {
      enabled: saved.enabled,
      silent: true,
      label: saved.label,
      fodderIds: saved.fodderIds,
    })
  }
  // The page reloaded (or was just opened): re-install from the remembered plan.
  return push(saved.plan, {
    enabled: saved.enabled,
    silent: true,
    label: saved.label,
    fodderIds: saved.fodderIds,
  })
}

/** Remove the runtime and forget the plan. */
async function dispose() {
  write({ enabled: false, plan: [] })
  lastPush = null
  try {
    const frame = findGameFrame()
    if (frame && (await isAlive(frame))) {
      await evaluate(frame, 'window.__kanauto_filter.dispose()')
    }
  } catch (_) {}
}

module.exports = {
  VERSION,
  DATA_KEY,
  buildPlan,
  buildModernizePlan,
  findGameFrame,
  applyDraft,
  applyModernizeFilter,
  pushForDeck,
  beginForApply,
  beginForModernize,
  endApply,
  push,
  setEnabled,
  status,
  screen,
  fodderOrder: layout => readRemodelView('fodderOrder', layout),
  remodelSelection: phase => readRemodelView('remodelSelection', phase),
  tick,
  read,
  dispose,
}

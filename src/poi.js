'use strict'

const { log } = require('./log')

/** Set once this session's pi_port/port has been seen; see getFleets. */
let gotPortThisSession = false

/**
 * Thin adapter over poi's renderer runtime:
 *  - redux store access (getStore)
 *  - the `game.response` event emitted for every kcsapi response
 *
 * Everything is lazily resolved so a missing module only disables the feature
 * that needs it instead of breaking the whole plugin.
 */

let storeModule = null
let storeModuleError = null

function getStoreModule() {
  if (storeModule || storeModuleError) return storeModule
  try {
    // eslint-disable-next-line global-require
    storeModule = require('views/create-store')
  } catch (err) {
    storeModuleError = err
    log.error(`无法加载 views/create-store：${err && err.message}`)
  }
  return storeModule
}

function getStore(path) {
  const mod = getStoreModule()
  if (mod && typeof mod.getStore === 'function') {
    try {
      return mod.getStore(path)
    } catch (err) {
      return undefined
    }
  }
  if (typeof window !== 'undefined' && typeof window.getStore === 'function') {
    try {
      return window.getStore(path)
    } catch (err) {
      return undefined
    }
  }
  return undefined
}

/* ------------------------------------------------------------------ *
 * Game response bus
 * ------------------------------------------------------------------ */

const responseListeners = new Set()

function onResponse(listener) {
  responseListeners.add(listener)
  return () => responseListeners.delete(listener)
}

let busInstalled = false
/** The handlers this module put on `window`, so a plugin reload can take them off again. */
let busHandlers = null

function installBus() {
  if (busInstalled) return
  if (typeof window === 'undefined') return
  busInstalled = true
  const onResponseEvent = event => {
    const detail = event && event.detail
    if (!detail) return
    noteResponse(detail)
    for (const listener of Array.from(responseListeners)) {
      try {
        listener(detail)
      } catch (err) {
        console.error('[misuzu-auto] response listener failed', err)
      }
    }
  }
  const onGameStart = () => {
    log.info('检测到游戏页面加载')
    // The store still holds the previous session's fleets; cleared so `getFleets()` reports nothing
    // until this session's `api_port/port` arrives.
    forgetSession()
    // A new session invalidates the quest board: dailies may have reset, weeklies rolled over.  Keeping
    // the old rows made the plugin report "全部完成" on a client whose dailies were untouched.
    try {
      require('./quest-data').resetCache()
    } catch (err) {
      console.error('[misuzu-auto] quest cache reset failed', err)
    }
  }
  busHandlers = { response: onResponseEvent, start: onGameStart }
  window.addEventListener('game.response', onResponseEvent)
  window.addEventListener('game.start', onGameStart)
}

/**
 * Take this module's `window` listeners off again.
 *
 * poi reloads a plugin by unloading it and requiring it afresh; the `window` listeners of the unloaded
 * copy stay attached unless they are removed, so every reload left another handler behind — reading
 * responses into a module nobody can reach any more, and resetting the quest cache of that dead copy.
 * The new copy could not see the old one, so this has to be done from `pluginWillUnload`.
 */
function uninstallBus() {
  if (typeof window !== 'undefined' && busHandlers) {
    window.removeEventListener('game.response', busHandlers.response)
    window.removeEventListener('game.start', busHandlers.start)
  }
  busHandlers = null
  busInstalled = false
  responseListeners.clear()
}

/**
 * Wait for the next response whose path matches. `match` may be a string
 * (suffix match) or a predicate.
 */
function onceResponse(match, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    let timer = null
    const test = detail => {
      if (typeof match === 'function') return match(detail)
      return String(detail && detail.path ? detail.path : '').endsWith(String(match))
    }
    const off = onResponse(detail => {
      if (!test(detail)) return
      if (timer) clearTimeout(timer)
      off()
      resolve(detail)
    })
    timer = setTimeout(() => {
      off()
      reject(new Error(`等待游戏响应超时：${typeof match === 'string' ? match : 'predicate'}`))
    }, timeoutMs)
  })
}

/* ------------------------------------------------------------------ *
 * State selectors
 * ------------------------------------------------------------------ */

const RESOURCE_NAMES = ['燃料', '弹药', '钢材', '铝土', '高速建造', '桶', '开发资材', '改修资材']

function getResources() {
  const arr = getStore('info.resources')
  return Array.isArray(arr) ? arr : []
}

function getResourceMap() {
  const arr = getResources()
  const out = {}
  RESOURCE_NAMES.forEach((name, i) => {
    out[name] = Number(arr[i] || 0)
  })
  return out
}

/**
 * Has a port response arrived since the game page last started?
 *
 * poi's store survives a game reload: `info.fleets` still holds the previous session's fleets, so
 * "are there fleets?" answers yes while the client sits on the login screen.  Measured: after a restart
 * this reported four fleets, `gameNotStarted()` said the game was running, the login button was never
 * pressed, and the quest flow went looking for a port that was not there — pressing 母港 eleven times
 * into the login screen.
 *
 * The flag is cleared when the game page loads and set by `api_port/port`, the packet that carries a
 * fresh set of fleets.
 *
 * It lives on `window` as well as in this module, because the two lifetimes differ.  poi can reload a
 * single plugin without touching the game (the plugin manager's off/on, `reloadPlugin`), and a module
 * that started from scratch answered "no fleets" for a game that was running: measured, it pressed the
 * login button ten times into a live 母港 screen and every flow then refused to run until the player
 * opened the game again.  The `window` marker survives that reload, while `game.start` — the game page
 * itself reloading — still clears it, so the stale-fleet case the flag exists for stays covered.
 *
 * One case it cannot see: the game reloading while the plugin is unloaded, where nothing is listening
 * for `game.start`.  The marker then survives with the old fleets, and the flows' own screen checks —
 * which run before every press — are what catches it.
 */
const PORT_SEEN_KEY = '__kanauto_port_seen'

/** Note that this session's fleet data has arrived. Call for every response. */
function noteResponse(detail) {
  const path = String((detail && detail.path) || '')
  if (!path.endsWith('api_port/port')) return
  gotPortThisSession = true
  if (typeof window !== 'undefined') {
    try {
      window[PORT_SEEN_KEY] = Date.now()
    } catch (err) {
      /* a frozen window object is not worth failing a response over */
    }
  }
}

/** Forget the previous session's data claim, e.g. when the game page reloads. */
function forgetSession() {
  gotPortThisSession = false
  if (typeof window === 'undefined') return
  try {
    delete window[PORT_SEEN_KEY]
  } catch (err) {
    window[PORT_SEEN_KEY] = 0
  }
}

/** Has this game session's port been seen — including before a plugin reload? */
function portSeen() {
  if (gotPortThisSession) return true
  if (typeof window === 'undefined') return false
  return Boolean(window[PORT_SEEN_KEY])
}

/**
 * Fleets, but only when they belong to the current session.
 *
 * @returns {object[]} empty until this session's `api_port/port` has been seen
 */
function getFleets() {
  if (!portSeen()) return []
  const fleets = getStore('info.fleets')
  return Array.isArray(fleets) ? fleets.filter(Boolean) : []
}

function getShips() {
  const ships = getStore('info.ships')
  return ships && typeof ships === 'object' ? ships : {}
}

function getRepairs() {
  const repairs = getStore('info.repairs')
  return Array.isArray(repairs) ? repairs.filter(Boolean) : []
}

function getQuests() {
  const quests = getStore('info.quests')
  return quests && typeof quests === 'object' ? quests : {}
}

function getBasic() {
  return getStore('info.basic') || {}
}

function getTime() {
  const basic = getBasic()
  return { serverTime: Date.now() }
}

/**
 * Decode a deck's `api_mission` array.
 *
 * The field order is easy to get backwards, and backwards makes every fleet look
 * idle — which is exactly the bug this replaced.  The real order is:
 *   [0] state      0 = 待機, 1 = 遠征中, 2 = 帰港
 *   [1] mission id
 *   [2] completion time (unix seconds)
 *
 * `completeAt` is returned in milliseconds so it compares with `Date.now()`.
 */
function fleetMission(fleet) {
  const mission = fleet && fleet.api_mission
  if (!Array.isArray(mission)) return { id: 0, state: 0, remain: 0, completeAt: 0 }
  const state = Number(mission[0] || 0)
  const id = Number(mission[1] || 0)
  // poi already hands this over in milliseconds, but accept a seconds value too
  // so the decoder keeps working if that ever changes upstream
  const raw = Number(mission[2] || 0)
  const completeAt = raw > 0 ? (raw > 1e12 ? raw : raw * 1000) : 0
  return {
    id,
    state,
    remain: completeAt ? Math.max(0, completeAt - Date.now()) : 0,
    completeAt,
  }
}

function getDockStatus() {
  return getRepairs().map((dock, index) => {
    const raw = Number(dock.api_complete_time || 0)
    // the API reports seconds; normalise to ms so it compares with Date.now()
    const completeAt = raw > 0 ? (raw > 1e12 ? raw : raw * 1000) : 0
    const shipId = Number(dock.api_ship_id || 0)
    return {
      index,
      id: dock.api_id,
      state: Number(dock.api_state || 0),
      shipId,
      completeAt,
      remain: completeAt ? Math.max(0, completeAt - Date.now()) : 0,
      // A dock still reports its ship after the timer runs out: the client does not
      // notice the repair finished until something makes it refetch.  `due` marks that
      // window so the flow can trigger a refresh instead of waiting forever.
      due: Boolean(shipId) && completeAt > 0 && completeAt <= Date.now(),
    }
  })
}

module.exports = {
  installBus,
  uninstallBus,
  onResponse,
  onceResponse,
  getStore,
  getResources,
  getResourceMap,
  getFleets,
  forgetSession,
  getShips,
  getRepairs,
  getQuests,
  getBasic,
  getTime,
  fleetMission,
  getDockStatus,
  RESOURCE_NAMES,
}

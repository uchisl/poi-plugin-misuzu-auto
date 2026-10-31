'use strict'

const { log } = require('./log')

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

function installBus() {
  if (busInstalled) return
  if (typeof window === 'undefined') return
  busInstalled = true
  window.addEventListener('game.response', event => {
    const detail = event && event.detail
    if (!detail) return
    for (const listener of Array.from(responseListeners)) {
      try {
        listener(detail)
      } catch (err) {
        console.error('[kan-auto] response listener failed', err)
      }
    }
  })
  window.addEventListener('game.start', () => {
    log.info('检测到游戏页面加载')
    // A new session invalidates the quest board: dailies may have reset, weeklies rolled over.  Keeping
    // the old rows made the plugin report "全部完成" on a client whose dailies were untouched.
    try {
      require('./quest-data').resetCache()
    } catch (err) {
      console.error('[kan-auto] quest cache reset failed', err)
    }
  })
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

function getFleets() {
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
  onResponse,
  onceResponse,
  getStore,
  getResources,
  getResourceMap,
  getFleets,
  getShips,
  getRepairs,
  getQuests,
  getBasic,
  getTime,
  fleetMission,
  getDockStatus,
  RESOURCE_NAMES,
}

'use strict'

/**
 * Whose fleets are these?
 *
 * `poi.getFleets()` refuses to answer until this *game* session's `api_port/port` has arrived, because
 * poi's store keeps the previous session's fleets through a game reload — the login screen would
 * otherwise look like a running game.
 *
 * The lifetime that broke is the other one: poi can reload a single plugin (its own off/on,
 * `reloadPlugin`) without touching the game at all.  The module state reset with it, `getFleets()`
 * answered "no fleets" for a game that was plainly running, and the engine concluded the login screen
 * was showing — measured, it pressed the login button ten times into a live 母港 screen and every flow
 * then refused to run until the game was opened again.
 *
 * So the answer has to survive a plugin reload and still die with the game page.  These tests pin both
 * halves: a `window` marker for the reload, `game.start` for the game.
 */

const assert = require('assert')
const path = require('path')

const POI = require.resolve('../src/poi')

let passed = 0
function test(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`  ok  ${name}`)
  } catch (err) {
    console.error(`FAIL  ${name}`)
    throw err
  }
}

/* ---------------------------------------------------------------- *
 * a window, just real enough
 * ---------------------------------------------------------------- */

function makeWindow(store) {
  const listeners = new Map()
  return {
    store,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set())
      listeners.get(type).add(fn)
    },
    removeEventListener(type, fn) {
      const set = listeners.get(type)
      if (set) set.delete(fn)
    },
    dispatchEvent(event) {
      const set = listeners.get(event.type)
      if (set) for (const fn of Array.from(set)) fn(event)
      return true
    },
    count(type) {
      const set = listeners.get(type)
      return set ? set.size : 0
    },
    getStore(key) {
      return key ? store[key] : store
    },
  }
}

/** Load a fresh copy of the module, the way poi does when it reloads a plugin. */
function loadFresh() {
  delete require.cache[POI]
  // eslint-disable-next-line global-require
  return require('../src/poi')
}

const fleets = [{ api_id: 1 }, { api_id: 2 }]

function reset() {
  delete global.window
  delete require.cache[POI]
}

console.log('舰队数据的会话归属')

test('a fresh plugin refuses the fleets already in the store', () => {
  reset()
  global.window = makeWindow({ 'info.fleets': fleets })
  const poi = loadFresh()
  // no `api_port/port` seen by *this* copy: this is the login-screen case the flag exists for
  assert.deepStrictEqual(poi.getFleets(), [], 'nothing is claimed before the port packet arrives')
})

test('the port packet makes them visible', () => {
  const poi = loadFresh()
  poi.installBus()
  global.window.dispatchEvent({ type: 'game.response', detail: { path: 'api_port/port' } })
  assert.strictEqual(poi.getFleets().length, 2, 'the fleets are ours now')
})

test('they stay visible after the plugin is reloaded', () => {
  // the reload poi does on its own: drop the module, require it again, game untouched
  const reloaded = loadFresh()
  assert.deepStrictEqual(reloaded.getFleets().map(f => f.api_id), [1, 2], 'a reload is not a new game')
})

test('and a game reload hides them again', () => {
  const reloaded = loadFresh()
  reloaded.installBus()
  global.window.dispatchEvent({ type: 'game.start' })
  assert.deepStrictEqual(reloaded.getFleets(), [], 'the store is stale until the next port packet')
  // the copy that was live before the game reload must agree
  const after = loadFresh()
  assert.deepStrictEqual(after.getFleets(), [], 'the marker is gone for the next copy too')
})

test('a later port packet brings them back', () => {
  const poi = loadFresh()
  poi.installBus()
  global.window.dispatchEvent({ type: 'game.response', detail: { path: 'api_port/port' } })
  assert.strictEqual(poi.getFleets().length, 2)
})

test('unloading takes the window listeners off', () => {
  const poi = loadFresh()
  // earlier cases left their own copies' listeners behind — which is exactly the leak this covers,
  // so measure the delta rather than the total
  const before = global.window.count('game.response')
  const beforeStart = global.window.count('game.start')
  poi.installBus()
  assert.strictEqual(global.window.count('game.response'), before + 1, 'installed')
  const seen = []
  poi.onResponse(detail => seen.push(detail.path))
  poi.uninstallBus()
  assert.strictEqual(global.window.count('game.response'), before, 'the response listener is gone')
  assert.strictEqual(global.window.count('game.start'), beforeStart, 'and the game.start one is not left behind either')
  global.window.dispatchEvent({ type: 'game.response', detail: { path: 'api_port/port' } })
  assert.deepStrictEqual(seen, [], 'a dead copy does not keep reading responses')
})

test('a reloaded plugin can install the bus again', () => {
  // `uninstallBus` has to clear the flag, or the new copy would refuse to subscribe at all
  const poi = loadFresh()
  const before = global.window.count('game.response')
  poi.installBus()
  assert.strictEqual(global.window.count('game.response'), before + 1, 'subscribed once more')
})

reset()

console.log(`\n${passed} tests passed`)

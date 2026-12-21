'use strict'

const assert = require('assert')
const fs = require('fs')
const path = require('path')
const png = require('../src/vision/png')
function stub(name, exports) {
  const filename = require.resolve('../src/' + name)
  require.cache[filename] = { filename, loaded: true, exports }
}

const blank = { width: 1200, height: 720, data: Buffer.alloc(1200 * 720 * 4) }
const hub = { ...blank, data: Buffer.from(blank.data) }
const patch = png.decode(fs.readFileSync(path.join(__dirname, '../assets/templates/factory-hub.png')))
for (let y = 0; y < patch.height; y += 1) {
  const start = y * patch.width * 4
  hub.data.set(patch.data.slice(start, start + patch.width * 4), ((324 + y) * 1200 + 306) * 4)
}
function stamp(frame, name, x, y) {
  const tile = png.decode(fs.readFileSync(path.join(__dirname, '../assets/templates', name + '.png')))
  for (let i = 0; i < tile.height; i += 1) {
    const offset = i * tile.width * 4
    frame.data.set(tile.data.slice(offset, offset + tile.width * 4), ((y + i) * 1200 + x) * 4)
  }
}
const acquired = { ...blank, data: Buffer.from(blank.data) }
stamp(acquired, 'factory-acquired', 977, 493)
stamp(hub, 'factory-complete', 621, 196)
stamp(hub, 'factory-complete', 621, 316)
// The pickup page when its GET! badge does not match the template (live 2026-12-15: 北上).
// Every sampled pixel is painted so it still counts as a real picture, not a blank frame.
const bare = { ...blank, data: Buffer.from(blank.data) }
for (let i = 0; i < bare.data.length; i += 4 * 379) bare.data[i] = (i / (4 * 379)) % 2 ? 240 : 20
let reveal = false
let bareBadge = false
let swallowed = true
let delay = 0
let full = false
let stale = false
const clicks = []
const docks = [{ api_state: 2 }, { api_state: 0 }]
let selected
let screen = 'port'
let covered = false
let reports = 0
let claims = 0
let prepared = false
const board = [{ no: 608, type: 1, state: 2 }]
const saved = {}
let pickup = false
let master = true
stub('poi', { getBasic: () => ({ api_member_id: 1, api_max_chara: 1 }), getShips: () => full ? { 1: {} } : {}, getStore: () => docks, onceResponse: async () => ({}) })
stub('settings', { settings: { get: () => ({ master }), readData: key => saved[key], writeData: (key, value) => { saved[key] = value } } })
stub('log', { log: { info() {}, warn() {}, debug() {} } })
stub('pacing', { pause: async () => {} })
stub('util', { sleep: async () => {} })
stub('ui-anchors', { grabFrame: async () => {
  if (screen !== 'factory' || covered) return blank
  if (delay > 0) { delay -= 1; return blank }
  return reveal ? (bareBadge ? bare : acquired) : hub
} })
stub('expedition-flow', {
  apiScreen: () => ({ screen, at: Date.now() }),
  clearPendingReports: async options => {
    assert.strictEqual(screen, 'port')
    assert.strictEqual(options.portOnly, true)
    reports += 1
    return { ok: true }
  },
  portIsShowing: async () => screen === 'port',
  sidebarHomeShowing: async () => screen === 'factory',
  returnToPort: async () => {
    assert.ok(pickup, 'unexpected trip to port')
    screen = 'port'
    return { ok: true }
  },
})
stub('quest-data', { STATE: { IN_PROGRESS: 2, COMPLETED: 3 }, known: () => board })
stub('quest-flow', {
  refreshQuestList: async () => ({ ok: true, quests: board }),
  leaveQuestScreen: async () => ({ ok: true }),
  beginQuestVisit: () => { prepared = true },
  currentBoard: async () => screen === 'quest' ? { ok: true, quests: board } : null,
  locate: () => ({ tab: 'daily' }),
  readTab: async () => ({ ok: true, quests: board }),
  claimReward: async () => ({ ok: ++claims > 1, reason: 'simulated reward failure' }),
})
stub('bridge', {
  hoverAway: async () => {}, assertNotStopped() {},
  clickGameDirect: async (x, y) => {
    clicks.push([x, y])
    if (x === 394) screen = 'factory'
    if (x === 933 && (y === 257 || y === 374)) selected = Number(y === 374)
    if (x === 1044) {
      assert.strictEqual(docks[selected].api_state, 0)
      docks[selected].api_state = 2
      docks[selected].api_complete_time = Date.now() + (selected + 1) * 60000
    }
    if (x === 1106) selected = Number(y === 385)
    if (x === 719) docks[selected].api_state = 3
    if (x === 935) {
      assert.ok(!reveal)
      const i = Number(y === 384)
      assert.ok(docks[i].api_state === 3 || (docks[i].api_state === 2 && docks[i].api_complete_time <= Date.now()))
      if (stale) return
      docks[i].api_state = 0
      reveal = true
      delay = 3
    }
    if (x === 300 && reveal) {
      if (swallowed) swallowed = false
      else reveal = false
    }
    if (x === 835) {
      assert.ok(prepared)
      screen = 'quest'
      board[0].state = 3
    }
  },
})
const factory = require('../src/factory-flow')
async function run() {
  assert.strictEqual((await factory.runStep()).step, 'fd4-build1')
  assert.strictEqual(screen, 'factory')
  covered = true
  const before = clicks.length
  assert.strictEqual((await factory.runStep()).ok, false)
  assert.strictEqual(clicks.length, before)
  covered = false
  for (const step of ['fd4-speedup', 'fd4-wait', 'fd4-receive', 'fd4-build2']) {
    const result = await factory.runStep()
    assert.ok(result.ok, result.reason)
    assert.strictEqual(result.step, step)
    assert.strictEqual(screen, 'factory')
  }
  const failed = await factory.runStep()
  assert.strictEqual(failed.ok, false)
  assert.strictEqual(failed.step, 'fd4-claim')
  assert.strictEqual(factory.progress().step, 'fd4-claim')
  assert.strictEqual((await factory.runStep()).ok, true)
  assert.strictEqual(factory.progress().step, 'fd5-accept')
  assert.strictEqual(claims, 2)
  assert.strictEqual(clicks.filter(([x]) => x === 394).length, 1)
  assert.strictEqual(clicks.filter(([x]) => x === 1044).length, 3)
  assert.strictEqual(clicks.filter(([x]) => x === 835).length, 1)
  assert.strictEqual(clicks.filter(([x]) => x === 1106).length, 2)
  assert.deepStrictEqual(clicks.filter(([x]) => x === 935), [[935, 265], [935, 384]])
  assert.strictEqual(clicks.filter(([x]) => x === 300).length, 3)
  assert.strictEqual(reveal, false)

  // Keep both natural builds after the chain resets. Only one has reached its timer.
  factory.reset()
  assert.deepStrictEqual(factory.duePickups(), [])
  const realNow = Date.now
  const time = realNow()
  const original = JSON.parse(JSON.stringify(saved))
  Date.now = () => time + 90000
  assert.deepStrictEqual(factory.duePickups(), [0])
  screen = 'port'
  pickup = true
  clicks.length = 0
  master = false
  await factory.collectPending()
  assert.deepStrictEqual(clicks, [])
  master = true
  assert.ok((await factory.collectPending()).ok)
  assert.strictEqual(screen, 'port')
  assert.deepStrictEqual(clicks.filter(([x]) => x === 935 || x === 1106), [[935, 265]])
  Date.now = () => time + 150000
  assert.deepStrictEqual(factory.duePickups(), [1])
  assert.ok((await factory.collectPending()).ok)
  assert.deepStrictEqual(factory.duePickups(), [])
  assert.deepStrictEqual(clicks.filter(([x]) => x === 935 || x === 1106), [[935, 265], [935, 384]])
  Object.assign(saved, original)
  docks[1].api_state = 2
  docks[1].api_complete_time = time + 140000 // different order in the same dock
  assert.deepStrictEqual(factory.duePickups(), [])
  Date.now = realNow
  pickup = false
  assert.strictEqual(reports, 3)

  // Resume with the first pickup overlay still present, only dock two left.
  board[0].state = 2
  screen = 'factory'
  docks[0].api_state = 0
  docks[1].api_state = 3
  factory.reset()
  reveal = true
  clicks.length = 0
  full = true
  assert.match((await factory.runStep()).reason, /舰位已满/)
  assert.deepStrictEqual(clicks.splice(0), [[300, 180]])
  full = false
  stale = true
  assert.match((await factory.runStep()).reason, /状态刷新/)
  assert.deepStrictEqual(clicks.splice(0), [[935, 384]])
  stale = false
  assert.strictEqual((await factory.runStep()).ok, true)
  assert.deepStrictEqual(clicks, [[935, 384], [300, 180]])
  assert.strictEqual(factory.progress().step, 'fd4-build2')
  assert.strictEqual(reports, 3)

  // Pickup page whose GET! badge never matches the template (live: 北上): the flow must still
  // dismiss it and get back to the hub instead of failing after 20 polls.
  board[0].state = 2
  screen = 'factory'
  docks[0].api_state = 0
  docks[1].api_state = 3
  factory.reset()
  reveal = true
  bareBadge = true
  clicks.length = 0
  const bareResult = await factory.runStep()
  assert.strictEqual(bareResult.ok, true, bareResult.reason)
  assert.strictEqual(bareResult.step, 'fd4-receive')
  assert.strictEqual(reveal, false)
  assert.deepStrictEqual(clicks, [[300, 180], [935, 384], [300, 180]])
  // Both docks still say building on entry. Wait without failing, then pick up before building.
  screen = 'port'
  board[0].no = 606
  factory.reset()
  clicks.length = 0
  for (const dock of docks) Object.assign(dock, { api_state: 2, api_complete_time: Date.now() + 60000 })
  assert.strictEqual((await factory.runStep()).waiting, true)
  assert.deepStrictEqual(clicks, [])
  for (const dock of docks) dock.api_complete_time = Date.now() - 5000
  await factory.runStep()
  assert.deepStrictEqual(clicks.filter(([x]) => [935, 1044, 1106].includes(x)).map(([x]) => x), [935, 935, 1044])
  console.log('factory visit tests passed')
}
run().catch(err => { console.error(err); process.exitCode = 1 })

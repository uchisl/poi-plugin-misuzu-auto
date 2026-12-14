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
const clicks = []
const docks = [{ api_state: 2 }, { api_state: 0 }]
let selected
let screen = 'port'
let covered = false
let claims = 0
let prepared = false
const board = [{ no: 608, type: 1, state: 2 }]
stub('poi', { getStore: () => docks, onceResponse: async () => ({}) })
stub('settings', { settings: { get: () => ({ master: true }) } })
stub('log', { log: { info() {}, warn() {}, debug() {} } })
stub('pacing', { pause: async () => {} })
stub('util', { sleep: async () => {} })
stub('ui-anchors', { grabFrame: async () => screen === 'factory' && !covered ? hub : blank })
stub('expedition-flow', {
  apiScreen: () => ({ screen, at: Date.now() }),
  portIsShowing: async () => screen === 'port',
  sidebarHomeShowing: async () => screen === 'factory',
  returnToPort: async () => { throw new Error('unexpected trip to port') },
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
    }
    if (x === 1106) selected = Number(y === 385)
    if (x === 719) docks[selected].api_state = 3
    if (x === 933 && y === 290) docks[0].api_state = 0
    if (x === 935 && y === 384) docks[1].api_state = 0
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
  console.log('3 tests passed')
}
run().catch(err => { console.error(err); process.exitCode = 1 })

'use strict'

const assert = require('assert')
const fs = require('fs')
const path = require('path')
const png = require('../src/vision/png')
const handlers = []
const clicks = []
const blank = { width: 1200, height: 720, data: Buffer.alloc(1200 * 720 * 4) }
const sidebar = { ...blank, data: Buffer.from(blank.data) }
const patch = png.decode(fs.readFileSync(path.join(__dirname, '../assets/templates/sidebar-home.png')))
for (let y = 0; y < patch.height; y += 1) {
  const start = y * patch.width * 4
  sidebar.data.set(patch.data.slice(start, start + patch.width * 4), ((344 + y) * 1200 + 88) * 4)
}

let frame = blank
let atPort = false
let delay = -1
function emit(path, body = {}) {
  handlers.forEach(fn => fn({ path, body }))
}
function stub(name, exports) {
  const filename = require.resolve('../src/' + name)
  require.cache[filename] = { filename, loaded: true, exports }
}
let mission = 0
stub('poi', {
  onResponse: fn => handlers.push(fn), getFleets: () => [{ api_id: 4 }],
  fleetMission: () => ({ state: mission }),
  onceResponse: async () => ({ body: { api_quest_name: 'test' } }),
})
stub('settings', { settings: { get: () => ({ master: true }) } })
stub('quest-data', { questDay: require('../src/quest-data').questDay, normalise: x => x, remember() {} })
stub('log', { log: { info() {}, warn() {}, debug() {} } })
stub('bridge', {
  hoverAway: async () => {},
  assertNotStopped() {},
  clickGameDirect: async (x, y) => {
    clicks.push([x, y])
    if (mission === 2 && atPort) mission = 0
  },
})
stub('ui-anchors', {
  ready: name => name === 'port.sortie',
  grabFrame: async () => frame,
  verify: async () => ({ ok: atPort }),
})
stub('pacing', { pause: async () => {
  if (clicks.length && delay > 0 && --delay === 0) {
    frame = blank
    atPort = true
    emit('api_port/port')
  }
} })
const nav = require('../src/expedition-flow')
const quests = require('../src/quest-flow')
const factory = require('../src/factory-flow')
const strict = { verifiedOnly: true }

async function run() {
  quests.installQuestWatcher()
  emit('api_get_member/questlist', { api_list: [{ no: 605 }] })
  assert.strictEqual(await quests.screenOpen(), true)
  const now = Date.now
  try {
    Date.now = () => now() + 86400000
    assert.strictEqual(await quests.currentBoard(), null)
    assert.strictEqual((await quests.readTab('daily')).ok, false)
    assert.deepStrictEqual(clicks, [])
  } finally {
    Date.now = now
  }
  emit('api_port/port')
  atPort = true
  assert.strictEqual((await quests.readTab('daily')).ok, false)
  assert.deepStrictEqual(clicks, [])

  // Supply sends no new API. Only the sidebar label proves a home press is safe.
  atPort = false
  frame = sidebar
  delay = 4
  assert.strictEqual((await nav.returnToPort(1, strict)).ok, true)
  assert.deepStrictEqual(clicks.splice(0), [[107, 386]])

  // A missed port template must never turn the same coordinate into a supply click.
  atPort = false
  assert.strictEqual((await nav.returnToPort(1, strict)).ok, false)
  assert.deepStrictEqual(clicks, [])

  emit('api_get_member/questlist', { api_list: [{ no: 605 }] })
  delay = 5
  assert.strictEqual((await quests.leaveQuestScreen()).ok, true)
  assert.deepStrictEqual(clicks.splice(0), [[100, 695]])

  // The development already succeeded. Retry navigation without replaying it.
  quests.refreshQuestList = async () => ({ ok: true, quests: [] })
  quests.leaveQuestScreen = async () => ({ ok: true })
  require('../src/quest-data').known = () => [{ no: 605, state: 2 }]
  require('../src/quest-data').STATE = { IN_PROGRESS: 2, COMPLETED: 3, UNSELECTED: 1 }
  let actions = 0
  factory.CHAIN[1].run = async () => {
    actions += 1
    return { ok: true, home: { ok: false } }
  }
  assert.strictEqual((await factory.runStep()).step, 'return-home')
  atPort = false
  assert.strictEqual((await factory.runStep()).ok, false)
  assert.strictEqual(actions, 1)
  assert.deepStrictEqual(clicks, [])
  assert.strictEqual(factory.progress().step, 'return-home')
  atPort = true
  assert.strictEqual((await factory.runStep()).step, 'return-home')
  assert.strictEqual(factory.progress().step, 'fd1-claim')
  assert.strictEqual(actions, 1)
  assert.deepStrictEqual(clicks, [])
  mission = 2
  emit('api_port/port')
  const reports = await nav.clearPendingReports({ portOnly: true })
  assert.strictEqual(reports.ok, true)
  assert.strictEqual(reports.cleared, 1)
  assert.strictEqual(mission, 0)
  assert.ok(clicks.length && clicks.every(([x, y]) => x === nav.REPORT_TAP.gx && y === nav.REPORT_TAP.gy))
  clicks.length = 0
  assert.strictEqual((await nav.recall(4, { portOnly: true })).ok, true)
  assert.deepStrictEqual(clicks, [])
  mission = 2
  atPort = false
  emit('api_get_member/preset_dev_items')
  assert.strictEqual((await nav.clearPendingReports({ portOnly: true })).ok, false)
  assert.deepStrictEqual(clicks, [])
  console.log('8 tests passed')
}
run().catch(err => { console.error(err); process.exitCode = 1 })

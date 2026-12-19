'use strict'

const assert = require('assert')
function stub(name, exports) {
  const filename = require.resolve('../src/' + name)
  require.cache[filename] = { filename, loaded: true, exports }
}

const clicks = []
let packet
let port = true
let inFactory = false
let claimingFd3 = false
let confirmation = false
let pager = null
let history = []
const fd2 = { no: 606, type: 1, state: 3 }
const fd3 = { no: 607, type: 1, state: 1 }
const frame = { width: 1200, height: 720, data: Buffer.alloc(1200 * 720 * 4) }
function list(...quests) {
  packet({ path: 'api_get_member/questlist', body: { api_list: quests } })
}
stub('poi', {
  onResponse: fn => { packet = fn },
  getFleets: () => [],
  onceResponse: async () => ({}),
})
stub('quest-data', {
  questDay: require('../src/quest-data').questDay,
  normalise: q => q, known: () => history, label: q => String(q.no),
  STATE: { UNSELECTED: 1, IN_PROGRESS: 2, COMPLETED: 3 },
  remember: rows => {
    for (const row of rows) history = history.filter(q => q.no !== row.no).concat(row)
  },
})
stub('settings', { settings: { get: () => ({ master: true }) } })
stub('log', { log: { info() {}, debug() {}, warn() {} } })
stub('util', { sleep: async () => {} })
stub('pacing', { pause: async () => {} })
stub('ui-anchors', { grabFrame: async () => frame })
stub('formation-pager', { readPager: () => pager, slotForPage: () => 1 })
stub('quest-confirm', { confirmShowing: async () => ({ ok: confirmation, score: Number(confirmation) }) })
stub('sortie-flow', { portIsShowing: async () => port })
stub('expedition-flow', {
  clearPendingReports: async () => ({ ok: true }),
  portIsShowing: async () => port, sidebarHomeShowing: async () => inFactory,
  apiScreen: () => ({ screen: port ? 'port' : inFactory ? 'factory' : 'quest', at: Date.now() }),
  waitForVisiblePort: async () => port,
})
stub('bridge', {
  assertNotStopped() {}, hoverAway: async () => {},
  clickGameDirect: async (x, y) => {
    clicks.push([x, y])
    if (x === 394 && y === 509) {
      port = false
      inFactory = true
    } else if (x === 835 && y === 70) {
      inFactory = false
      claimingFd3 = true
      list({ ...fd3, state: 3 }, { no: 608, type: 1, state: 1 })
    } else if (claimingFd3 && x === 600 && y === 200) {
      confirmation = true
    } else if (claimingFd3 && x === 600 && y === 600) {
      confirmation = false
      claimingFd3 = false
      list({ no: 608, type: 1, state: 1 })
    } else if (x === 850 && y === 75) {
      port = false
      list(fd2, fd3)
    } else if (x === 600 && y === 200 && !history.some(q => q.no === 607 && q.state === 2)) {
      if (clicks.some(point => point[1] === 600)) list({ ...fd3, state: 2 })
      else confirmation = true
    } else if (x === 600 && y === 600) {
      confirmation = false
      list(fd3)
    } else if (x === 100 && y === 695) {
      port = true
      packet({ path: 'api_port/port' })
    }
  },
})
const quests = require('../src/quest-flow')
const factory = require('../src/factory-flow')
async function run() {
  const claim = await factory.runStep()
  assert.ok(claim.ok, claim.reason)
  assert.strictEqual(claim.step, 'fd2-claim')
  assert.deepStrictEqual(clicks, [[850, 75], [100, 550], [100, 285], [600, 200], [600, 600]])
  const accept = await factory.runStep()
  assert.ok(accept.ok, accept.reason)
  assert.strictEqual(accept.step, 'fd3-accept')
  // FD3 moved from row two to row one. The next press must be that row.
  assert.deepStrictEqual(clicks.slice(5), [[600, 200], [100, 695]])
  assert.strictEqual(factory.progress().step, 'fd3-develop3')

  // Simulate the active concentrated-development switch and the factory sidebar.
  const paint = (left, top, right, bottom, color) => {
    for (let y = top; y <= bottom; y += 1) {
      for (let x = left; x <= right; x += 1) frame.data.set(color, (y * 1200 + x) * 4)
    }
  }
  paint(500, 500, 850, 680, [229, 211, 195, 255])
  paint(622, 579, 758, 607, [34, 143, 144, 255])
  paint(664, 586, 730, 600, [250, 245, 240, 255])
  paint(628, 581, 652, 605, [200, 240, 240, 255])
  clicks.length = 0
  const developed = await factory.runStep()
  assert.ok(developed.ok, developed.reason)
  assert.strictEqual(developed.step, 'fd3-develop3')
  assert.deepStrictEqual(clicks.slice(clicks.findIndex(([x]) => x === 1044)), [
    [1044, 650], [300, 180], [835, 70], [100, 550], [100, 285], [600, 200], [600, 600],
  ])
  assert.strictEqual(factory.progress().step, 'fd4-accept')
  assert.strictEqual((await quests.currentBoard()).quests[0].no, 608)
  await quests.leaveQuestScreen()
  clicks.length = 0
  await new Promise(resolve => setTimeout(resolve, 5))
  await quests.openQuestScreen()
  await quests.readTab('daily')
  list(fd3)
  assert.deepStrictEqual((await quests.readTab('daily')).quests, [fd3])
  assert.deepStrictEqual(clicks.splice(0), [[850, 75], [100, 550], [100, 285]])

  // A manual switch can change the button without generating a list packet.
  frame.data.fill(255, 270 * 1200 * 4, 300 * 1200 * 4)
  await quests.readTab('daily')
  assert.deepStrictEqual(clicks.splice(0), [[100, 285]])

  pager = { leftPage: 1, currentPage: 0 }
  assert.strictEqual((await quests.goToPage(2)).ok, false)
  assert.deepStrictEqual(clicks, [])
  pager = { leftPage: 1, currentPage: 1 }
  assert.strictEqual((await quests.goToPage(2)).ok, false)
  assert.deepStrictEqual(clicks, [[610, 695]])
  console.log('6 tests passed')
}
run().catch(err => { console.error(err); process.exitCode = 1 })

'use strict'

/**
 * Tests for the in-game page filter.
 *
 * Two halves, because the feature has two halves:
 *
 *   - `game-filter` (the plugin side) turns a deck draft into a payload and pushes it into the
 *     `/kcs2` frame;
 *   - `game-filter-runtime` (the page side) wraps the client's own list filters so 編成 and 改装
 *     only offer what the plan needs.
 *
 * The runtime is exercised for real against a fake PIXI stage: `_filter` is called with a roster
 * and the answer is checked.  That is the whole point of the feature — the plan's ships must come
 * back in plan order, so row 1 is slot 1.
 */

const assert = require('assert')
const fs = require('fs')
const path = require('path')

const SRC = path.join(__dirname, '..', 'src')
const gameFilter = require('../src/game-filter')
const { gameFilterRuntime } = require('../src/game-filter-runtime')

let passed = 0
const pending = []
function test(name, fn) {
  try {
    const out = fn()
    if (out && typeof out.then === 'function') {
      pending.push(
        out.then(() => {
          passed += 1
          console.log(`  ok  ${name}`)
        }),
      )
      return
    }
    passed += 1
    console.log(`  ok  ${name}`)
  } catch (err) {
    console.error(`FAIL  ${name}`)
    throw err
  }
}

// ---------------------------------------------------------------- plugin side

console.log('plan payload')

test('a deck draft becomes a plan with one entry per filled slot', () => {
  const plan = gameFilter.buildPlan({
    ships: [12094, 0, 6440],
    equips: [[1, 2], [], [3]],
    masterIdOf: id => (id === 12094 ? 501 : 502),
    nameOf: id => `#${id}`,
  })
  assert.strictEqual(plan.length, 2, 'the empty slot is not a ship')
  assert.deepStrictEqual(
    plan.map(s => s.rosterId),
    [12094, 6440],
  )
  // slot numbers are the *plan* order, which is what the picker rows will be
  assert.deepStrictEqual(
    plan.map(s => s.slot),
    [1, 2],
  )
  assert.strictEqual(plan[0].masterId, 501)
  assert.strictEqual(plan[0].name, '#12094')
})

test('equipment lists are padded to seven slots (six + 補強増設)', () => {
  const plan = gameFilter.buildPlan({ ships: [1], equips: [[9]] })
  assert.strictEqual(plan[0].equips.length, 7)
  assert.strictEqual(plan[0].equips[0], 9)
  assert.strictEqual(plan[0].equips[6], 0)
})

test('an empty or malformed draft yields an empty plan instead of throwing', () => {
  assert.deepStrictEqual(gameFilter.buildPlan(null), [])
  assert.deepStrictEqual(gameFilter.buildPlan({ ships: [0, -1, 'x'] }), [])
  assert.deepStrictEqual(gameFilter.buildPlan({}), [])
})

test('the version follows the runtime source, so an edit forces a re-install', () => {
  const crypto = require('crypto')
  const expected = `kanauto-${crypto.createHash('sha1').update(gameFilterRuntime.toString()).digest('hex').slice(0, 8)}`
  assert.strictEqual(gameFilter.VERSION, expected)
})

test('with no game page open nothing is pushed and the reason says so', async () => {
  const res = await gameFilter.push([{ rosterId: 1, equips: [] }])
  assert.strictEqual(res.ok, false)
  assert.match(res.reason, /游戏画面/)
})

console.log('page-side safety')

const runtimeSource = gameFilterRuntime.toString()

test('the runtime is self-contained (it is shipped as source, not as a module)', () => {
  assert.doesNotMatch(runtimeSource, /\brequire\s*\(/, 'no require: it runs in the game page')
  assert.doesNotMatch(runtimeSource, /\bmodule\.exports\b/)
  // everything it needs is reached through window/document, which the page provides
  assert.match(runtimeSource, /window/)
})

test('the runtime sends nothing: no request API and no game endpoint is named', () => {
  for (const banned of ['XMLHttpRequest', 'fetch(', 'api_req_', 'api_get_member', 'WebSocket', 'navigator.sendBeacon']) {
    assert.ok(!runtimeSource.includes(banned), `the runtime must not reference ${banned}`)
  }
})

test('it wraps the two client filters and nothing that presses a button', () => {
  assert.match(runtimeSource, /_filter/, '編成 ship list')
  assert.match(runtimeSource, /_genFilterAndSortSlotItems/, '改装 equipment list')
  // a click of our own is the one thing this must never do
  assert.doesNotMatch(runtimeSource, /\.emit\(|dispatchEvent|onClickShip\s*=|onClickItem\s*=/)
})

// ---------------------------------------------------------------- page side

/**
 * A fake game page, just enough for the runtime: a canvas, PIXI with the two prototypes it hooks,
 * and a document that can hold the badge.
 */
function fakePage() {
  const canvas = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 1200, height: 720 }) }
  const body = { appendChild() {}, removeChild() {} }
  const doc = {
    querySelectorAll: sel => (sel === 'canvas' ? [canvas] : []),
    createElement: () => ({ style: {}, setAttribute() {}, textContent: '', parentNode: null }),
    body,
    getElementById: () => null,
  }
  const PIXI = {
    Container: { prototype: { addChild() {} } },
    WebGLRenderer: { prototype: { render() {} } },
  }
  const page = {
    window: {
      PIXI,
      setTimeout: fn => {
        fn()
        return 0
      },
      setInterval: () => 0,
      clearInterval: () => {},
      getComputedStyle: () => ({ zoom: 1 }),
    },
    document: doc,
  }
  return page
}

/** Run the runtime in the fake page, the same way the plugin ships it there. */
function runRuntime(payload) {
  const page = fakePage()
  const previousWindow = global.window
  const previousDocument = global.document
  global.window = page.window
  global.document = page.document
  try {
    const result = gameFilterRuntime(payload)
    return { result, page }
  } finally {
    global.window = previousWindow
    global.document = previousDocument
  }
}

/** A stand-in for the client's TaskChoiceShip: one method, one prototype. */
function makeShipTaskClass(roster) {
  function TaskChoiceShip() {
    this.ships = []
    this._pageIndex = 0
  }
  TaskChoiceShip.prototype._filter = function () {
    return roster.slice()
  }
  TaskChoiceShip.prototype.start = function () {
    this.shipChoiceView = { _destroyed: false, getFilterStatus: () => 0, onClickSelectAll() {}, onClickFilter() {} }
    return this
  }
  TaskChoiceShip.prototype.hide = function () {}
  TaskChoiceShip.prototype._calcPageCount = n => Math.max(1, Math.ceil(n / 10))
  return TaskChoiceShip
}

console.log('runtime: 編成 ship filter')

test('the picker is left alone while the filter is off', () => {
  const roster = [{ memID: 11 }, { memID: 22 }, { memID: 33 }]
  const Cls = makeShipTaskClass(roster)
  const page = fakePage()
  const previousWindow = global.window
  const previousDocument = global.document
  global.window = page.window
  global.document = page.document
  try {
    gameFilterRuntime({ version: 'test-off', enabled: false, ships: [{ rosterId: 22, equips: [] }] })
    // opening the picker is what installs the hooks
    const parent = { taskChangeShip: { taskChoiceShip: new Cls() } }
    page.window.PIXI.Container.prototype.addChild.call(parent, {
      _destroyed: false,
      getFilterStatus: () => 0,
      onClickSelectAll() {},
    })
    const task = new Cls()
    assert.deepStrictEqual(task._filter(roster), roster, 'off means untouched')
  } finally {
    global.window = previousWindow
    global.document = previousDocument
  }
})

test('with the filter on, only the plan ships survive, in plan order', () => {
  const roster = [
    { memID: 11, mstID: 100 },
    { memID: 22, mstID: 200 },
    { memID: 33, mstID: 300 },
    { memID: 44, mstID: 400 },
  ]
  const Cls = makeShipTaskClass(roster)
  const page = fakePage()
  const previousWindow = global.window
  const previousDocument = global.document
  global.window = page.window
  global.document = page.document
  try {
    const res = gameFilterRuntime({
      version: 'test-on',
      enabled: true,
      // plan order is 44, 11 — the opposite of roster order
      ships: [
        { rosterId: 44, equips: [] },
        { rosterId: 11, equips: [] },
      ],
    })
    assert.strictEqual(res.ok, true, res.reason)
    const parent = { taskChangeShip: { taskChoiceShip: new Cls() } }
    page.window.PIXI.Container.prototype.addChild.call(parent, {
      _destroyed: false,
      getFilterStatus: () => 0,
      onClickSelectAll() {},
    })
    const task = new Cls()
    const rows = task._filter(roster)
    assert.deepStrictEqual(
      rows.map(s => s.memID),
      [44, 11],
      'plan order, so row 1 is slot 1',
    )
    const status = page.window.__kanauto_filter.status()
    assert.strictEqual(status.plan, 2)
    assert.deepStrictEqual(status.shipMeta, { total: 4, shown: 2, excluded: 0 })
  } finally {
    global.window = previousWindow
    global.document = previousDocument
  }
})

test('a ship already in the deck is not offered, so row 1 is a ship that can go in', () => {
  const roster = [
    { memID: 11, mstID: 100 },
    { memID: 22, mstID: 200 },
    { memID: 33, mstID: 300 },
  ]
  const Cls = makeShipTaskClass(roster)
  const page = fakePage()
  const previousWindow = global.window
  const previousDocument = global.document
  global.window = page.window
  global.document = page.document
  try {
    // 11 is already in slot 1; the plan still lists it first because the plan describes the
    // whole deck.  Without the exclusion, row 1 is 11 and the automation composes it twice.
    gameFilterRuntime({
      version: 'test-exclude',
      enabled: true,
      ships: [
        { rosterId: 11, equips: [] },
        { rosterId: 22, equips: [] },
      ],
      exclude: [11],
    })
    const parent = { taskChangeShip: { taskChoiceShip: new Cls() } }
    page.window.PIXI.Container.prototype.addChild.call(parent, {
      _destroyed: false,
      getFilterStatus: () => 0,
      onClickSelectAll() {},
    })
    const task = new Cls()
    assert.deepStrictEqual(task._filter(roster).map(s => s.memID), [22], 'the occupied ship takes no row')
    assert.strictEqual(page.window.__kanauto_filter.status().exclude, 1)

    // The deck changes with every placement, so the exclusion has to move with the re-push.
    page.window.__kanauto_filter.setPlan({
      version: 'test-exclude',
      enabled: true,
      ships: [
        { rosterId: 11, equips: [] },
        { rosterId: 22, equips: [] },
      ],
      exclude: [22],
    })
    assert.deepStrictEqual(task._filter(roster).map(s => s.memID), [11], 'the other one is offered now')
  } finally {
    global.window = previousWindow
    global.document = previousDocument
  }
})

test('a plan entry with only a master id matches on it, and a roster id beats it', () => {
  const roster = [
    { memID: 11, mstID: 500 },
    { memID: 22, mstID: 500 },
    { memID: 33, mstID: 600 },
  ]
  const Cls = makeShipTaskClass(roster)
  const page = fakePage()
  const previousWindow = global.window
  const previousDocument = global.document
  global.window = page.window
  global.document = page.document
  try {
    gameFilterRuntime({
      version: 'test-mst',
      enabled: true,
      // no roster id: match the 500 hull, but only one of the two
      ships: [{ rosterId: 22, masterId: 500, equips: [] }],
    })
    const parent = { taskChangeShip: { taskChoiceShip: new Cls() } }
    page.window.PIXI.Container.prototype.addChild.call(parent, {
      _destroyed: false,
      getFilterStatus: () => 0,
      onClickSelectAll() {},
    })
    const task = new Cls()
    assert.deepStrictEqual(
      task._filter(roster).map(s => s.memID),
      [22],
      'the roster id is exact; the master id must not drag in its sister',
    )
  } finally {
    global.window = previousWindow
    global.document = previousDocument
  }
})

/** The client registers the 改装 task by adding its list to the scene; that is what hooks it. */
function mountEquipTask(page, task) {
  const listNode = {
    _destroyed: false,
    _slotItemFilterView: {},
    _changeListSwitch: {},
    _updateLayout() {},
    update() {},
  }
  task._slotitemlist = listNode
  const parent = { _taskChoiceSlotItem: task }
  page.window.PIXI.Container.prototype.addChild.call(parent, listNode)
  return listNode
}

console.log('runtime: 改装 equipment filter')

test('the equipment list keeps only the items that slot needs', () => {
  const items = [
    { api_id: 1, api_slotitem_id: 10 },
    { api_id: 2, api_slotitem_id: 20 },
    { api_id: 3, api_slotitem_id: 10 },
  ]
  function TaskChoiceSlotItem() {
    this._slotitemlist = null
  }
  TaskChoiceSlotItem.prototype._genFilterAndSortSlotItems = function (mode) {
    // mode 0 = 倉庫, mode 1 = other ships
    return mode === 0 ? items.slice() : []
  }
  TaskChoiceSlotItem.prototype._getSource = function () {
    return items
  }
  TaskChoiceSlotItem.prototype.initialize = function (memShipId, slotIndex) {
    this.__ctx = { memShipId, slotIndex }
    return this
  }
  TaskChoiceSlotItem.prototype._start = function () {}
  TaskChoiceSlotItem.prototype._endTask = function () {}

  const page = fakePage()
  const previousWindow = global.window
  const previousDocument = global.document
  global.window = page.window
  global.document = page.document
  try {
    gameFilterRuntime({
      version: 'test-equip',
      enabled: true,
      ships: [{ rosterId: 77, equips: [20] }],
    })
    const task = new TaskChoiceSlotItem()
    mountEquipTask(page, task)
    task.initialize(77, 0)
    const rows = task._genFilterAndSortSlotItems(0, 0, 0)
    assert.deepStrictEqual(
      rows.map(r => r.api_id),
      [2],
      'only 20 is planned for slot 1',
    )
    const status = page.window.__kanauto_filter.status()
    assert.deepStrictEqual(status.equipMeta, { memShipId: 77, slotIndex: 0, targets: 1, shown: 1 })

    // All three have the right name. The first is on a teammate, the third is allocated.
    items[1].api_slotitem_id = 10
    const allocated = gameFilter.buildPlan({ ships: [77], equips: [[{ masterId: 10, instanceId: 3 }]] })
    page.window.__kanauto_filter.setPlan({ enabled: true, ships: allocated })
    assert.deepStrictEqual(task._genFilterAndSortSlotItems(0).map(r => r.api_id), [3])
    assert.strictEqual(page.window.__kanauto_filter.status().equipMeta.instanceId, 3)
    items.pop()
    assert.deepStrictEqual(task._genFilterAndSortSlotItems(0), [])
    assert.strictEqual(page.window.__kanauto_filter.status().equipMeta.shown, 0)
    const ex = []
    ex[6] = { masterId: 10, instanceId: 2 }
    page.window.__kanauto_filter.setPlan({ enabled: true, ships: gameFilter.buildPlan({ ships: [77], equips: [ex] }) })
    task.initialize(77, -1)
    assert.deepStrictEqual(task._genFilterAndSortSlotItems(0).map(r => r.api_id), [2])
    assert.strictEqual(page.window.__kanauto_filter.status().equipMeta.slotIndex, -1)
  } finally {
    global.window = previousWindow
    global.document = previousDocument
  }
})

test('a ship outside the plan keeps its full equipment list', () => {
  const items = [{ api_id: 1, api_slotitem_id: 10 }, { api_id: 2, api_slotitem_id: 20 }]
  function TaskChoiceSlotItem() {
    this._slotitemlist = null
  }
  TaskChoiceSlotItem.prototype._genFilterAndSortSlotItems = () => items.slice()
  TaskChoiceSlotItem.prototype._getSource = () => items
  TaskChoiceSlotItem.prototype.initialize = function (memShipId, slotIndex) {
    this.__ctx = { memShipId, slotIndex }
    return this
  }
  TaskChoiceSlotItem.prototype._start = function () {}
  TaskChoiceSlotItem.prototype._endTask = function () {}

  const page = fakePage()
  const previousWindow = global.window
  const previousDocument = global.document
  global.window = page.window
  global.document = page.document
  try {
    gameFilterRuntime({ version: 'test-other', enabled: true, ships: [{ rosterId: 77, equips: [20] }] })
    const task = new TaskChoiceSlotItem()
    mountEquipTask(page, task)
    task.initialize(999, 0)
    assert.deepStrictEqual(task._genFilterAndSortSlotItems(0, 0, 0), items, 'not our ship, not our business')
  } finally {
    global.window = previousWindow
    global.document = previousDocument
  }
})

console.log('runtime: coexistence with another filter plugin')

test('a second filter plugin is switched off while ours runs, and given back after', () => {
  const page = fakePage()
  page.window.__cb_plan_filter_state = { enabled: true }
  const previousWindow = global.window
  const previousDocument = global.document
  global.window = page.window
  global.document = page.document
  try {
    gameFilterRuntime({ version: 'test-coexist', enabled: true, ships: [{ rosterId: 1, equips: [] }] })
    assert.strictEqual(page.window.__cb_plan_filter_state.enabled, false, 'two filters cannot both run')
    page.window.__kanauto_filter.setEnabled(false)
    assert.strictEqual(page.window.__cb_plan_filter_state.enabled, true, 'turning ours off hands it back')
  } finally {
    global.window = previousWindow
    global.document = previousDocument
  }
})

test('dispose removes the badge, restores the other plugin and deletes itself', () => {
  const page = fakePage()
  page.window.__cb_plan_filter_state = { enabled: true }
  const previousWindow = global.window
  const previousDocument = global.document
  global.window = page.window
  global.document = page.document
  try {
    gameFilterRuntime({ version: 'test-dispose', enabled: true, ships: [{ rosterId: 1, equips: [] }] })
    page.window.__kanauto_filter.dispose()
    assert.ok(!page.window.__kanauto_filter, 'the handle is gone')
    assert.strictEqual(page.window.__cb_plan_filter_state.enabled, true)
  } finally {
    global.window = previousWindow
    global.document = previousDocument
  }
})

test('it refuses to install outside the game frame', () => {
  const previousWindow = global.window
  const previousDocument = global.document
  global.window = { PIXI: {} }
  global.document = { querySelectorAll: () => [] }
  try {
    const res = gameFilterRuntime({ version: 'test-nowhere', enabled: true, ships: [] })
    assert.strictEqual(res.ok, false)
    assert.strictEqual(res.reason, 'not-game-frame')
  } finally {
    global.window = previousWindow
    global.document = previousDocument
  }
})

console.log('runtime: which screen the client is showing')

/**
 * Put a stage in front of the runtime the way the client's renderer does, then ask what is on it.
 *
 * The stage is captured from `render()`, so nothing is known until one render has happened — which
 * is exactly the order the real page runs in.
 */
function screenOf(stage) {
  const { page } = runRuntime({ version: 'test-screen', enabled: false, ships: [] })
  page.window.PIXI.WebGLRenderer.prototype.render.call({}, stage)
  return page.window.__kanauto_filter.screen()
}

test('a bare stage reports no overlay', () => {
  const res = screenOf({ children: [] })
  assert.strictEqual(res.ok, true)
  assert.strictEqual(res.overlay, '')
})

test('the organizer reports 編成', () => {
  const organizer = { children: [], deckLayer: {}, _onClickShipChange() {} }
  const res = screenOf({ children: [{ children: [organizer] }] })
  assert.strictEqual(res.overlay, 'organize')
  assert.strictEqual(res.organize, true)
})

test('the 改装 view reports 改装', () => {
  const remodel = { children: [], _onClickKindaika() {}, _changeSlotItem() {} }
  const res = screenOf({ children: [remodel] })
  assert.strictEqual(res.overlay, 'remodel')
  assert.strictEqual(res.remodel, true)
})

test('an overlay the client has hidden is not reported', () => {
  // The port keeps its furniture and its ring menu alive behind every sub-screen, so presence alone
  // would report two screens at once; only what is actually drawn counts.
  const hidden = { children: [], deckLayer: {}, _onClickShipChange() {}, worldVisible: false }
  const res = screenOf({ children: [hidden] })
  assert.strictEqual(res.overlay, '')
})

test('with no stage yet it says so instead of guessing', () => {
  const { page } = runRuntime({ version: 'test-screen', enabled: false, ships: [] })
  const res = page.window.__kanauto_filter.screen()
  assert.strictEqual(res.ok, false)
  assert.strictEqual(res.reason, 'no-stage')
})

console.log('runtime: the 近代化改修 fodder order')

test('remodel selection reads the active 他 tab, drawn instances and actual powerup batch', () => {
  const { page } = runRuntime({ version: 'test-other', enabled: false, ships: [] })
  const view = {
    _deck_id: null, _pageIndex: 1, mem_ship_id: 22,
    _otherShips: [{ memID: 11 }, { memID: 22 }],
    _miniPager: { textChange_0: { text: '1' }, textChange_1: { text: '2' } },
  }
  view._otherShipList = { parent: view, ITEM_COUNT: 10,
    otherShipListItems: [{ memId: 22 }, { visible: false, memId: 11 }] }
  const scene = { _onClickKindaika() {}, _selectShipView: view,
    _taskKindaika: { memShipId: 22, targetShips: [{ memID: 88 }] } }
  page.window.PIXI.WebGLRenderer.prototype.render.call({}, { children: [scene, { ...scene, worldVisible: false, _selectShipView: {} }] })
  const snapshot = page.window.__kanauto_filter.remodelSelection()
  assert.ok(snapshot.other)
  assert.strictEqual(snapshot.selected, 22)
  assert.strictEqual(snapshot.target, 22)
  assert.deepStrictEqual(Array.from(snapshot.ids), [11, 22])
  assert.deepStrictEqual(Array.from(snapshot.rows), [22, 0])
  assert.deepStrictEqual(Array.from(snapshot.pages), [1, 2, 0])
  assert.deepStrictEqual(Array.from(snapshot.fodder), [88])
  scene._taskKindaika.targetShips = [88, { api_id: 91 }, { memShipId: 92 }, null, 0]
  assert.deepStrictEqual(Array.from(page.window.__kanauto_filter.remodelSelection().fodder), [88, 91, 92])
  scene._taskKindaika.targetShips = [{ mstID: 88 }]
  assert.deepStrictEqual(Array.from(page.window.__kanauto_filter.remodelSelection().fodder), [0])
})

test('powerup confirmation reads the same live task behind a modal, never cached ids', () => {
  const { page } = runRuntime({ version: 'modal', enabled: true, fodderIds: [44] })
  const read = page.window.__kanauto_filter.remodelSelection
  const task = { memShipId: 22, targetShips: [33, 44] }
  const scene = { _onClickKindaika() {}, _selectShipView: { mem_ship_id: 22 }, _taskKindaika: task }
  const stage = { children: [scene] }
  page.window.PIXI.WebGLRenderer.prototype.render.call({}, stage)
  assert(!read('confirm').ok)
  assert.equal(read('prepare').target, 22)
  scene.worldVisible = false
  assert.deepStrictEqual(read('confirm').fodder, [33, 44])
  stage.children = []
  task.targetShips[0] = 55
  assert.deepStrictEqual(read('confirm').fodder, [55, 44])
  task.memShipId = 66
  assert.equal(read('confirm').target, 66)
  task._destroyed = true
  assert(!read('confirm').ok)
  task._destroyed = false
  scene.worldVisible = true
  stage.children = [scene]
  read('prepare')
  scene._taskKindaika = { ...task }
  assert(!read('confirm').ok)
  read('prepare')
  scene.worldVisible = false
  assert(!read().ok)
  assert(!read('confirm').ok)
})

test('a slow powerup dialog keeps a bounded live reference through the 33s confirmation delay', () => {
  const { page } = runRuntime({ version: 'slow-powerup', enabled: true, fodderIds: [44] })
  const read = page.window.__kanauto_filter.remodelSelection
  const task = { memShipId: 22, targetShips: [33, 44] }
  const scene = { _onClickKindaika() {}, _selectShipView: { mem_ship_id: 22 }, _taskKindaika: task }
  page.window.PIXI.WebGLRenderer.prototype.render.call({}, { children: [scene] })
  const now = Date.now
  let clock = now()
  try {
    Date.now = () => clock
    assert.equal(read('prepare').target, 22)
    scene.worldVisible = false
    clock += 33000
    assert.deepStrictEqual(read('confirm').fodder, [33, 44])
    task.targetShips[0] = 55
    assert.deepStrictEqual(read('confirm').fodder, [55, 44])
    clock += 90000
    assert.equal(read('confirm').reason, 'expired-powerup')
  } finally {
    Date.now = now
  }
})

test('confirmation goes straight to the game without reinstalling the filter', async () => {
  const bridge = require('../src/bridge')
  const original = bridge.getGameWebContents
  const calls = []
  const framesInSubtree = [
    { url: 'wrapper', executeJavaScript: async () => { calls.push('wrapper') } },
    { url: '/kcs2/index.php', executeJavaScript: async script => {
      calls.push(script)
      return { ok: false, reason: 'different-powerup' }
    } },
  ]
  bridge.getGameWebContents = () => ({ mainFrame: { framesInSubtree } })
  try {
    const view = await gameFilter.remodelSelection('confirm')
    assert.equal(view.reason, 'different-powerup')
    assert.equal(calls.length, 1)
    assert.match(calls[0], /\.remodelSelection\("confirm"\)/)
  } finally {
    bridge.getGameWebContents = original
  }
})

test('a previous modernization drawer cannot supply rows for the next one', () => {
  const { page } = runRuntime({ version: 'new-drawer', enabled: false, ships: [] })
  const drawer = id => ({ _taskKindaika: { taskShipChoice: { targets: [{ memID: id }] } } })
  const old = drawer(11)
  const stage = { children: [old] }
  page.window.PIXI.WebGLRenderer.prototype.render.call({}, stage)
  const read = () => page.window.__kanauto_filter.fodderOrder()
  assert.deepStrictEqual(read().ids, [11])
  old.worldVisible = false
  stage.children.unshift(drawer(22))
  assert.deepStrictEqual(read().ids, [22])
  stage.children = []
  assert.strictEqual(read().ok, false)
})

function fodderOrderOf(stage) {
  const { page } = runRuntime({ version: 'test-fodder', enabled: false, ships: [] })
  page.window.PIXI.WebGLRenderer.prototype.render.call({}, stage)
  return page.window.__kanauto_filter.fodderOrder()
}

test('the fodder rows are read from the list the client is drawing', () => {
  // The powerup tab has a ship-choice task of its own (`taskKindaika.taskShipChoice`), a different
  // class from the 編成 picker: it has no `_filter`, it builds `targets` and the list draws them in
  // order.  Reading that array is the only exact row map — the sort is by level and the ties are
  // broken by rules the plugin cannot reproduce, which is how a run consumed the wrong ships.
  const choice = { targets: [{ memID: 31 }, { memID: 17 }, { memID: 9 }] }
  const res = fodderOrderOf({ children: [{ children: [{ _taskKindaika: { taskShipChoice: choice } }] }] })
  assert.strictEqual(res.ok, true)
  assert.deepStrictEqual(res.ids, [31, 17, 9], 'row 1 first, exactly as drawn')
  assert.strictEqual(res.count, 3)
})

test('the powerup drawer filters same-master copies by visible instance, and restores hidden rows', () => {
  const { page } = runRuntime({ version: 'single', enabled: true, fodderIds: [31] })
  const filter = page.window.__kanauto_filter
  const row = (memID, y) => ({
    visible: true, ship: { memID, mstID: 5 },
    getBounds: () => ({ x: 700, y, width: 400, height: 40 }),
  })
  const first = row(17, 190)
  const second = row(31, 232)
  const choice = { targets: [second.ship, first.ship] }
  const stage = { children: [{ _taskKindaika: { taskShipChoice: choice }, children: [first, second] }] }
  page.window.PIXI.WebGLRenderer.prototype.render.call({}, stage)
  const layout = { x: 800, y: 210, pitch: 42 }
  assert.deepStrictEqual(filter.fodderOrder(layout).rows.slice(0, 2), [17, 31])
  assert(!first.visible && second.visible)
  filter.setPlan({ enabled: true, fodderIds: [17] })
  assert(first.visible && second.visible)
  filter.fodderOrder(layout)
  assert(first.visible && !second.visible)
  filter.setEnabled(false)
  assert(first.visible && second.visible)
  assert.deepStrictEqual(choice.targets.map(s => s.memID), [31, 17])
})

test('with the fodder list closed the order is not invented', () => {
  const res = fodderOrderOf({ children: [] })
  assert.strictEqual(res.ok, false)
  assert.strictEqual(res.reason, 'no-fodder-list')
})

console.log('the flows address ships and equipment by plan position')

test('the picker rows are the plan minus what is already in the deck', () => {
  const formation = require('../src/formation-flow')
  // deck 4 currently holds 11 and 22
  const deckShipIds = [11, 22, -1, -1, -1, -1]
  const original = require('../src/poi').getFleets
  require('../src/poi').getFleets = () => [
    { api_id: 1 },
    { api_id: 2 },
    { api_id: 3 },
    { api_id: 4, api_ship: deckShipIds },
  ]
  try {
    // 22 is in the deck, so the picker never lists it: rows are 11? no — 11 too.
    const order = formation.filteredOrder(4, [11, 22, 33, 44], 33)
    assert.deepStrictEqual(order, [33, 44], 'only the plan ships the picker can still offer')
    // the target itself being in the deck means the row is meaningless: fall back
    assert.strictEqual(formation.filteredOrder(4, [11, 33], 22), null)
    // and a target that is not in the plan at all falls back too
    assert.strictEqual(formation.filteredOrder(4, [33, 44], 99), null)
  } finally {
    require('../src/poi').getFleets = original
  }
})

test('applyDeck skips the sort check and the type tabs when the filter is up', () => {
  const src = fs.readFileSync(path.join(SRC, 'formation-flow.js'), 'utf8')
  const applyDeck = src.slice(src.indexOf('async function applyDeck'), src.indexOf('module.exports'))
  assert.match(applyDeck, /beginForApply\(deckId, shipIds/, 'the plan goes up before the picker')
  // The deck grows with every placement, and the filtered list has to leave the placed ships out
  // or row 1 is the ship that was just put in.  So the plan is re-pushed inside the slot loop too.
  assert.strictEqual(
    (applyDeck.match(/beginForApply\(deckId, shipIds/g) || []).length,
    2,
    'once up front, and again for every slot',
  )
  const loop = applyDeck.slice(applyDeck.indexOf('for (let i = 0; i < shipIds.length'))
  assert.match(loop, /if \(useFilter\) await gameFilter\.beginForApply/, 'the refresh sits before the picker opens')
  assert.match(applyDeck, /if \(!planOrder\) \{/, 'the old path survives as the fallback')
  // forceSortOrder and setFilters must sit inside that fallback, not before it
  const fallback = applyDeck.slice(applyDeck.indexOf('if (!planOrder) {'))
  assert.match(fallback.slice(0, 900), /forceSortOrder/, 'sort verification only when not filtered')
  assert.match(applyDeck, /finally \{[^}]*endApply/, 'and the player\'s own filter is put back')
})

test('the equipment picker is row 1 of page 1 when the filter is up', () => {
  const src = fs.readFileSync(path.join(SRC, 'remodel-flow.js'), 'utf8')
  const slot = src.slice(src.indexOf('const attempt = async index =>'), src.indexOf('let targetIndex = target'))
  assert.match(slot, /equipMeta/, 'it asks the page what it actually filtered')
  assert.match(slot, /meta\.memShipId === Number\(ship\.id\)/, 'for this ship')
  assert.match(slot, /meta\.slotIndex === \(expansion \? -1 : slotIndex\)/, 'normal or expansion slot')
  assert.match(slot, /meta\.instanceId === slotPlan\.instanceId/, 'exact physical item')
  assert.match(slot, /rowInPage = 0/, 'then row 1')
  assert.match(slot, /if \(!filtered\) \{[\s\S]*setShowEquipped/, 'the 他艦装備中 toggle only on the old path')
  assert.match(src, /beginForApply\(id, ships, allocated\)/, 'the loadout goes up first')
})

test('endApply with nothing held is a no-op', async () => {
  await gameFilter.endApply()
  assert.ok(true)
})

test('modernize filter builds ship plans and supports fodderIds on 改装', () => {
  const plan = gameFilter.buildModernizePlan([
    { id: 101, mstId: 1, name: '吹雪' },
    { id: 102, mstId: 3, name: '扶桑' },
  ])
  assert.strictEqual(plan.length, 2)
  assert.strictEqual(plan[0].rosterId, 101)

  const roster = [{ memID: 201 }, { memID: 202 }, { memID: 101 }]
  function TaskChoiceShip() {
    this.ships = []
    this._pageIndex = 0
  }
  TaskChoiceShip.prototype._filter = () => roster.slice()
  TaskChoiceShip.prototype.start = function () {
    this.shipChoiceView = { _destroyed: false, getFilterStatus: () => 0, onClickSelectAll() {} }
    return this
  }
  TaskChoiceShip.prototype.hide = function () {}
  const page = fakePage()
  const prevWin = global.window
  const prevDoc = global.document
  global.window = page.window
  global.document = page.document
  try {
    gameFilterRuntime({
      version: 'test-fodder',
      enabled: true,
      ships: [],
      fodderIds: [202, 201],
      label: '近代化素材',
    })
    const parent = { _taskChoiceShip: new TaskChoiceShip() }
    page.window.PIXI.Container.prototype.addChild.call(parent, {
      _destroyed: false,
      getFilterStatus: () => 0,
      onClickSelectAll() {},
    })
    const task = new TaskChoiceShip()
    const rows = task._filter(roster)
    assert.deepStrictEqual(rows.map(r => r.memID), [202, 201])
    assert.strictEqual(page.window.__kanauto_filter.status().shipMeta.mode, 'fodder')
    assert.match(page.window.__kanauto_filter.status().badge, /近代化素材/)
  } finally {
    global.window = prevWin
    global.document = prevDoc
  }
})

console.log('runtime: screen detection')

// A fake scene graph: an organize overlay node that is the only thing `screen()` looks for.
function fakeStage(children = []) {
  return { children, _destroyed: false }
}
const organizeNode = () => ({
  children: [],
  _destroyed: false,
  worldVisible: true,
  deckLayer: {},
  _onClickShipChange() {},
})

test('screen() reports organize when the 編成 overlay is in the captured stage', () => {
  const page = fakePage()
  const prevWin = global.window
  const prevDoc = global.document
  global.window = page.window
  global.document = page.document
  try {
    gameFilterRuntime({ version: 'test-screen', enabled: false, ships: [] })
    const stage = fakeStage([organizeNode()])
    // the runtime captures the stage from the renderer's first render call
    page.window.PIXI.WebGLRenderer.prototype.render.call({}, stage)
    const res = page.window.__kanauto_filter.screen()
    assert.strictEqual(res.ok, true)
    assert.strictEqual(res.overlay, 'organize')
    assert.strictEqual(res.organize, true)
  } finally {
    global.window = prevWin
    global.document = prevDoc
  }
})

test('screen() still sees the stage after dispose() and a re-install on the same page', () => {
  // A re-install with the same runtime source (same version) used to skip the render hook because
  // it only compared `__kanauto_ver`: the old wrapper still pointed at the disposed state, the new
  // state never captured a stage, and screen() answered "no-stage" for the rest of the page's life.
  const page = fakePage()
  const prevWin = global.window
  const prevDoc = global.document
  global.window = page.window
  global.document = page.document
  try {
    gameFilterRuntime({ version: 'test-reinstall', enabled: false, ships: [] })
    page.window.__kanauto_filter.dispose()
    gameFilterRuntime({ version: 'test-reinstall', enabled: false, ships: [] })
    const stage = fakeStage([organizeNode()])
    page.window.PIXI.WebGLRenderer.prototype.render.call({}, stage)
    const res = page.window.__kanauto_filter.screen()
    assert.strictEqual(res.ok, true, 'stage captured by the new runtime: ' + JSON.stringify(res))
    assert.strictEqual(res.overlay, 'organize')
  } finally {
    global.window = prevWin
    global.document = prevDoc
  }
})

Promise.all(pending).then(() => {
  console.log(`\n${passed} tests passed`)
})

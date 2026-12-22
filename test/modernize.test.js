'use strict'

/**
 * Tests for src/modernize-plan.js and src/modernize-flow.js:
 * stat room calculation, 火力/雷装/对空/装甲 filtering, fodder safety rules,
 * batch optimization, mocked UI flow execution, and engine/task/anchor wiring.
 */

const assert = require('assert')
const fs = require('fs')
const path = require('path')

const SRC = path.join(__dirname, '..', 'src')

const storage = {}
global.window = {
  config: {
    get: (key, fallback) => (key in storage ? storage[key] : fallback),
    set: (key, value) => {
      storage[key] = value
    },
  },
  addEventListener() {},
}

let mockAnchors = {}
let mockShips = {}
let mockEquips = {}
let mockFleets = []
let mockDocks = []
let mockMasters = {}
const clicks = []
let onConfirmPowerup = null

const poiFile = path.join(SRC, 'poi.js')
require.cache[poiFile] = {
  id: poiFile,
  filename: poiFile,
  loaded: true,
  exports: {
    getStore: p => {
      if (p === 'info.equips') return mockEquips
      if (p === 'const.$ships') return mockMasters
      if (p === 'const.$shipTypes') {
        return {
          2: { api_id: 2, api_name: '駆逐艦' },
          3: { api_id: 3, api_name: '軽巡洋艦' },
          8: { api_id: 8, api_name: '巡洋戦艦' },
          13: { api_id: 13, api_name: '潜水艦' },
        }
      }
      return {}
    },
    getShips: () => mockShips,
    getFleets: () => mockFleets,
    getDockStatus: () => mockDocks,
    fleetMission: () => ({ state: 0, id: 0, remain: 0 }),
    onResponse: () => () => {},
  },
}

const uiAnchorsFile = path.join(SRC, 'ui-anchors.js')
require.cache[uiAnchorsFile] = {
  id: uiAnchorsFile,
  filename: uiAnchorsFile,
  loaded: true,
  exports: {
    load: () => mockAnchors,
    ready: name => Boolean(mockAnchors[name]),
    verify: async (_b, name) => ({ ok: !name.startsWith('port.') && Boolean(mockAnchors[name]), score: 0.99, gx: mockAnchors[name]?.gx, gy: mockAnchors[name]?.gy }),
    grabFrame: async () => ({ screen: 'remodel' }),
    CATALOG: [],
  },
}

const bridgeFile = path.join(SRC, 'bridge.js')
require.cache[bridgeFile] = {
  id: bridgeFile,
  filename: bridgeFile,
  loaded: true,
  exports: {
    assertNotStopped() {},
    clickGameDirect: async (gx, gy, opts) => {
      clicks.push({ gx, gy, source: opts && opts.source })
      if (opts && opts.source === '确认执行近代化改修' && onConfirmPowerup) {
        onConfirmPowerup()
      }
      return { x: gx, y: gy }
    },
    hoverAway: async () => {},
  },
}

const pacingFile = path.join(SRC, 'pacing.js')
require.cache[pacingFile] = {
  id: pacingFile,
  filename: pacingFile,
  loaded: true,
  exports: { pause: async () => {} },
}

const expFlowFile = path.join(SRC, 'expedition-flow.js')
require.cache[expFlowFile] = {
  id: expFlowFile,
  filename: expFlowFile,
  loaded: true,
  exports: {
    apiScreen: () => ({ screen: 'remodel', at: Date.now() }),
    clearPortOverlays: async () => {},
    returnToPort: async () => ({ ok: true, via: 'stub' }),
  },
}

const modernizePlan = require('../src/modernize-plan')
const modernizeFlow = require('../src/modernize-flow')
const { settings, DEFAULTS } = require('../src/settings')

let passed = 0
async function test(name, fn) {
  await fn()
  passed += 1
  console.log(`  ok  ${name}`)
}

function setupSampleRoster() {
  mockMasters = {
    1: {
      api_id: 1,
      api_name: '吹雪',
      api_yomi: 'ふぶき',
      api_stype: 2,
      api_sort_id: 11,
      api_houg: [10, 29],
      api_raig: [27, 69],
      api_tyku: [10, 39],
      api_souk: [5, 19],
      api_powup: [1, 1, 0, 0],
    },
    2: {
      api_id: 2,
      api_name: '五十鈴改二',
      api_yomi: 'いすず',
      api_stype: 3,
      api_sort_id: 22,
      api_houg: [16, 59],
      api_raig: [24, 79],
      api_tyku: [34, 84],
      api_souk: [15, 59],
      api_powup: [1, 1, 4, 1],
    },
    3: {
      api_id: 3,
      api_name: '扶桑',
      api_yomi: 'ふそう',
      api_stype: 8,
      api_sort_id: 40,
      api_houg: [74, 94],
      api_raig: [0, 0],
      api_tyku: [23, 79],
      api_souk: [59, 89],
      api_powup: [4, 0, 1, 3],
    },
    4: {
      api_id: 4,
      api_name: 'まるゆ',
      api_yomi: 'まるゆ',
      api_stype: 13,
      api_sort_id: 163,
      api_houg: [0, 0],
      api_raig: [0, 0],
      api_tyku: [0, 0],
      api_souk: [3, 12],
      api_powup: [0, 0, 0, 0],
    },
    5: {
      api_id: 5,
      api_name: '大潮',
      api_yomi: 'おおしお',
      api_stype: 2,
      api_sort_id: 15,
      api_houg: [10, 29],
      api_raig: [27, 69],
      api_tyku: [10, 39],
      api_souk: [5, 19],
      api_powup: [1, 1, 0, 0],
    },
  }
  mockFleets = [{ api_id: 1, api_ship: [101, 102, -1, -1, -1, -1] }]
  mockDocks = [{ id: 1, shipId: 103 }]
  mockEquips = {
    900: { api_id: 900, api_slotitem_id: 2, api_locked: 1 },
    901: { api_id: 901, api_slotitem_id: 2, api_locked: 0 },
  }
  mockShips = {
    // Target 1: 吹雪 (needs FP +10, TP +12, AA +0 maxed, AR +4) in Deck 1 #1
    101: { api_id: 101, api_ship_id: 1, api_lv: 45, api_locked: 1, api_kyouka: [9, 30, 29, 10], api_slot: [-1] },
    // Target 2: 扶桑 (max TP 0, needs FP +10, AA +0, AR +5) in Deck 1 #2
    102: { api_id: 102, api_ship_id: 3, api_lv: 60, api_locked: 1, api_kyouka: [10, 0, 56, 25], api_slot: [-1] },
    // Docked ship (needs FP +3, TP +5, AA +10, AR +4)
    103: { api_id: 103, api_ship_id: 2, api_lv: 70, api_locked: 1, api_kyouka: [40, 50, 40, 40], api_slot: [-1] },
    // Maxed locked ship (should never appear in modernizable lists)
    104: { api_id: 104, api_ship_id: 1, api_lv: 80, api_locked: 1, api_kyouka: [19, 42, 29, 14], api_slot: [-1] },
    // Safe fodder Lv1 duplicates (吹雪 with unlocked stock gun, 吹雪 empty, 五十鈴改二)
    201: { api_id: 201, api_ship_id: 1, api_lv: 1, api_locked: 0, api_kyouka: [0, 0, 0, 0], api_slot: [901] },
    202: { api_id: 202, api_ship_id: 1, api_lv: 1, api_locked: 0, api_kyouka: [0, 0, 0, 0], api_slot: [-1] },
    203: { api_id: 203, api_ship_id: 2, api_lv: 1, api_locked: 0, api_kyouka: [0, 0, 0, 0], api_slot: [-1] },
    // Unsafe fodder: locked equip, Lv5, Maruyu, single-copy unlocked 大潮
    204: { api_id: 204, api_ship_id: 1, api_lv: 1, api_locked: 0, api_locked_equip: 1, api_kyouka: [0, 0, 0, 0], api_slot: [900] },
    205: { api_id: 205, api_ship_id: 1, api_lv: 5, api_locked: 0, api_kyouka: [0, 0, 0, 0], api_slot: [-1] },
    206: { api_id: 206, api_ship_id: 4, api_lv: 1, api_locked: 0, api_kyouka: [0, 0, 0, 0], api_slot: [-1] },
    207: { api_id: 207, api_ship_id: 5, api_lv: 1, api_locked: 0, api_kyouka: [0, 0, 0, 0], api_slot: [-1] },
  }
}

function fullModernizeAnchors() {
  return {
    'port.remodel': { gx: 400, gy: 540 },
    'remodel.deck1': { gx: 120, gy: 120 },
    'remodel.ship1': { gx: 160, gy: 200 },
    'remodel.ship2': { gx: 160, gy: 245 },
    'modernize.tab': { gx: 420, gy: 630 },
    'modernize.slot1': { gx: 560, gy: 230 },
    'modernize.slot2': { gx: 560, gy: 295 },
    'modernize.start': { gx: 1020, gy: 645 },
    'modernize.confirm': { gx: 680, gy: 580 },
    'modernize.shipRow1': { gx: 820, gy: 210 },
    'modernize.shipRow2': { gx: 820, gy: 252 },
    'modernize.shipConfirm': { gx: 1030, gy: 660 },
  }
}

async function main() {
  console.log('modernize-plan: ship inspection & category filters')
  await test('computes remaining capacity per stat and excludes maxed ships', () => {
    setupSampleRoster()
    const all = modernizePlan.listModernizableShips({ lockedOnly: true })
    const ids = all.map(s => s.id)
    assert.ok(ids.includes(101), '吹雪 has room')
    assert.ok(ids.includes(102), '扶桑 has room')
    assert.ok(!ids.includes(104), 'fully maxed 吹雪 is excluded')

    const s101 = all.find(s => s.id === 101)
    assert.strictEqual(s101.stats.firepower.remaining, 10)
    assert.strictEqual(s101.stats.torpedo.remaining, 12)
    assert.strictEqual(s101.stats.antiAir.remaining, 0)
    assert.strictEqual(s101.stats.armor.remaining, 4)

    // 扶桑 has api_raig: [0,0], so torpedo filter must exclude her while firepower & armor include her.
    const tp = modernizePlan.listModernizableShips({ category: '雷装', lockedOnly: true })
    assert.deepStrictEqual(tp.map(s => s.id), [103, 101])

    const aa = modernizePlan.listModernizableShips({ category: '对空', lockedOnly: true })
    assert.deepStrictEqual(aa.map(s => s.id), [103])

    const fp = modernizePlan.listModernizableShips({ category: '火力', lockedOnly: true, inFleetOnly: true })
    assert.deepStrictEqual(fp.map(s => s.id), [102, 101])
  })

  await test('counts categories and filters by name, pinyin initials, type abbr, and Lv query', () => {
    setupSampleRoster()
    const all = modernizePlan.listAllShips()
    const counts = modernizePlan.countByCategory(all, { lockedOnly: true })
    assert.deepStrictEqual(counts, { all: 3, firepower: 3, torpedo: 2, antiAir: 1, armor: 3 })

    assert.deepStrictEqual(
      modernizePlan.listModernizableShips({ query: 'cx', lockedOnly: true }).map(s => s.id),
      [101],
    )
    assert.deepStrictEqual(
      modernizePlan.listModernizableShips({ query: 'Lv60+', lockedOnly: true }).map(s => s.id),
      [103, 102],
    )
    assert.deepStrictEqual(
      modernizePlan.listModernizableShips({ query: 'CL', lockedOnly: true }).map(s => s.id),
      [103],
    )
  })

  console.log('modernize-plan: fodder safety & batch picking')
  await test('eligibleFodder enforces lock, lockedEquip, fleet, dock, level, Maruyu, and single-copy protections', () => {
    setupSampleRoster()
    const pool = modernizePlan.eligibleFodder({
      maxFodderLevel: 1,
      protectSingleCopy: true,
      excludeMaruyu: true,
      excludeShipIds: [101],
    })
    assert.deepStrictEqual(
      pool.map(s => s.id),
      [201, 202, 203],
      'locked, locked-equip, Lv5, Maruyu, and single-copy unlocked 大潮 are all protected; stock unlocked gun Lv1 dupes allowed',
    )
  })

  await test('pickFodderBatch avoids zero-gain fodder and stops once capped', () => {
    setupSampleRoster()
    const all = modernizePlan.listAllShips()
    const targetAA = all.find(s => s.id === 103) // only needs AA? Actually 103 needs all, test AA-only fodder
    const pool = modernizePlan.eligibleFodder()
    const aaBatch = modernizePlan.pickFodderBatch(targetAA, pool, {
      category: 'antiAir',
      onlyCategoryFodder: true,
    })
    assert.strictEqual(aaBatch.ok, true)
    // Only 203 (五十鈴改二, powup AA=4) gives anti-air; DDs (201, 202) have powup AA=0 so must NOT be picked.
    assert.deepStrictEqual(aaBatch.fodderIds, [203])
    assert.strictEqual(aaBatch.predictedGain.antiAir, 5) // expectedGain(4) = 4 + floor(5/5) = 5
  })

  console.log('modernize-flow: readiness, coordinates, and mocked execution')
  await test('readiness and derived coordinates compute slots and rows accurately', () => {
    mockAnchors = {}
    const miss = modernizeFlow.readiness({ deckId: 1, shipIndex: 0 })
    assert.strictEqual(miss.ok, false)
    assert.ok(miss.missing.includes('modernize.tab'))

    mockAnchors = fullModernizeAnchors()
    const ready = modernizeFlow.readiness({ deckId: 1, shipIndex: 0 })
    assert.strictEqual(ready.ok, true)
    assert.deepStrictEqual(modernizeFlow.fodderSlotPoint(3), { gx: 560, gy: 230 + 3 * 65 })
    assert.deepStrictEqual(modernizeFlow.fodderRowPoint(4), { gx: 820, gy: 210 + 4 * 42 })

    // The client closes the fodder list the moment a row is pressed, so there is no 「決定」 button
    // to calibrate — readiness must not wait for one.
    const withoutConfirm = fullModernizeAnchors()
    delete withoutConfirm['modernize.shipConfirm']
    mockAnchors = withoutConfirm
    assert.strictEqual(
      modernizeFlow.readiness({ deckId: 1, shipIndex: 0 }).ok,
      true,
      'a client without a 決定 button is still ready',
    )
    assert.ok(!modernizeFlow.REQUIRED_BASE.includes('modernize.shipConfirm'), 'and it is not required')
  })

  await test('runModernize completes batch using filtered rows and updates ship stats', async () => {
    setupSampleRoster()
    mockAnchors = fullModernizeAnchors()
    settings.update(s => ({
      ...s,
      master: true,
      modernize: { ...DEFAULTS.modernize, enabled: true, scope: 'queue', targetIds: [101], minBatchSize: 1 },
    }))
    const gameFilter = require('../src/game-filter')
    const origFilter = { ...gameFilter }
    const activeFodder = []
    const planned = []
    gameFilter.beginForModernize = async ids => {
      assert.equal(ids.length, 1)
      if (!planned.includes(ids[0])) planned.push(ids[0])
      activeFodder.length = 0
      activeFodder.push(...ids)
      return true
    }
    gameFilter.status = async () => ({
      ok: true,
      shipMeta: { mode: 'fodder', shown: activeFodder.length, ids: activeFodder.slice() },
    })
    gameFilter.endApply = async () => {}
    gameFilter.fodderOrder = async () => ({ ok: true, ids: activeFodder.slice() })
    gameFilter.remodelSelection = async () => ({
      ok: true, selected: 101, target: clicks.some(c => c.source === '切换到「近代化改修」') ? 101 : 0,
      fodder: planned.slice(0, clicks.filter(c => c.source.startsWith('近代化：选素材')).length).reverse(),
    })

    clicks.length = 0
    onConfirmPowerup = () => {
      delete mockShips[201]
      delete mockShips[202]
      delete mockShips[203]
      mockShips[101].api_kyouka = [12, 33, 29, 11] // +3 FP, +3 TP, +1 AR
    }

    try {
      const res = await modernizeFlow.runModernize()
      assert.strictEqual(res.ok, true, res.reason)
      assert.strictEqual(res.consumed, 3)
      assert.deepStrictEqual(res.gained, { firepower: 3, torpedo: 3, antiAir: 0, armor: 1 })
      assert.ok(clicks.some(c => c.source === '点击「近代化改修開始」'))
      assert.ok(clicks.some(c => c.source === '确认执行近代化改修'))
      assert.ok(clicks.some(c => c.source === '关闭近代化改修结果'))
    } finally {
      Object.assign(gameFilter, origFilter)
      onConfirmPowerup = null
    }
  })

  for (const mode of ['port', 'stuck port', 'missing selector', 'partial port']) {
    await test('fleetless navigation with stale remodel API / ' + mode, async () => {
      setupSampleRoster()
      mockFleets[0].api_ship[0] = -1
      mockAnchors = fullModernizeAnchors()
      const cfg = { ...DEFAULTS.modernize, targetIds: [101], autoComposeTarget: true }
      settings.update(s => ({ ...s, master: true, modernize: cfg }))
      const filter = require('../src/game-filter')
      const anchors = require('../src/ui-anchors')
      const saved = { ...filter }
      const originalVerify = anchors.verify
      clicks.length = 0
      const atPort = () => !clicks.length || mode === 'stuck port'
      anchors.verify = async (_, key) => ({
        ok: key === 'remodel.deck1' || (atPort() && (key === 'port.sortie' || (key === 'port.remodel' && mode !== 'partial port'))),
        gx: 478, gy: 332,
      })
      filter.screen = async () => ({ ok: true, overlay: 'remodel' })
      let reads = 0
      filter.remodelSelection = async () => {
        if (atPort()) return { ok: true, other: false }
        if (mode === 'missing selector' || ++reads < 3) return null
        return { ok: true, other: clicks.length > 1, size: 10, ids: [405], page: 0,
          rows: [405], pages: [1], selected: 405, target: 0 }
      }
      try {
        const result = await modernizeFlow.runModernize(modernizePlan.planNextAction(cfg))
        assert(!result.ok)
        const expected = mode === 'partial port' ? [] : ['母港「改装」']
        if (mode === 'port') expected.push('近代化：舰队外「他」')
        assert.deepStrictEqual(clicks.map(c => c.source), expected)
      } finally {
        anchors.verify = originalVerify
        Object.assign(filter, saved)
      }
    })
  }

  for (const mode of ['success', 'stale screen', 'slow ui', 'already other', 'swapped rows', 'swapped picks', 'duplicate pick',
    'replaced pick', 'wrong row', 'wrong target', 'wrong fodder', 'missing picker', 'unknown rows', 'stuck pager',
    'modal', 'missing confirm', 'dialog gone', 'changed at confirm', 'changed material', 'lost task', 'foreign dialog']) {
    await test('fleetless modernization / ' + mode, async () => {
      setupSampleRoster()
      mockFleets[0].api_ship[0] = -1
      const before = JSON.stringify(mockFleets)
      mockAnchors = fullModernizeAnchors()
      delete mockAnchors['remodel.deck1']
      delete mockAnchors['remodel.ship1']
      const cfg = { ...DEFAULTS.modernize, targetIds: [101], autoComposeTarget: true }
      settings.update(s => ({ ...s, master: true, modernize: cfg }))
      const plan = modernizePlan.planNextAction(cfg)
      assert.strictEqual(plan.target.id, 101)
      assert.strictEqual(plan.target.deckId, 0)
      const filter = require('../src/game-filter')
      const saved = { ...filter }
      const anchors = require('../src/ui-anchors')
      const originalVerify = anchors.verify
      const originalGrab = anchors.grabFrame
      let confirmations = 0
      anchors.verify = async (bridge, key, options) => {
        if (key === 'modernize.confirm') {
          confirmations++
          if (mode === 'missing confirm' || (mode === 'dialog gone' && confirmations > 1)) return { ok: false }
          return { ok: true, gx: 729, gy: 611 }
        }
        return originalVerify(bridge, key, options)
      }
      anchors.grabFrame = async () => {
        if (!clicks.some(c => c.source === '点击「近代化改修開始」')) return originalGrab()
        const frame = { width: 1200, height: 720, data: Buffer.alloc(1200 * 720 * 4) }
        for (const [name, x, y] of [['cancel', 427, 598], ['title', 609, 18]]) {
          if (name === 'title' && mode === 'foreign dialog') continue
          const image = require('../src/vision/png').decode(fs.readFileSync(path.join(SRC, '../assets/templates/modernize-' + name + '.png')))
          const stride = image.width * 4
          for (let i = 0; i < image.height; i++) {
            image.data.copy(frame.data, ((y + i) * frame.width + x) * 4, i * stride, (i + 1) * stride)
          }
        }
        return frame
      }
      const exp = require('../src/expedition-flow')
      const originalReturn = exp.returnToPort
      let recoveries = 0
      exp.returnToPort = async (steps, opts) => {
        if (opts.verifiedOnly) recoveries++
        return { ok: true }
      }
      const ids = Array.from({ length: 42 }, (_, i) => 400 + i)
      ids[41] = 101
      clicks.length = 0
      const updates = []
      filter.beginForModernize = async (remaining, opts) => {
        if (opts.exclude) updates.push({ remaining, excluded: opts.exclude })
        return true
      }
      filter.endApply = async () => {}
      filter.fodderOrder = async layout => mode === 'missing picker' ? null : ({
        ok: true, ids: plan.fodderIds,
        rows: !layout || mode === 'unknown rows' ? null : mode === 'swapped rows' ? plan.fodderIds.slice().reverse() : plan.fodderIds,
      })
      const seen = new Set()
      let prepared = false
      filter.remodelSelection = async phase => {
        if (mode === 'stale screen' && !recoveries) return { ok: true, target: 104, fodder: [205] }
        if (mode !== 'already other' && !clicks.some(c => c.gx === 402)) return { ok: true, other: false, target: 0 }
        if (mode === 'slow ui' && !seen.has(clicks.length)) {
          seen.add(clicks.length)
          return { ok: true, other: false, target: 0 }
        }
        const page = mode === 'stuck pager' ? 0 : clicks.some(c => c.gx === 376) ? 4 : clicks.some(c => c.gx === 422 && c.gy === 672) ? 3 : 0
        const rows = ids.slice(page * 10, page * 10 + 10)
        if (mode === 'wrong row') rows[1] = 104
        const picked = clicks.some(c => c.gx === 315 && c.gy === 265)
        const started = clicks.some(c => c.source === '点击「近代化改修開始」')
        if (phase === 'prepare' && !started) prepared = true
        if (started && mode === 'foreign dialog') return { ok: false, reason: 'expired-powerup' }
        if (started && (mode === 'lost task' || (mode === 'modal' && (!prepared || phase !== 'confirm')))) return null
        const fodder = plan.fodderIds.slice(0, clicks.filter(c => c.source.startsWith('近代化：选素材')).length)
        if (started && mode === 'changed material') fodder[0] = 207
        if (mode === 'swapped picks' && fodder.length === 1) fodder[0] = plan.fodderIds[1]
        if (mode === 'duplicate pick' && fodder.length === 2) fodder[1] = fodder[0]
        if (mode === 'replaced pick' && fodder.length === 2) fodder[0] = plan.fodderIds[2]
        if (mode === 'wrong fodder' && fodder.length) fodder[0] = 207
        if (mode === 'slow ui') fodder.reverse()
        const active = clicks.some(c => c.source === '切换到「近代化改修」')
        return { ok: true, other: true, size: 10, ids, page, rows, pages: page ? [3, 4, 5] : [1, 2, 3],
          selected: picked ? 101 : rows[0], target: !active ? 0 : mode === 'wrong target' || (mode === 'changed at confirm' && started) ? 104 : 101, fodder }
      }
      onConfirmPowerup = () => { for (const id of plan.fodderIds) delete mockShips[id] }
      try {
        const result = await modernizeFlow.runModernize(plan)
        const success = ['success', 'slow ui', 'stale screen', 'already other', 'swapped rows', 'modal'].includes(mode)
        if (mode === 'swapped rows') {
          assert.deepStrictEqual(updates.map(u => u.remaining), plan.fodderIds.map(id => [id]))
          const taps = clicks.filter(c => c.source.startsWith('近代化：选素材'))
          assert.deepStrictEqual(taps.map(c => c.gy), [294, 252, 210])
        }
        assert.strictEqual(result.ok, success, result.reason)
        assert.strictEqual(clicks.some(c => c.source === '确认执行近代化改修'), success)
        if (success) assert.equal(confirmations, 2)
        const cancelled = clicks.filter(c => c.source === '取消近代化改修「いいえ」')
        if (['changed at confirm', 'changed material', 'lost task'].includes(mode)) {
          assert.deepStrictEqual(cancelled.map(c => [c.gx, c.gy]), [[467, 611]])
          assert.equal(recoveries, 1)
        } else assert.equal(cancelled.length, 0)
        assert.strictEqual(JSON.stringify(mockFleets), before)
        assert.strictEqual(clicks.some(c => c.gx === 402), mode !== 'already other')
        if (mode === 'wrong fodder' || mode === 'swapped picks') assert.equal(clicks.filter(c => c.source.startsWith('近代化：选素材')).length, 1)
        if (mode === 'missing picker' || mode === 'unknown rows') assert(!clicks.some(c => c.source.startsWith('近代化：选素材')))
        if (mode === 'stale screen' || (!success && !clicks.some(c => c.source === '点击「近代化改修開始」'))) assert.equal(recoveries, 1)
        if (mode === 'missing confirm') assert.match(result.reason, /はい/)
        assert.ok(clicks.length < 30)
      } finally {
        anchors.verify = originalVerify
        anchors.grabFrame = originalGrab
        exp.returnToPort = originalReturn
        Object.assign(filter, saved)
        onConfirmPowerup = null
      }
    })
  }

  console.log('wiring checks')
  await test('settings, engine, tasks, expedition-flow, and ui-anchors wire modernization cleanly', () => {
    assert.ok(DEFAULTS.modernize, 'settings has modernize defaults')
    const engineSrc = fs.readFileSync(path.join(SRC, 'engine.js'), 'utf8')
    assert.match(engineSrc, /\['近代化改修', modernizeFlow\]/)
    assert.match(engineSrc, /flow\.type === 'modernize'/)
    const tasksSrc = fs.readFileSync(path.join(SRC, 'tasks.js'), 'utf8')
    assert.match(tasksSrc, /id: 'modernize'/)
    assert.match(tasksSrc, /ctx\.settings\.modernize/)
    const expSrc = fs.readFileSync(path.join(SRC, 'expedition-flow.js'), 'utf8')
    assert.match(expSrc, /api_req_kaisou\/powerup/)
    const anchorsSrc = fs.readFileSync(path.join(SRC, 'ui-anchors.js'), 'utf8')
    for (const k of ['modernize.tab', 'modernize.slot1', 'modernize.shipRow1', 'modernize.start', 'modernize.confirm']) {
      assert.ok(anchorsSrc.includes(k), `ui-anchors defines ${k}`)
    }
  })

  console.log(`\n${passed} tests passed`)
}

main().catch(err => {
  console.error(err)
  process.exit(1)
})

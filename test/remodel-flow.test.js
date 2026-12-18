'use strict'

/**
 * Tests for src/remodel-flow.js and src/apply-fleet.js integration:
 * readiness checks, coordinate derivation, early no-op skip, full mocked flow
 * with self-correcting offset retry, and engine/task wiring invariants.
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
let buckets = 1
let screen = 'remodel'
let onDockClick = () => {}
const clicks = []
const responses = []

const poiFile = path.join(SRC, 'poi.js')
require.cache[poiFile] = {
  id: poiFile,
  filename: poiFile,
  loaded: true,
  exports: {
    getStore: p => {
      if (p === 'info.equips') return mockEquips
      if (p === 'const.$equips') {
        return {
          129: { api_id: 129, api_name: '熟練見張員', api_type: [0, 0, 39] },
          68: { api_id: 68, api_name: '大発動艇', api_type: [0, 0, 24], api_sortno: 68 },
          75: { api_id: 75, api_name: 'ドラム缶(輸送用)', api_type: [0, 0, 30], api_sortno: 75 },
          2: { api_id: 2, api_name: '12.7cm連装砲', api_type: [0, 0, 1], api_sortno: 2 },
        }
      }
      if (p === 'const.$ships') {
        return {
          100: { api_id: 100, api_name: '霞改二', api_stype: 2 },
        }
      }
      if (p === 'const.$shipTypes') {
        return {
          2: { api_equip_type: { 1: 1, 30: 1 } },
        }
      }
      return {}
    },
    getShips: () => mockShips,
    getDockStatus: () => mockDocks,
    getResourceMap: () => ({ 桶: buckets }),
    getFleets: () => mockFleets,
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
    grabFrame: async () => ({ width: 1200, height: 720, data: Buffer.alloc(1200 * 720 * 4) }),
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
      if (screen === 'dock') onDockClick(gx, gy)
      // Simulate game state changes when equipConfirm or slot remove is clicked
      if (opts && (opts.source === '确认装備' || /^卸下第 \d+ 槽装备$/.test(opts.source || ''))) {
        const lastRow = clicks[clicks.length - 2]
        const step = responses.shift()
        if (step) step(lastRow)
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
    apiScreen: () => ({ screen, at: Date.now() }),
    clearPendingReports: async () => ({ ok: true }),
    clearPortOverlays: async () => {},
    returnToPort: async () => { screen = 'remodel'; return { ok: true, via: 'stub' } },
  },
}

const remodelFlow = require('../src/remodel-flow')
require('../src/game-filter').remodelSelection = async () => ({ ok: screen === 'remodel' })
const applyFleet = require('../src/apply-fleet')
const { settings } = require('../src/settings')

let passed = 0
async function test(name, fn) {
  await fn()
  passed += 1
  console.log(`  ok  ${name}`)
}

function fullAnchors() {
  return {
    'port.remodel': { gx: 400, gy: 540 },
    'remodel.deck1': { gx: 120, gy: 120 },
    'remodel.deck2': { gx: 150, gy: 120 },
    'remodel.ship1': { gx: 160, gy: 200 },
    'remodel.slot1': { gx: 450, gy: 220 },
    'remodel.slot2': { gx: 450, gy: 265 },
    'remodel.slot3': { gx: 450, gy: 310 },
    'remodel.equipRow1': { gx: 800, gy: 210 },
    'remodel.equipRow2': { gx: 800, gy: 252 },
    'remodel.equipConfirm': { gx: 1020, gy: 660 },
    'remodel.pager1': { gx: 760, gy: 676, w: 32, h: 30 },
    'remodel.pager5': { gx: 968, gy: 676, w: 32, h: 30 },
  }
}

async function main() {
  console.log('readiness & geometry')
  await test('readiness reports missing anchors clearly', () => {
    mockAnchors = {}
    const r = remodelFlow.readiness({ deckId: 2, shipIndices: [0], slotIndices: [0] })
    assert.strictEqual(r.ok, false)
    assert.ok(r.missing.includes('port.remodel'))
    assert.ok(r.missing.includes('remodel.deck2'))
  })

  await test('equipRowPoint and pagerLayout derive coordinates from calibrated anchors', () => {
    mockAnchors = fullAnchors()
    const pt = remodelFlow.equipRowPoint(3)
    assert.deepStrictEqual(pt, { gx: 800, gy: 210 + 3 * 42 })
    const pager = remodelFlow.pagerLayout()
    assert.deepStrictEqual(pager.xs, [760, 812, 864, 916, 968])
    assert.strictEqual(pager.y, 676)
  })

  console.log('applyDeckEquipment')
  await test('skips entering 改装 when deck equipment already matches', async () => {
    settings.update(s => ({ ...s, master: true }))
    mockAnchors = fullAnchors()
    mockFleets = [{ api_id: 2, api_ship: [10, -1, -1, -1, -1, -1] }]
    mockShips = {
      10: { api_id: 10, api_ship_id: 100, api_slotnum: 3, api_slot: [901, -1, -1] },
    }
    mockEquips = {
      901: { api_id: 901, api_slotitem_id: 75, api_level: 0 },
    }
    clicks.length = 0
    const res = await remodelFlow.applyDeckEquipment(2, [[75, 0, 0]])
    assert.strictEqual(res.ok, true)
    assert.strictEqual(res.skipped, true)
    assert.strictEqual(clicks.length, 0)
  })

  const equip = () => remodelFlow.applyDeckEquipment(2, [[68, 0, 0]], { useFilter: false })
  function setupDock() {
    clicks.length = 0
    screen = 'dock'
    mockDocks = [{ id: 1, shipId: 88 }, { id: 3, shipId: 10, state: 1 }]
    mockEquips[902] = { api_id: 902, api_slotitem_id: 68 }
    mockShips[10].api_slot = [901, -1, -1]
    buckets = 1
    onDockClick = () => {}
  }
  await test('matched loadouts never spend a bucket, even in dock', async () => {
    setupDock()
    const result = await remodelFlow.applyDeckEquipment(2, [[75, 0, 0]])
    assert.ok(result.skipped)
    assert.deepStrictEqual(clicks, [])
  })
  await test('an idle ship in dock cannot donate equipment', async () => {
    setupDock()
    mockShips[88] = { api_id: 88, api_ship_id: 100, api_slot: [902] }
    assert.strictEqual((await equip()).ok, false)
    assert.deepStrictEqual(clicks, [])
    delete mockShips[88]
  })
  await test('an empty bucket stock blocks the loadout before opening any slot', async () => {
    setupDock()
    buckets = 0
    const res = await equip()
    assert.ok(res.repairBlocked)
    assert.match(res.reason, /高速修复桶/)
    assert.deepStrictEqual(clicks, [])
  })
  await test('do not spend a bucket when repair has finished but the ship is still listed', async () => {
    setupDock()
    mockDocks[1].due = true
    assert.ok((await equip()).repairBlocked)
    assert.deepStrictEqual(clicks, [])
  })
  await test('never confirm if the dock changed occupant', async () => {
    setupDock()
    onDockClick = x => { if (x === 1130) mockDocks[1].shipId = 99 }
    assert.ok((await equip()).repairBlocked)
    assert.deepStrictEqual(clicks.map(c => c.gx), [1130])
  })
  await test('a failed speedup never proceeds into remodel', async () => {
    setupDock()
    const res = await equip()
    assert.ok(res.repairBlocked)
    assert.deepStrictEqual(clicks.map(c => c.gx), [1130, 760])
  })
  await test('finish the target repair before selecting the ship and equipping', async () => {
    setupDock()
    onDockClick = x => { if (x === 760) mockDocks[1].shipId = 0 }
    responses.push(() => { mockShips[10].api_slot[0] = 902 })
    const result = await equip()
    assert.strictEqual(result.ok, true, result.reason)
    assert.deepStrictEqual(clicks.slice(0, 2).map(c => [c.gx, c.gy]), [[1130, 495], [760, 600]])
    assert.strictEqual(clicks.filter(c => c.gx === 1130).length, 1)
    assert.strictEqual(mockDocks[0].shipId, 88)
    assert.ok(clicks.some(c => c.source === '确认装備'))
    mockDocks = []
  })

  await test('equips item and self-corrects when list offset differs', async () => {
    settings.update(s => ({ ...s, master: true }))
    mockAnchors = fullAnchors()
    mockFleets = [{ api_id: 2, api_ship: [10, -1, -1, -1, -1, -1] }]
    mockShips = {
      10: { api_id: 10, api_ship_id: 100, api_slotnum: 3, api_slot: [-1, -1, -1] },
    }
    // Picker order for 霞改二: [68 (大発動艇, row 0), 75 (ドラム缶, row 1)]
    // Suppose real UI had an offset of -1 (so clicking row 1 equipped master 68 at row 0,
    // revealing offset = 0 - 1 = -1 -> corrected = 1 - (-1) = 2? Or suppose row 0 = 2, row 1 = 68, row 2 = 75)
    mockEquips = {
      900: { api_id: 900, api_slotitem_id: 2, api_level: 0 },
      901: { api_id: 901, api_slotitem_id: 68, api_level: 0 },
      902: { api_id: 902, api_slotitem_id: 75, api_level: 0 },
    }
    clicks.length = 0
    responses.length = 0
    // 1st attempt clicks row 2 (target=2 for master 75: sortNo 2 < 68 < 75 -> [2, 68, 75]),
    // simulate client actually putting 68 (index 1) -> offset = 1 - 2 = -1 -> retry at index 2 - (-1)?
    // Wait: if offset = -1 in rows of length 3, index 3 would overflow; simulate target=1 (68) equipping 2 (0),
    // so offset = 0 - 1 = -1, corrected = 1 - (-1) = 2!
    responses.push(() => {
      mockShips[10].api_slot = [900, -1, -1] // observed master 2 (index 0) instead of 68 (index 1)
    })
    responses.push(() => {
      mockShips[10].api_slot = [901, -1, -1] // retry at corrected row 2 equips master 68!
    })
    const res = await remodelFlow.applyDeckEquipment(2, [[68, 0, 0]], { ignoreEmptyWithoutRemove: true })
    assert.strictEqual(res.ok, true)
    assert.strictEqual(res.changed, 1)
    assert.strictEqual(mockShips[10].api_slot[0], 901)
  })

  await test('locked and unknown expansions receive no clicks, ordinary slots stay untouched', async () => {
    mockFleets = [{ api_id: 2, api_ship: [10] }]
    mockShips = { 10: { api_id: 10, api_ship_id: 100, api_slotnum: 3, api_slot: [901, -1, -1] } }
    mockEquips = { 901: { api_id: 901, api_slotitem_id: 75 }, 902: { api_id: 902, api_slotitem_id: 129 } }
    for (const flag of [0, undefined, null, -2, '-1']) {
      mockShips[10].api_slot_ex = flag
      clicks.length = 0
      const result = await remodelFlow.applyDeckEquipment(2, [[0, 0, 0, 0, 0, 0, 129]])
      assert.strictEqual(result.changed, 0)
      assert.strictEqual(clicks.length, 0)
    }
  })

  await test('only the verified open expansion and assigned physical copy are clicked', async () => {
    const filter = require('../src/game-filter')
    const anchors = require('../src/ui-anchors')
    const original = { ...filter }
    const grab = anchors.grabFrame
    const frame = { width: 1200, height: 720, data: Buffer.alloc(1200 * 720 * 4, 255) }
    mockShips[10].api_slot_ex = -1
    const apply = () => remodelFlow.applyDeckEquipment(2, [[0, 0, 0, 0, 0, 0, 129]])
    try {
      filter.beginForApply = async (_id, _ships, allocated) => {
        assert.strictEqual(allocated[0][6].instanceId, 902)
        return true
      }
      filter.endApply = async () => {}
      anchors.grabFrame = async () => frame
      clicks.length = 0
      assert.strictEqual((await apply()).ok, false)
      assert(!clicks.some(c => c.gx === 1132))
      for (let x = -23; x <= 23; x++) for (let y = -23; y <= 23; y++) {
        if (Math.abs(Math.hypot(x, y) - 22) < 1.5) frame.data[(1200 * (480 + y) + 1132 + x) * 4 + 2] = 80
      }
      const meta = { memShipId: 10, slotIndex: -1, shown: 1, instanceId: 903 }
      filter.status = async () => ({ ok: true, equipMeta: meta })
      assert.strictEqual((await apply()).ok, false)
      assert(!clicks.some(c => c.source === '确认装備'))
      meta.instanceId = 902
      for (const flag of [-1, 910]) {
        mockShips[10].api_slot_ex = flag
        responses.push(() => { mockShips[10].api_slot_ex = 902 })
        const result = await apply()
        assert.strictEqual(result.ok, true, result.reason)
        assert.strictEqual(mockShips[10].api_slot_ex, 902)
        assert.strictEqual(mockShips[10].api_slot[0], 901)
      }
    } finally {
      Object.assign(filter, original)
      anchors.grabFrame = grab
    }
  })

  console.log('wiring checks')
  await test('engine gate covers remodelFlow and compose flow calls applyComposition', () => {
    const engineSrc = fs.readFileSync(path.join(SRC, 'engine.js'), 'utf8')
    assert.match(engineSrc, /\['改装', remodelFlow\]/)
    assert.match(engineSrc, /require\('\.\/remodel-flow'\)/)
    assert.match(engineSrc, /applyFleet\.applyComposition/)
  })

  await test('ui-anchors catalog includes remodel anchors', () => {
    const anchorsSrc = fs.readFileSync(path.join(SRC, 'ui-anchors.js'), 'utf8')
    for (const key of ['remodel.deck1', 'remodel.ship1', 'remodel.slot1', 'remodel.equipRow1', 'remodel.equipConfirm']) {
      assert.ok(anchorsSrc.includes(key), `catalog defines ${key}`)
    }
  })

  await test('applyComposition falls back cleanly when equipOptional is set and anchors missing', async () => {
    const formationFlowFile = path.join(SRC, 'formation-flow.js')
    require.cache[formationFlowFile] = {
      id: formationFlowFile,
      filename: formationFlowFile,
      loaded: true,
      exports: {
        applyDeck: async () => ({ ok: true, placed: [10], home: { ok: true } }),
      },
    }
    mockAnchors = {}
    mockFleets = [{ api_id: 2, api_ship: [10, -1, -1, -1, -1, -1] }]
    mockShips = { 10: { api_id: 10, api_ship_id: 100, api_slotnum: 3, api_slot: [-1, -1, -1] } }
    mockEquips = { 901: { api_id: 901, api_slotitem_id: 68, api_level: 0 } }
    const out = await applyFleet.applyComposition(
      2,
      { ships: [10], equips: [[68]] },
      { manual: true, equipOptional: true },
    )
    assert.strictEqual(out.ok, true)
    assert.strictEqual(out.equipSkipped, true)
    assert.match(out.equipReason, /缺少改装锚点/)
  })

  console.log('slot compaction on remove & 3-retry resilience')
  await test('removing slot 3 when slot 4 shifts into slot 3 counts as removed', async () => {
    settings.update(s => ({ ...s, master: true }))
    mockAnchors = {
      ...fullAnchors(),
      'remodel.slot4': { gx: 450, gy: 355 },
      'remodel.equipRemove': { gx: 620, gy: 220 },
    }
    mockFleets = [{ api_id: 2, api_ship: [10, -1, -1, -1, -1, -1] }]
    mockShips = {
      // Slot 1 & 2 kept; slot 3 (902) & slot 4 (903) equipped
      10: { api_id: 10, api_ship_id: 100, api_slotnum: 4, api_slot: [900, 901, 902, 903] },
    }
    mockEquips = {
      900: { api_id: 900, api_slotitem_id: 2, api_level: 0 },
      901: { api_id: 901, api_slotitem_id: 2, api_level: 0 },
      902: { api_id: 902, api_slotitem_id: 68, api_level: 0 },
      903: { api_id: 903, api_slotitem_id: 75, api_level: 0 },
    }
    clicks.length = 0
    responses.length = 0
    // Removing slot 4 first (bottom-up), then slot 3, leaves [900, 901, -1, -1]
    responses.push(() => {
      mockShips[10].api_slot = [900, 901, 902, -1]
    })
    responses.push(() => {
      mockShips[10].api_slot = [900, 901, -1, -1]
    })
    const res = await remodelFlow.applyDeckEquipment(2, [[2, 2, 0, 0]], { useFilter: false })
    assert.strictEqual(res.ok, true, res.reason)
    assert.strictEqual(res.changed, 2)
    assert.deepStrictEqual(mockShips[10].api_slot, [900, 901, -1, -1])

    // Direct test of slot 3 removal while slot 4 compacts upward into slot 3
    mockShips[10].api_slot = [900, 901, 902, 903]
    responses.length = 0
    // Suppose slot 4 removal was skipped / only slot 3 was removed in game (slot 4 shifts into slot 3)
    responses.push(() => {
      // First remove (slot 4) removes 903 -> [900, 901, 902, -1]
      mockShips[10].api_slot = [900, 901, 902, -1]
    })
    // Wait: test direct `orderedStepSlots` & compaction: simulate removing slot 3 when slot 4 is present
    // Desired [2, 2, 0, 75] -> slot 3 is removed (902), slot 4 (903) shifts to slot 3!
    mockShips[10].api_slot = [900, 901, 902, 903]
    responses.length = 0
    responses.push(() => {
      // Slot 3 remove shifts 903 into slot 3!
      mockShips[10].api_slot = [900, 901, 903, -1]
    })
    responses.push(() => {
      // Then slot 4 equip mounts 75? Actually slot 4 already shifted; verify remove itself didn't fail with "卸下未生效"
      mockShips[10].api_slot = [900, 901, 903, 903]
    })
    const resCompact = await remodelFlow.applyDeckEquipment(2, [[2, 2, 0, 75]], { useFilter: false, retries: 0 })
    assert.ok(!/第 3 槽卸下未生效/.test(resCompact.reason || ''), 'compacted slot 4 into slot 3 must not fail as 卸下未生效')
  })

  await test('applyDeckEquipment retries up to 3 times and succeeds if a retry works', async () => {
    settings.update(s => ({ ...s, master: true }))
    mockAnchors = fullAnchors()
    mockFleets = [{ api_id: 2, api_ship: [10, -1, -1, -1, -1, -1] }]
    mockShips = {
      10: { api_id: 10, api_ship_id: 100, api_slotnum: 3, api_slot: [-1, -1, -1] },
    }
    mockEquips = {
      900: { api_id: 900, api_slotitem_id: 2, api_level: 0 },
    }
    clicks.length = 0
    responses.length = 0
    // Attempt 1 fails, Attempt 2 fails, Attempt 3 succeeds!
    responses.push(() => {})
    responses.push(() => {})
    responses.push(() => {
      mockShips[10].api_slot = [900, -1, -1]
    })
    const res = await remodelFlow.applyDeckEquipment(2, [[2, 0, 0]], { useFilter: false, retries: 3, slotWaitMs: 50 })
    assert.strictEqual(res.ok, true, res.reason)
    assert.strictEqual(res.attempts, 3)
  })

  await test('applyDeckEquipment stops and reports error after 3 failed retries', async () => {
    settings.update(s => ({ ...s, master: true }))
    mockAnchors = fullAnchors()
    mockFleets = [{ api_id: 2, api_ship: [10, -1, -1, -1, -1, -1] }]
    mockShips = {
      10: { api_id: 10, api_ship_id: 100, api_slotnum: 3, api_slot: [-1, -1, -1] },
    }
    mockEquips = {
      900: { api_id: 900, api_slotitem_id: 2, api_level: 0 },
    }
    clicks.length = 0
    responses.length = 0
    const res = await remodelFlow.applyDeckEquipment(2, [[2, 0, 0]], { useFilter: false, retries: 3, slotWaitMs: 50 })
    assert.strictEqual(res.ok, false)
    assert.strictEqual(res.attempts, 4, '1 initial attempt + 3 retries = 4 attempts total')
    assert.match(res.reason, /换装失败/)
  })

  const chainEquip = (slots = [68, 75, 2]) => remodelFlow.applyDeckEquipment(2, [slots],
    { repairUniqueHolders: true, retries: 0, slotWaitMs: 50 })
  function setupDonor() {
    settings.update(s => ({ ...s, master: true, questChain: { ...s.questChain, enabled: true } }))
    mockAnchors = { ...fullAnchors(), 'remodel.showEquipped': { gx: 700, gy: 163 },
      'remodel.depriveConfirm': { gx: 735, gy: 620 } }
    mockShips = {
      10: { api_id: 10, api_ship_id: 100, api_slotnum: 3, api_slot: [-1, -1, -1] },
      88: { api_id: 88, api_ship_id: 100, api_slotnum: 3, api_slot: [902, 903, 904] },
    }
    mockEquips = {}
    for (const [i, master] of [68, 75, 2].entries()) mockEquips[902 + i] = { api_id: 902 + i, api_slotitem_id: master }
    mockDocks = [{ id: 1, shipId: 88, state: 1 }]
    clicks.length = responses.length = 0
    buckets = 1
    screen = 'dock'
    onDockClick = x => { if (x === 760) mockDocks[0].shipId = 0 }
    const filter = require('../src/game-filter')
    let slots
    filter.beginForApply = async (_, __, allocated) => { slots = allocated[0]; return true }
    filter.endApply = async () => {}
    filter.status = async () => {
      const slotIndex = mockShips[10].api_slot.indexOf(-1)
      return { ok: true, equipMeta: { memShipId: 10, slotIndex, shown: 1, instanceId: slots[slotIndex].instanceId } }
    }
  }
  await test('one bucket unlocks three unique items on the same idle donor', async () => {
    setupDonor()
    for (const i of [0, 1, 2]) responses.push(() => {
      mockShips[10].api_slot[i] = mockShips[88].api_slot[i]
      mockShips[88].api_slot[i] = -1
    })
    const result = await chainEquip()
    assert(result.ok, result.reason)
    assert.deepStrictEqual(mockShips[10].api_slot, [902, 903, 904])
    assert.strictEqual(clicks.filter(c => c.gx === 1130).length, 1)
    assert.strictEqual(clicks.filter(c => c.source === '确认跨船拆装').length, 3)
  })
  await test('free copy wins without repairing the donor', async () => {
    setupDonor()
    screen = 'remodel'
    mockEquips[905] = { api_id: 905, api_slotitem_id: 68 }
    responses.push(() => { mockShips[10].api_slot[0] = 905 })
    const result = await chainEquip([68])
    assert(result.ok, result.reason)
    assert(!clicks.some(c => c.gx === 1130 || c.source === '确认跨船拆装'))
  })
  await test('no bucket if copies are unavailable or the full plan is infeasible', async () => {
    setupDonor()
    mockEquips[905] = { api_id: 905, api_slotitem_id: 68 }
    mockShips[88].api_slot_ex = 905
    assert(!(await chainEquip()).ok)
    assert.deepStrictEqual(clicks, [])
  })
  await test('a new copy before bucket confirmation cancels the repair', async () => {
    setupDonor()
    onDockClick = () => { mockEquips[905] = { api_id: 905, api_slotitem_id: 68 } }
    assert((await chainEquip([68])).repairBlocked)
    assert.deepStrictEqual(clicks.map(c => c.gx), [1130])
  })

  function setupTeammate() {
    setupDonor()
    screen = 'remodel'
    mockDocks = []
    mockFleets = [{ api_id: 2, api_ship: [10, 88] }]
    mockAnchors['remodel.ship2'] = { gx: 160, gy: 270 }
    mockEquips[905] = { api_id: 905, api_slotitem_id: 68 }
    mockShips[88].api_slot = [905, 904, 902]
  }
  const transfer = () => remodelFlow.applyDeckEquipment(2, [[68], [68, 2, 0]], { retries: 0, slotWaitMs: 50 })
  await test('transfer only the surplus copy from a teammate', async () => {
    setupTeammate()
    responses.push(() => {
      mockShips[10].api_slot[0] = 902
      mockShips[88].api_slot[2] = -1
    })
    const result = await transfer()
    assert(result.ok, result.reason)
    assert.deepStrictEqual(mockShips[88].api_slot, [905, 904, -1])
    assert.strictEqual(clicks.filter(c => c.source === '确认跨船拆装').length, 1)
  })
  await test('stop if the filtered copy becomes the one the teammate needs', async () => {
    setupTeammate()
    const filter = require('../src/game-filter')
    const status = filter.status
    filter.status = async () => {
      mockShips[88].api_slot = [902, 904, 905]
      return status()
    }
    const result = await transfer()
    assert(!result.ok && result.reason.includes('分配已变化'), result.reason)
    assert(!clicks.some(c => c.source === '确认跨船拆装'))
  })
  function setupSwap() {
    setupDonor()
    mockFleets = [{ api_id: 2, api_ship: [10] }]
    screen = 'remodel'
    mockDocks = []
    delete mockShips[88]
    mockShips[10].api_slot = [902, 903, 904]
    mockShips[10].api_slot_ex = 906
    mockEquips[905] = { api_id: 905, api_slotitem_id: 2 }
    mockEquips[906] = { api_id: 906, api_slotitem_id: 2 }
    mockAnchors['remodel.equipRemove'] = { gx: 600, gy: 220 }
    const filter = require('../src/game-filter')
    let slots
    filter.beginForApply = async (_, __, allocated) => { slots = allocated[0]; return true }
    filter.status = async () => {
      const slotIndex = Number(clicks.at(-1).source.match(/第 (\d+) 装备槽/)[1]) - 1
      return { ok: true, equipMeta: { memShipId: 10, slotIndex, shown: 1, instanceId: slots[slotIndex].instanceId } }
    }
  }
  await test('replace the source first for a same-ship dependency chain', async () => {
    setupSwap()
    for (const [k, id] of [[1, 905], [0, 903], [2, 902]]) {
      responses.push(() => { mockShips[10].api_slot[k] = id })
    }
    const result = await chainEquip([75, 2, 68])
    assert(result.ok, result.reason)
    assert.deepStrictEqual(mockShips[10].api_slot, [903, 905, 902])
    assert.strictEqual(mockShips[10].api_slot_ex, 906)
    assert(!clicks.some(c => /卸下|跨船拆装/.test(c.source)))
  })
  await test('break a two-slot cycle and restore the compacted third slot', async () => {
    setupSwap()
    delete mockEquips[905]
    for (const row of [[902, 904, -1], [903, 904, -1], [903, 902, -1], [903, 902, 904]]) {
      responses.push(() => { mockShips[10].api_slot = row })
    }
    const result = await chainEquip([75, 68, 2])
    assert(result.ok, result.reason)
    assert.strictEqual(clicks.filter(c => /卸下/.test(c.source)).length, 1)
    assert.deepStrictEqual(mockShips[10].api_slot, [903, 902, 904])
  })
  console.log(`\n${passed} tests passed`)
}

main().catch(err => {
  console.error(err)
  process.exit(1)
})

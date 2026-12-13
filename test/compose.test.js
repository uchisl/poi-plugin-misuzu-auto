'use strict'

/**
 * Composer + great-success tests.
 *
 * Expedition requirements now come from `poi-plugin-ezexped`, which is not
 * available outside poi, so every composition test passes an explicit `spec`.
 * That keeps the solver under test without duplicating the requirement table.
 */

const assert = require('assert')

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

const compose = require('../src/compose')
const greatSuccess = require('../src/great-success')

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

const ddEquip = { 1: 1, 5: 1, 12: 1, 14: 1, 15: 1, 30: 1 }
const clEquip = { 2: 1, 5: 1, 10: 1, 12: 1, 14: 1, 15: 1, 30: 1 }

function ship(id, stype, lv, opts = {}) {
  return {
    id,
    name: `ship${id}`,
    displayName: `ship${id}`,
    api_lv: lv,
    api_stype: stype,
    cond: opts.cond === undefined ? 60 : opts.cond,
    hp: opts.hp === undefined ? 30 : opts.hp,
    maxHp: opts.maxHp === undefined ? 30 : opts.maxHp,
    api_slot: opts.slots || [0, 0, 0],
    slotUsed: opts.slotUsed || 0,
    slotCount: 3,
    equipType: opts.equipType || ddEquip,
    firepower: opts.firepower || 40,
    antiAir: opts.antiAir || 40,
    asw: opts.asw || 40,
    los: opts.los || 40,
  }
}

function drum(instanceId) {
  return {
    instanceId,
    masterId: 75,
    name: 'ドラム缶(輸送用)',
    equipType: 30,
    isDrum: true,
    holder: 0,
    onFleetShip: false,
    locked: false,
    available: true,
  }
}

/** Base spec, mirroring what buildSpec derives from ezexped. */
function spec(overrides = {}) {
  return {
    minShips: 2,
    compoOptions: [],
    fsLevel: 0,
    fsTypeAbbr: null,
    levelSum: 0,
    morale: 0,
    totals: {},
    drums: 0,
    drumCarriers: 0,
    gsDrums: 0,
    gsDrumCarriers: 0,
    ...overrides,
  }
}

console.log('composition')
test('only uses ships at or above the level floor', () => {
  const result = compose.compose({
    mission: { api_id: 1, api_deck_num: 2 },
    ships: [ship(1, compose.STYPE.DD, 12), ship(2, compose.STYPE.DD, 88)],
    excluded: new Set(),
    spec: spec({ minShips: 2 }),
  })
  assert.strictEqual(result.picks.length, 1)
  assert.strictEqual(result.picks[0].shipId, 2)
})
test('fills the composition demands before spare slots', () => {
  const result = compose.compose({
    mission: { api_id: 5, api_deck_num: 4 },
    ships: [
      ship(1, compose.STYPE.CL, 50, { equipType: clEquip }),
      ship(2, compose.STYPE.DD, 32),
      ship(3, compose.STYPE.DD, 34),
      ship(4, compose.STYPE.CA, 90),
      ship(5, compose.STYPE.CA, 80),
    ],
    excluded: new Set(),
    spec: spec({ minShips: 4, compoOptions: [{ CL: 1, DD: 2 }] }),
  })
  const types = result.picks.map(pick => pick.stype)
  assert.strictEqual(types.filter(t => t === compose.STYPE.CL).length, 1)
  assert.ok(types.filter(t => t === compose.STYPE.DD).length >= 2)
  assert.strictEqual(result.picks.length, 4)
})
test('respects the excluded roster', () => {
  const result = compose.compose({
    mission: { api_id: 1, api_deck_num: 2 },
    ships: [ship(1, compose.STYPE.DD, 40), ship(2, compose.STYPE.DD, 42), ship(3, compose.STYPE.DD, 44)],
    excluded: new Set([1]),
    spec: spec({ minShips: 2 }),
  })
  assert.strictEqual(result.picks.length, 2)
  assert.ok(!result.picks.some(pick => pick.shipId === 1))
})
test('prefers the *lowest* level ship that fits', () => {
  const result = compose.compose({
    mission: { api_id: 1, api_deck_num: 2 },
    ships: [ship(1, compose.STYPE.DD, 31), ship(2, compose.STYPE.DD, 99), ship(3, compose.STYPE.DD, 60)],
    excluded: new Set(),
    spec: spec({ minShips: 2 }),
  })
  // expeditions are a farm: cheap hulls go out, high level ones stay home
  assert.strictEqual(result.picks[0].shipId, 1)
  assert.strictEqual(result.picks[1].shipId, 3)
})
test('prefers DD for spare slots', () => {
  const result = compose.compose({
    mission: { api_id: 1, api_deck_num: 3 },
    ships: [
      ship(1, compose.STYPE.CA, 40),
      ship(2, compose.STYPE.CA, 41),
      ship(3, compose.STYPE.DD, 42),
      ship(4, compose.STYPE.DD, 43),
    ],
    excluded: new Set(),
    spec: spec({ minShips: 3 }),
  })
  const dd = result.picks.filter(pick => pick.stype === compose.STYPE.DD).length
  assert.ok(dd >= 2, `spare slots should go to DD first, got ${dd} DD`)
})
test('honours the flagship level rule with the cheapest qualifying ship', () => {
  const result = compose.compose({
    mission: { api_id: 24, api_deck_num: 6 },
    ships: [
      ship(1, compose.STYPE.CL, 30, { equipType: clEquip }),
      ship(2, compose.STYPE.CL, 75, { equipType: clEquip }),
      ship(3, compose.STYPE.CL, 90, { equipType: clEquip }),
      ship(4, compose.STYPE.DD, 31),
      ship(5, compose.STYPE.DD, 33),
      ship(6, compose.STYPE.DD, 35),
      ship(7, compose.STYPE.DD, 37),
    ],
    excluded: new Set(),
    spec: spec({ minShips: 6, fsLevel: 70 }),
  })
  assert.ok(result.picks[0].level >= 70, 'flagship must satisfy the level rule')
  assert.strictEqual(result.picks[0].level, 75, 'the cheaper qualifying ship should lead')
})
test('skips heavily damaged ships', () => {
  const result = compose.compose({
    mission: { api_id: 1, api_deck_num: 1 },
    ships: [ship(1, compose.STYPE.DD, 99, { hp: 5, maxHp: 30 }), ship(2, compose.STYPE.DD, 40)],
    excluded: new Set(),
    spec: spec({ minShips: 1 }),
  })
  assert.strictEqual(result.picks.length, 1)
  assert.strictEqual(result.picks[0].shipId, 2)
})
test('raises the level sum even when the composition fills every slot', () => {
  // regression: 1CL+5DD fills the whole fleet, so "remove a ship and check the
  // composition" rejects every swap; the check must be on the resulting fleet
  const result = compose.compose({
    mission: { api_id: 37, api_deck_num: 6 },
    ships: [
      ship(1, compose.STYPE.CL, 31, { equipType: clEquip }),
      ship(2, compose.STYPE.DD, 32),
      ship(3, compose.STYPE.DD, 32),
      ship(4, compose.STYPE.DD, 32),
      ship(5, compose.STYPE.DD, 33),
      ship(6, compose.STYPE.DD, 34),
      ship(7, compose.STYPE.CL, 148, { equipType: clEquip }),
      ship(8, compose.STYPE.DD, 99),
    ],
    excluded: new Set(),
    spec: spec({ minShips: 6, compoOptions: [{ CL: 1, DD: 5 }], fsLevel: 50, levelSum: 200 }),
  })
  const levelSum = result.picks.reduce((sum, pick) => sum + pick.level, 0)
  assert.ok(levelSum >= 200, `level sum should reach 200, got ${levelSum}`)
  assert.ok(result.picks[0].level >= 50, `flagship should satisfy Lv50, got ${result.picks[0].level}`)
  assert.ok(result.picks.filter(pick => pick.stype === compose.STYPE.DD).length >= 5)
})

console.log('drums')
test('success target by default', () => {
  const result = compose.compose({
    mission: { api_id: 37, api_deck_num: 6 },
    ships: [
      ship(1, compose.STYPE.CL, 60, { equipType: clEquip }),
      ship(2, compose.STYPE.DD, 40),
      ship(3, compose.STYPE.DD, 41),
      ship(4, compose.STYPE.DD, 42),
      ship(5, compose.STYPE.DD, 43),
      ship(6, compose.STYPE.DD, 44),
    ],
    excluded: new Set(),
    equipment: [drum(1000), drum(1001), drum(1002), drum(1003), drum(1004)],
    spec: spec({ minShips: 6, drums: 4, drumCarriers: 3, gsDrums: 5, gsDrumCarriers: 4 }),
    options: { greatSuccess: false },
  })
  assert.strictEqual(result.drumsNeeded, 4)
  assert.strictEqual(result.drumsPlanned, 4)
  const ids = result.picks.flatMap(pick => pick.equipment.filter(i => i.type === 'drum').map(i => i.instanceId))
  assert.strictEqual(new Set(ids).size, ids.length, 'the same drum must not be assigned twice')
})
test('great success option raises the drum target', () => {
  const ships = [
    ship(1, compose.STYPE.CL, 60, { equipType: clEquip }),
    ship(2, compose.STYPE.DD, 40),
    ship(3, compose.STYPE.DD, 41),
    ship(4, compose.STYPE.DD, 42),
    ship(5, compose.STYPE.DD, 43),
    ship(6, compose.STYPE.DD, 44),
  ]
  const pool = [drum(1), drum(2), drum(3), drum(4), drum(5)]
  const base = {
    mission: { api_id: 37, api_deck_num: 6 },
    excluded: new Set(),
    equipment: pool,
    spec: spec({ minShips: 6, drums: 4, drumCarriers: 3, gsDrums: 5, gsDrumCarriers: 4 }),
  }
  const plain = compose.compose({ ...base, ships: ships.map(s => ({ ...s })), options: { greatSuccess: false } })
  const great = compose.compose({ ...base, ships: ships.map(s => ({ ...s })), options: { greatSuccess: true } })
  assert.strictEqual(plain.drumsNeeded, 4)
  assert.strictEqual(great.drumsNeeded, 5)
  const carriers = great.picks.filter(pick => (pick.drums || 0) > 0).length
  assert.ok(carriers >= 4, 'great success spreads drums over at least 4 ships')
})
test('leaves slots empty when nothing is required', () => {
  const result = compose.compose({
    mission: { api_id: 5, api_deck_num: 4 },
    ships: [ship(1, compose.STYPE.DD, 40), ship(2, compose.STYPE.DD, 41)],
    excluded: new Set(),
    equipment: [drum(1)],
    spec: spec({ minShips: 2 }),
  })
  assert.strictEqual(result.drumsNeeded, 0)
  const assigned = result.picks.flatMap(pick => pick.equipment.filter(item => item.type !== 'empty'))
  assert.strictEqual(assigned.length, 0)
})
test('warns when the drum stock is short', () => {
  const result = compose.compose({
    mission: { api_id: 38, api_deck_num: 6 },
    ships: [
      ship(1, compose.STYPE.CL, 50, { equipType: clEquip }),
      ship(2, compose.STYPE.DD, 40),
      ship(3, compose.STYPE.DD, 41),
      ship(4, compose.STYPE.DD, 42),
      ship(5, compose.STYPE.DD, 43),
      ship(6, compose.STYPE.DD, 44),
    ],
    excluded: new Set(),
    equipment: [drum(1)],
    spec: spec({ minShips: 6, drums: 8, drumCarriers: 4, gsDrums: 10, gsDrumCarriers: 4 }),
    options: { greatSuccess: true },
  })
  assert.strictEqual(result.drumsNeeded, 10)
  assert.ok(result.warnings.some(text => text.includes('桶')), 'should warn about the short stock')
})
test('reports missing types instead of silently under-filling', () => {
  const result = compose.compose({
    mission: { api_id: 6, api_deck_num: 4 },
    ships: [ship(1, compose.STYPE.DD, 40), ship(2, compose.STYPE.DD, 41)],
    excluded: new Set(),
    spec: spec({ minShips: 4, compoOptions: [{ CV: 1, CVL: 1 }] }),
  })
  assert.ok(result.warnings.length > 0, 'should warn about the missing carriers')
})

console.log('great success')
test('ordinary expeditions follow the spark table', () => {
  const six = Array.from({ length: 6 }, () => ({ cond: 60, level: 50 }))
  assert.strictEqual(greatSuccess.estimate({ missionId: 5, ships: six }).chance, 99)
  const none = Array.from({ length: 6 }, () => ({ cond: 30, level: 50 }))
  assert.strictEqual(greatSuccess.estimate({ missionId: 5, ships: none }).chance, 0)
})
test('drum expeditions reach 100% with four sparks and enough drums', () => {
  const sparks = Array.from({ length: 4 }, () => ({ cond: 60, level: 50 }))
  const result = greatSuccess.estimate({ missionId: 37, ships: sparks, drums: 5, drumShips: 3 })
  assert.strictEqual(result.family, 'drum')
  assert.strictEqual(result.chance, 100)
})
test('drum expeditions drop back without the drum bonus', () => {
  const sparks = Array.from({ length: 4 }, () => ({ cond: 60, level: 50 }))
  const result = greatSuccess.estimate({ missionId: 37, ships: sparks, drums: 1, drumShips: 1 })
  assert.strictEqual(result.chance, 65)
  assert.ok(result.missing.length > 0)
})
test('flagship level expeditions use the flagship formula', () => {
  const ships = [{ cond: 30, level: 127 }, { cond: 30, level: 50 }]
  const result = greatSuccess.estimate({ missionId: 41, ships })
  assert.strictEqual(result.family, 'flagship')
  assert.ok(Math.abs(result.chance - (16 + Math.sqrt(127) + 12.7)) < 0.001)
})
test('composition returns a great-success outlook', () => {
  const result = compose.compose({
    mission: { api_id: 37, api_deck_num: 6 },
    ships: [
      ship(1, compose.STYPE.CL, 60, { equipType: clEquip, cond: 60 }),
      ship(2, compose.STYPE.DD, 40, { cond: 60 }),
      ship(3, compose.STYPE.DD, 41, { cond: 60 }),
      ship(4, compose.STYPE.DD, 42, { cond: 60 }),
      ship(5, compose.STYPE.DD, 43, { cond: 20 }),
      ship(6, compose.STYPE.DD, 44, { cond: 20 }),
    ],
    excluded: new Set(),
    equipment: [drum(1), drum(2), drum(3), drum(4), drum(5)],
    spec: spec({ minShips: 6, drums: 4, drumCarriers: 3, gsDrums: 5, gsDrumCarriers: 4 }),
    options: { greatSuccess: true },
  })
  assert.ok(result.greatSuccess)
  assert.strictEqual(result.greatSuccess.family, 'drum')
  assert.strictEqual(result.greatSuccess.chance, 100)
})

console.log('an impossible composition is reported, not papered over')

// 遠征 132 西方潜水艦作戦: flagship must be a 潜水母艦, plus three submarines.
const WESTERN_SUB_SPEC = spec({
  minShips: 5,
  compoOptions: [{ AS: 1, SSLike: 3 }],
  fsLevel: 55,
  fsTypeAbbr: 'AS',
  levelSum: 270,
  totals: { firepower: 60, antiAir: 80, asw: 50 },
})

test('no picks at all when the required hull type is missing from the pool', () => {
  // Measured: the only 潜水母艦 sat in another fleet, so the pool held nothing but destroyers.
  // The solver used to fill five slots with them and return that as a plan, which the panel
  // rendered as a 编队方案 — 「编队方案里面给的 4dd」.  A fleet that provably breaks the
  // requirement is worse than no fleet: the game refuses it.
  const result = compose.compose({
    mission: { api_id: 132, api_deck_num: 5 },
    ships: [1, 2, 3, 4, 5, 6].map(id => ship(id, compose.STYPE.DD, 90, { firepower: 60 })),
    excluded: new Set(),
    equipment: [],
    spec: WESTERN_SUB_SPEC,
  })
  assert.deepStrictEqual(result.picks, [], 'no fleet is proposed')
  assert.ok(
    result.warnings.some(text => /缺少所需舰种/.test(text) && /AS/.test(text)),
    `the warning names the missing type, got: ${JSON.stringify(result.warnings)}`,
  )
})

test('the same pool does produce a fleet once the 潜水母艦 is available', () => {
  // 20 is 潜水母艦 (AS), which `compose.STYPE` does not carry — it is only used by rules.
  const as = ship(99, 20, 59, { firepower: 30, antiAir: 27, asw: 19 })
  const result = compose.compose({
    mission: { api_id: 132, api_deck_num: 5 },
    ships: [
      as,
      ship(1, compose.STYPE.SS, 60),
      ship(2, compose.STYPE.SS, 60),
      ship(3, compose.STYPE.SS, 60),
      ship(4, compose.STYPE.DD, 90),
    ],
    excluded: new Set(),
    equipment: [],
    spec: WESTERN_SUB_SPEC,
  })
  assert.strictEqual(result.picks.length, 5, 'five ships')
  assert.strictEqual(result.picks[0].shipId, 99, 'and the AS leads it')
})

console.log('one ship per hull')

test('a refit and its base form are the same ship, so only one of them is offered', () => {
  // The client refuses two ships of one hull in a fleet: 初霜 and 初霜改二 both read はつしも, so the
  // server sees the same 艦娘 twice.  A plan listing both puts the first one in and the second
  // press is rejected, leaving the deck half-written.
  const base = ship(1, compose.STYPE.DD, 12)
  const refit = ship(2, compose.STYPE.DD, 70)
  base.yomi = 'はつしも'
  refit.yomi = 'はつしも'
  const pool = compose.oneHullEach([base, refit])
  assert.deepStrictEqual(pool.map(s => s.id), [2], 'the refit wins: same hull, better stats')

  // different hulls are left alone, and a ship with no reading never merges with another
  const other = ship(3, compose.STYPE.DD, 70)
  other.yomi = 'しらつゆ'
  const nameless = ship(4, compose.STYPE.DD, 70)
  assert.deepStrictEqual(compose.oneHullEach([refit, other, nameless]).map(s => s.id), [2, 3, 4])
})

test('the composer never proposes the same hull twice', () => {
  const a = ship(1, compose.STYPE.DD, 40)
  const b = ship(2, compose.STYPE.DD, 80)
  a.yomi = 'はつしも'
  b.yomi = 'はつしも'
  const result = compose.compose({
    mission: { api_id: 5, api_deck_num: 4 },
    ships: [a, b, ship(3, compose.STYPE.DD, 50), ship(4, compose.STYPE.DD, 50), ship(5, compose.STYPE.DD, 50)],
    excluded: new Set(),
    equipment: [],
    spec: spec({ minShips: 4 }),
  })
  const ids = result.picks.map(pick => pick.shipId)
  assert.strictEqual(ids.length, 4, 'the fleet is still full')
  assert.ok(!(ids.includes(1) && ids.includes(2)), `both halves of one hull: ${ids.join(',')}`)
})

console.log(`\n${passed} tests passed`)

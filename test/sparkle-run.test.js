'use strict'

/**
 * Checks for the 1-1 sparkle planner.
 *
 * The central fact these tests protect is that the **escort loses morale**.  The first version
 * of this module assumed every ship gained a little per run and would have planned thirty runs
 * for a fleet, pushing five of the six ships *down* while the flagship climbed.  Every number
 * here is checked against the player's own ledger:
 *
 *   per node  昼战 −3, S 胜 +4, MVP +10, 旗舰 +3
 *   per run   回港 −15
 *   → 旗舰 +13, 僚舰 −13
 */

const assert = require('assert')
const sparkle = require('../src/sparkle-run')

let passed = 0
function test(name, body) {
  body()
  passed += 1
  console.log(`  ok  ${name}`)
}

const ship = (id, cond, extra = {}) => ({ id, name: `ship${id}`, cond, api_lv: 1, api_stype: 2, ...extra })

console.log('the morale ledger')

test('a full run is worth +13 to the flagship', () => {
  // +3 旗舰 +4 S +10 MVP −3 昼战 = +14 per node, ×2 = +28, −15 回港
  assert.strictEqual(sparkle.flagshipGain(), 13)
})

test('a full run costs the escort 13', () => {
  // +4 S −3 昼战 = +1 per node, ×2 = +2, −15 回港
  assert.strictEqual(sparkle.escortGain(), -13)
})

test('the escort loss is the reason sparkling is one ship at a time', () => {
  // if this ever stops being negative the whole design could be revisited, so the sign is
  // asserted rather than assumed
  assert.ok(sparkle.escortGain() < 0, 'escorts must lose morale, or grinding the fleet together would work')
  assert.ok(sparkle.flagshipGain() > 0)
})

test('an A rank is worth less than an S rank', () => {
  const s = sparkle.flagshipGain({ rank: 'S' })
  const a = sparkle.flagshipGain({ rank: 'A' })
  assert.ok(a < s, `A rank (${a}) must be worth less than S rank (${s})`)
  assert.strictEqual(a, 9) // −3 +2 +3 +10 = +12 per node ×2 −15
})

test('losing the MVP costs ten per node', () => {
  const withMvp = sparkle.flagshipGain({ mvp: true })
  const without = sparkle.flagshipGain({ mvp: false })
  assert.strictEqual(withMvp - without, 20)
})

console.log('runs needed')

test('30 morale needs 2 runs', () => {
  assert.strictEqual(sparkle.runsForShip(30), 2)
})

test('a ship at 1 needs 4 runs', () => {
  assert.strictEqual(sparkle.runsForShip(1), 4)
})

test('49 needs one run', () => {
  // the reason this matters: 49 looks almost done and one run is all it takes, but rounding
  // down to zero would leave it unsparkled
  assert.strictEqual(sparkle.runsForShip(49), 1)
})

test('an already sparkled ship needs none', () => {
  assert.strictEqual(sparkle.runsForShip(50), 0)
  assert.strictEqual(sparkle.runsForShip(85), 0)
})

test('the estimate is far below the old one-per-run model', () => {
  // the old model said 30 runs for a ship at 20; the real ledger says 3
  const runs = sparkle.runsForShip(20)
  assert.ok(runs <= 4, `expected a handful of runs, got ${runs}`)
})

console.log('thresholds')

test('49 is not sparkled, 50 is', () => {
  assert.strictEqual(sparkle.SPARKLE_COND, 50)
  assert.strictEqual(sparkle.isSparkled({ cond: 49 }), false)
  assert.strictEqual(sparkle.isSparkled({ cond: 50 }), true)
})

test('targets follow the fleet order, not the worst-off first', () => {
  // Sorting by morale was tried and reverted: it put whatever happened to be lowest in front, which
  // is not what the player sees.  Following the fleet means slot 1, then slot 2 — and slot 1 is the
  // flagship, which gains the most per run.
  const list = [ship(1, 60), ship(2, 42), ship(3, 45), ship(4, 52)]
  const out = sparkle.targets(list)
  assert.deepStrictEqual(out.map(s => s.id), [2, 3], 'the unsparkled ones, in the order given')
})

test('a limit takes the first of the fleet, not the lowest morale', () => {
  // the first two in fleet order, even though the third is worse off
  const list = [ship(1, 41), ship(2, 43), ship(3, 45)]
  assert.deepStrictEqual(sparkle.targets(list, { limit: 2 }).map(s => s.id), [1, 2])
})

console.log('hull identity')

test('a ship and its refits are the same hull', () => {
  // the client will not accept both in one fleet, so they have to be recognised as one ship;
  // measured: 初霜 / 初霜改 / 初霜改二 all read はつしも
  assert.strictEqual(sparkle.hullKey({ name: '初霜', yomi: 'はつしも' }), 'はつしも')
  assert.strictEqual(sparkle.hullKey({ name: '初霜改', yomi: 'はつしも' }), 'はつしも')
  assert.strictEqual(sparkle.hullKey({ name: '初霜改二', yomi: 'はつしも' }), 'はつしも')
})

test('a rename keeps the hull', () => {
  // 響 becomes Верный; the name and the master id both change, the reading does not
  assert.strictEqual(sparkle.hullKey({ name: '響', yomi: 'ひびき' }), 'ひびき')
  assert.strictEqual(sparkle.hullKey({ name: 'Верный', yomi: 'ひびき' }), 'ひびき')
})

test('different ships are different hulls', () => {
  assert.notStrictEqual(
    sparkle.hullKey({ name: '初霜改', yomi: 'はつしも' }),
    sparkle.hullKey({ name: '白露改二', yomi: 'しらつゆ' }),
  )
})

test('without a reading the name is used as a fallback', () => {
  assert.strictEqual(sparkle.hullKey({ name: '初霜改二' }), '初霜')
  assert.strictEqual(sparkle.hullKey({}), null)
})

test('escorts never share the target hull', () => {
  // the stall this prevents: 初霜 as escort for 初霜改 is refused by the client, and the picker sits
  // on a slot it cannot fill
  const pool = [
    { id: 1, api_lv: 1, api_stype: 2, locked: false, yomi: 'はつしも' }, // 初霜 — the target's hull
    { id: 2, api_lv: 1, api_stype: 2, locked: false, yomi: 'いかづち' }, // 雷
    { id: 3, api_lv: 1, api_stype: 2, locked: false, yomi: 'しらつゆ' }, // 白露
  ]
  const picked = sparkle.pickEscorts(pool, { count: 2, excludeHulls: new Set(['はつしも']) })
  assert.deepStrictEqual(picked.map(s => s.id), [2, 3], 'the はつしも hull is refused')
})

console.log('escorts')

test('escorts are the lowest level destroyers', () => {
  const pool = [
    { id: 1, api_lv: 50, api_stype: 2, locked: false },
    { id: 2, api_lv: 1, api_stype: 2, locked: false },
    { id: 3, api_lv: 5, api_stype: 2, locked: false },
    { id: 4, api_lv: 1, api_stype: 3, locked: false }, // not a DD
    { id: 5, api_lv: 1, api_stype: 2, locked: true }, // locked
  ]
  const picked = sparkle.pickEscorts(pool, { count: 2 })
  assert.deepStrictEqual(picked.map(s => s.id), [2, 3], 'lowest level, unlocked, destroyers only')
})

test('escorts never include the ships being sparkled', () => {
  const pool = [1, 2, 3].map(id => ({ id, api_lv: 1, api_stype: 2, locked: false }))
  const picked = sparkle.pickEscorts(pool, { count: 5, exclude: new Set([1]) })
  assert.ok(!picked.some(s => s.id === 1), 'the target must not escort itself')
})

test('a level cap keeps high level ships out of the grinding fleet', () => {
  const pool = [
    { id: 1, api_lv: 70, api_stype: 2, locked: false },
    { id: 2, api_lv: 3, api_stype: 2, locked: false },
  ]
  const picked = sparkle.pickEscorts(pool, { count: 2, maxLevel: 10 })
  assert.deepStrictEqual(picked.map(s => s.id), [2])
})

console.log('the plan')

test('one step per target, target in slot 1', () => {
  const targets = [ship(10, 20), ship(11, 30)]
  const pool = [1, 2, 3, 4, 5].map(id => ({ id: id + 20, api_lv: 1, api_stype: 2, locked: false }))
  const plan = sparkle.buildPlan(targets, pool)
  assert.strictEqual(plan.length, 2)
  assert.strictEqual(plan[0].ships[0], 10, 'the target is the flagship')
  assert.strictEqual(plan[1].ships[0], 11)
  // the same escorts serve both steps — they are throwaway ships, not per-target resources
  assert.deepStrictEqual(plan[0].ships.slice(1), plan[1].ships.slice(1))
})

test('the plan carries the run estimate per target', () => {
  const targets = [ship(10, 20), ship(11, 40)]
  const plan = sparkle.buildPlan(targets, [])
  assert.strictEqual(plan[0].runs, 3) // 20 to 50 at 13/run
  assert.strictEqual(plan[1].runs, 1) // 40 → 50 at 13/run
})

test('a deck is padded to its full size', () => {
  const plan = sparkle.buildPlan([ship(10, 20)], [], { deckSize: 6 })
  assert.strictEqual(plan[0].ships.length, 6)
  // with no escorts available the remaining slots are explicitly empty, not missing
  assert.deepStrictEqual(plan[0].ships.slice(1), [0, 0, 0, 0, 0])
})

console.log('next action')

test('a sparkled target is done', () => {
  assert.strictEqual(sparkle.nextAction({ target: ship(1, 60) }).action, 'done')
})

test('no target means done', () => {
  assert.strictEqual(sparkle.nextAction({}).action, 'done')
})

test('a 大破 fleet does not grind', () => {
  // 1-1 is exactly where careless grinding sinks ships
  const result = sparkle.nextAction({ target: ship(1, 45), taiha: [{ name: 'x' }] })
  assert.strictEqual(result.action, 'skip')
  assert.match(result.reason, /大破/)
})

test('a run is proposed with a step count', () => {
  const result = sparkle.nextAction({ target: ship(1, 45) })
  assert.strictEqual(result.action, 'run')
  assert.strictEqual(result.steps, 1) // 45 to 50 at 13/run
})

test('the run budget stops the loop', () => {
  const result = sparkle.nextAction({ target: ship(1, 45), runsWanted: 2, runsDone: 2 })
  assert.strictEqual(result.action, 'skip')
})

console.log('measuring a run')

test('a good run is read back from the morale it produced', () => {
  const measured = sparkle.measureRun(ship(1, 30), ship(1, 43))
  assert.strictEqual(measured.delta, 13)
  assert.strictEqual(measured.improved, true)
  assert.strictEqual(measured.looksLike, 'flagship-mvp')
})

test('a run that lost morale is reported as such', () => {
  // what an escort sees, or a flagship after a retreat: a sign something is wrong
  const measured = sparkle.measureRun(ship(1, 30), ship(1, 17))
  assert.strictEqual(measured.delta, -13)
  assert.strictEqual(measured.improved, false)
  assert.strictEqual(measured.looksLike, 'escort-or-retreat')
})

test('a missing ship does not crash the measurement', () => {
  assert.strictEqual(sparkle.measureRun(null, ship(1, 30)).delta, 0)
})

console.log('the 40 line')

test('below 40 the ship may not be ground', () => {
  // sortieing a tired ship makes it more tired: 回港 costs 15 while a non-flagship earns 1-2
  assert.strictEqual(sparkle.GRINDABLE_COND, 40)
  assert.strictEqual(sparkle.canGrind({ cond: 39 }), false)
  assert.strictEqual(sparkle.canGrind({ cond: 40 }), true)
  assert.strictEqual(sparkle.canGrind({ cond: 49 }), true)
  // already sparkled is not "grindable" either
  assert.strictEqual(sparkle.canGrind({ cond: 50 }), false)
})

test('a tired ship is reported as waiting, not as a failure', () => {
  // "come back later" and "something broke" need different handling, so the action differs
  const result = sparkle.nextAction({ target: ship(1, 35) })
  assert.strictEqual(result.action, 'wait')
  assert.match(result.reason, /低于 40/)
})

test('targets exclude the tired ones', () => {
  const list = [ship(1, 20), ship(2, 45), ship(3, 60), ship(4, 50)]
  const out = sparkle.targets(list)
  assert.deepStrictEqual(out.map(s => s.id), [2], 'only ships that can actually be ground')
})

test('the waiting list is what targets leaves out', () => {
  const list = [ship(1, 20), ship(2, 39), ship(3, 45), ship(4, 60)]
  assert.deepStrictEqual(sparkle.waiting(list).map(s => s.id), [1, 2])
})

test('natural recovery is +3 every three minutes, capped at 49', () => {
  // the cap is why a tired ship can be left alone and come back ready
  assert.strictEqual(sparkle.RECOVERY.perTick, 3)
  assert.strictEqual(sparkle.RECOVERY.tickMs, 3 * 60 * 1000)
  assert.strictEqual(sparkle.RECOVERY.cap, 49)
})

console.log('the map')

test('1-1 is the map, and it is two nodes', () => {
  assert.strictEqual(sparkle.SPARKLE_MAP.id, '1-1')
  assert.strictEqual(sparkle.SPARKLE_MAP.mapIndex, 0)
  assert.strictEqual(sparkle.SPARKLE_NODES, 2)
})

console.log(`\n${passed} tests passed`)

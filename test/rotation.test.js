const assert = require('assert')
const fs = require('fs')
const path = require('path')

const SRC = path.join(__dirname, '..', 'src')
const rotation = require('../src/fleet-rotation')

let passed = 0
function test(name, fn) {
  fn()
  passed += 1
  console.log(`  ok  ${name}`)
}

console.log('舰队轮换')

test('an empty list means "only the configured fleet"', () => {
  // everyone who has not asked for rotation keeps exactly the old behaviour
  assert.deepStrictEqual(rotation.rotationOrder({ fleet: 3, fleets: [] }), [3])
  assert.deepStrictEqual(rotation.rotationOrder({ fleet: 2 }), [2])
  assert.deepStrictEqual(rotation.rotationOrder({}), [1], 'and a missing setting means fleet 1')
})

test('the list is the order the player wrote', () => {
  assert.deepStrictEqual(rotation.rotationOrder({ fleets: [2, 1, 3] }), [2, 1, 3])
})

test('duplicates and nonsense are dropped', () => {
  assert.deepStrictEqual(rotation.rotationOrder({ fleets: [1, 1, 2] }), [1, 2])
  assert.deepStrictEqual(rotation.rotationOrder({ fleets: [0, 5, 2, 'x'] }), [2], 'only fleets 1..4')
})

test('a preset is matched by fleet id', () => {
  const cfg = { fleetPresets: { 1: '主力', 2: '备用' } }
  assert.strictEqual(rotation.presetFor(cfg, 1), '主力')
  assert.strictEqual(rotation.presetFor(cfg, 2), '备用')
  assert.strictEqual(rotation.presetFor(cfg, 3), null, 'a fleet without one sails as it is')
  assert.strictEqual(rotation.presetFor({}, 1), null)
})

test('repair happens before the morale judgement', () => {
  // the player's stated order: a bucket is spent first, and only then is the fleet judged
  const src = fs.readFileSync(path.join(SRC, 'fleet-rotation.js'), 'utf8')
  const at = src.indexOf('async function checkFleet')
  const body = src.slice(at, src.indexOf('async function pickFleet', at))
  const repairAt = body.indexOf('preflight.beforeSortie')
  const moraleAt = body.indexOf('fleetShips(deckId)')
  assert.ok(repairAt > 0, 'it repairs')
  assert.ok(moraleAt > 0, 'and reads morale')
  assert.ok(repairAt < moraleAt, 'repair comes first')
})

test('the bucket choice is passed through to the repair', () => {
  const src = fs.readFileSync(path.join(SRC, 'fleet-rotation.js'), 'utf8')
  const at = src.indexOf('async function checkFleet')
  const body = src.slice(at, at + 900)
  assert.match(body, /useBucket: options\.useBucket/, 'the setting reaches preflight')
})

test('entries are tried in order and the first able one wins', () => {
  const src = fs.readFileSync(path.join(SRC, 'fleet-rotation.js'), 'utf8')
  const at = src.indexOf('async function pickFleet')
  const body = src.slice(at)
  assert.match(body, /for \(let index = 0; index < walked\.length/, 'it walks every entry')
  assert.match(body, /if \(check\.ok\)/, 'and stops at the first that passes')
  assert.match(body, /tried\.push/, 'recording why the others were refused')
})

test('a fleet is rebuilt from its preset before it is judged', () => {
  // a rotation fleet that lost ships has to be whole again before the check means anything
  const src = fs.readFileSync(path.join(SRC, 'fleet-rotation.js'), 'utf8')
  const at = src.indexOf('async function pickFleet')
  const body = src.slice(at, at + 3000)
  const composeAt = body.indexOf('.applyDeck(')
  const checkAt = body.indexOf('await checkFleet(')
  assert.ok(composeAt > 0, 'it composes')
  assert.ok(checkAt > 0, 'and checks')
  assert.ok(composeAt < checkAt, 'composition first')
})

test('the sortie flow rotates on any entry that carries a preset', () => {
  // one entry with a preset still has to rebuild the fleet, so it takes the rotation path
  const src = fs.readFileSync(path.join(SRC, 'sortie-flow.js'), 'utf8')
  assert.match(src, /const rotation = require\('\.\/fleet-rotation'\)/)
  assert.match(src, /rotationEntries = rotation\.rotationEntries\(sortieCfg\)/)
  assert.match(src, /rotationEntries\.length > 1/)
  assert.match(src, /deckId = picked\.deckId/, 'the chosen fleet replaces the configured one')
})

test('the settings carry the rotation keys', () => {
  const settings = fs.readFileSync(path.join(SRC, 'settings.js'), 'utf8')
  assert.match(settings, /fleets: \[\]/, 'legacy rotation list defaults to empty')
  assert.match(settings, /fleetPresets: \{\}/, 'and so does the legacy preset map')
  assert.match(settings, /rotation: \[\]/, 'the additive rotation list defaults to empty')
})

test('the sortie flow falls back to the morale floor setting', () => {
  // 偷资源 calls runSortie without `condFloor`, and the rotation path used to pass that
  // undefined straight through — so the first entry always sailed, no matter how tired.
  const src = fs.readFileSync(path.join(SRC, 'sortie-flow.js'), 'utf8')
  const at = src.indexOf('const sortieCfg = live.sortie')
  assert.ok(at > 0, 'the settings block is read')
  const resolveAt = src.indexOf('const condFloor', at)
  assert.ok(resolveAt > at, 'the floor is resolved right after the settings')
  const resolveBody = src.slice(resolveAt, resolveAt + 300)
  assert.match(resolveBody, /Number\(sortieCfg\.moraleMin\)/, 'falling back to the player setting')

  // and that resolved value is what reaches the rotation search
  const pickAt = src.indexOf('rotation.pickFleet(')
  assert.ok(pickAt > resolveAt, 'the rotation search comes later')
  const pickBody = src.slice(pickAt, pickAt + 1200)
  assert.match(pickBody, /condFloor,/, 'the resolved value reaches pickFleet')
  assert.ok(!/condFloor: options\.condFloor/.test(pickBody), 'not the raw option')
})

console.log('添加式轮换（同一支舰队可以加多条）')

test('entries keep the order they were added in, and allow repeats', () => {
  const cfg = {
    rotation: [
      { deckId: 3, preset: '主力' },
      { deckId: 1, preset: '备用' },
      { deckId: 3, preset: '轻编' },
    ],
  }
  assert.deepStrictEqual(rotation.rotationEntries(cfg), [
    { deckId: 3, preset: '主力' },
    { deckId: 1, preset: '备用' },
    { deckId: 3, preset: '轻编' },
  ])
  // the distinct-fleet view collapses the repeat, but the entry list does not
  assert.deepStrictEqual(rotation.rotationOrder(cfg), [3, 1])
})

test('an entry may carry no preset at all', () => {
  assert.deepStrictEqual(rotation.rotationEntries({ rotation: [{ deckId: 2 }] }), [
    { deckId: 2, preset: '' },
  ])
})

test('nonsense entries are dropped instead of breaking the run', () => {
  const cfg = {
    rotation: [
      null,
      { deckId: 0, preset: 'x' },
      { deckId: 9, preset: 'x' },
      { deckId: 'a', preset: 'x' },
      { deckId: 2, preset: 42 },
    ],
  }
  assert.deepStrictEqual(rotation.rotationEntries(cfg), [{ deckId: 2, preset: '' }])
})

test('an empty rotation falls back to the legacy fleets setting', () => {
  // nobody who never touched the new list changes behaviour
  const cfg = { rotation: [], fleets: [2, 3], fleetPresets: { 3: '主力' } }
  assert.deepStrictEqual(rotation.rotationEntries(cfg), [
    { deckId: 2, preset: '' },
    { deckId: 3, preset: '主力' },
  ])
})

test('the rotation list wins over the legacy settings', () => {
  const cfg = { rotation: [{ deckId: 4, preset: 'p' }], fleets: [1, 2], fleetPresets: {} }
  assert.deepStrictEqual(rotation.rotationEntries(cfg), [{ deckId: 4, preset: 'p' }])
})

test('an absurdly long rotation is capped', () => {
  const rotationList = Array.from({ length: 50 }, () => ({ deckId: 1, preset: 'p' }))
  assert.strictEqual(rotation.rotationEntries({ rotation: rotationList }).length, rotation.MAX_ENTRIES)
})

test('a deck id is validated the same way everywhere', () => {  assert.strictEqual(rotation.validDeck(1), 1)
  assert.strictEqual(rotation.validDeck('4'), 4)
  assert.strictEqual(rotation.validDeck(0), null)
  assert.strictEqual(rotation.validDeck(5), null)
  assert.strictEqual(rotation.validDeck('x'), null)
  assert.strictEqual(rotation.validPreset(' 主力 '), '主力')
  assert.strictEqual(rotation.validPreset('   '), '')
  assert.strictEqual(rotation.validPreset(null), '')
})

/* ------------------------------------------------------------------ *
 * behaviour: the same fleet listed twice is recomposed before each try
 * ------------------------------------------------------------------ */

const settingsModule = require('../src/settings')
const preflight = require('../src/preflight')
const formationFlow = require('../src/formation-flow')
const sparkleFlow = require('../src/sparkle-flow')
const sortiePlan = require('../src/sortie-plan')
const poiModule = require('../src/poi')
const sortieFlow = require('../src/sortie-flow')

/** Run `body` with the game-facing dependencies replaced, then put them back. */
async function withStubs(stubs, body) {
  const saved = []
  for (const [target, key, value] of stubs) {
    saved.push([target, key, target[key]])
    target[key] = value
  }
  try {
    return await body()
  } finally {
    for (const [target, key, value] of saved.reverse()) target[key] = value
  }
}

/** The fixtures shared by the behaviour tests below. */
function stubWorld(options) {
  const composed = []
  const presets = {
    主力: { fleetId: 3, ships: [10, 11, 12], equips: [] },
    轻编: { fleetId: 3, ships: [20, 21], equips: [] },
  }
  return {
    composed,
    presets,
    stubs: [
      [settingsModule.settings, 'readData', (key) => (key === 'fleetPresets' ? presets : null)],
      [
        formationFlow,
        'applyDeck',
        async (deckId, ships) => {
          composed.push({ deckId, ships })
          return { ok: true }
        },
      ],
      [preflight, 'beforeSortie', async (deckId) => ({ ok: true })],
      [sparkleFlow, 'fleetShips', () => [{ cond: 80 }]],
      [sortieFlow, 'fleetShips', () => [{ id: 1, hp: 20, maxHp: 20 }]],
      [poiModule, 'getDockStatus', () => []],
      [sortiePlan, 'decideBeforeSortie', () => ({ action: options.verdict })],
    ],
  }
}

async function main() {
  console.log('同一支舰队加多条时的实际行为')
  let behaviours = 0

  // 3 队第一条「主力」不可用，第二条「轻编」可用：必须重新编成再判定
  {
    let attempt = 0
    const world = stubWorld({ verdict: 'sortie' })
    // the first entry fails, the second one passes — the check itself decides
    world.stubs.push([
      preflight,
      'beforeSortie',
      async () => {
        attempt += 1
        return attempt === 1 ? { ok: false, action: 'skip', reason: '士气不足' } : { ok: true }
      },
    ])
    const cfg = {
      rotation: [
        { deckId: 3, preset: '主力' },
        { deckId: 3, preset: '轻编' },
      ],
    }
    const result = await withStubs(world.stubs, () => rotation.pickFleet(cfg, {}))
    assert.strictEqual(result.ok, true, 'the second composition should be able to sail')
    assert.strictEqual(result.deckId, 3)
    assert.strictEqual(result.index, 1, 'it is the second entry that went')
    assert.strictEqual(result.preset, '轻编')
    assert.deepStrictEqual(
      world.composed,
      [
        { deckId: 3, ships: [10, 11, 12] },
        { deckId: 3, ships: [20, 21] },
      ],
      'each attempt composes its own preset, in order',
    )
    assert.strictEqual(world.composed.length, 2, 'the fleet is recomposed, not reused')
    assert.strictEqual(result.tried.length, 1)
    assert.strictEqual(result.tried[0].preset, '主力')
    behaviours += 1
  }

  // 全部不可用时，理由里要能分辨是哪一条
  {
    const world = stubWorld({ verdict: 'skip' })
    world.stubs.push([
      preflight,
      'beforeSortie',
      async () => ({ ok: false, action: 'skip', reason: '修理中' }),
    ])
    const cfg = {
      rotation: [
        { deckId: 1, preset: '主力' },
        { deckId: 2, preset: '' },
      ],
    }
    const result = await withStubs(world.stubs, () => rotation.pickFleet(cfg, {}))
    assert.strictEqual(result.ok, false)
    assert.match(result.reason, /第1队「主力」：修理中/, 'a preset entry names its preset')
    assert.match(result.reason, /第2队：修理中/, 'a plain entry does not')
    behaviours += 1
  }

  // 第一条因省桶修理而 pending，第二条没伤：必须切到第二条，且不去等待第一条的修理
  {
    let waited = false
    const world = stubWorld({ verdict: 'sortie' })
    let attempt = 0
    world.stubs.push([
      preflight,
      'beforeSortie',
      async () => {
        attempt += 1
        return attempt === 1
          ? { ok: false, action: 'repair-pending', reason: '修理中：松輪改', pending: ['松輪改'], pendingIds: [5664] }
          : { ok: true }
      },
    ])
    world.stubs.push([
      preflight,
      'waitForShipsRepaired',
      async () => { waited = true; return { ok: true } },
    ])
    const cfg = {
      rotation: [
        { deckId: 3, preset: '主力' },
        { deckId: 3, preset: '轻编' },
      ],
    }
    const result = await withStubs(world.stubs, () => rotation.pickFleet(cfg, {}))
    assert.strictEqual(result.ok, true, 'the healthy second entry sails')
    assert.strictEqual(result.index, 1)
    assert.strictEqual(waited, false, 'no blocking wait when another entry can sail')
    assert.strictEqual(result.tried[0].pending, true, 'the first entry is recorded as pending')
    behaviours += 1
  }

  // 全部条目都只是修理中：等一次，然后重新检查并出击
  {
    let waitCalls = 0
    let attempts = 0
    const world = stubWorld({ verdict: 'sortie' })
    world.stubs.push([
      preflight,
      'beforeSortie',
      async () => {
        attempts += 1
        // pending on the first pass, healthy on the retry after the wait
        return attempts <= 2
          ? { ok: false, action: 'repair-pending', reason: '修理中', pending: ['X'], pendingIds: [1, 2] }
          : { ok: true }
      },
    ])
    world.stubs.push([
      preflight,
      'waitForShipsRepaired',
      async (ids) => {
        waitCalls += 1
        assert.deepStrictEqual(ids.sort(), [1, 2], 'waits for exactly the pending ships')
        return { ok: true }
      },
    ])
    const cfg = { rotation: [{ deckId: 3, preset: '主力' }, { deckId: 3, preset: '轻编' }] }
    const result = await withStubs(world.stubs, () => rotation.pickFleet(cfg, {}))
    assert.strictEqual(result.ok, true, 'a sail is found after the wait')
    assert.strictEqual(waitCalls, 1, 'the repairs are waited for exactly once')
    assert.strictEqual(attempts, 3, 'two entries on pass one, then the retry rechecks')
    behaviours += 1
  }

  // 没有预设的条目不应该触发编成
  {
    const world = stubWorld({ verdict: 'sortie' })
    const result = await withStubs(world.stubs, () =>
      rotation.pickFleet({ rotation: [{ deckId: 2, preset: '' }] }, {}),
    )
    assert.strictEqual(result.ok, true)
    assert.strictEqual(world.composed.length, 0, 'nothing to compose, so nothing is touched')
    behaviours += 1
  }

  // 方案名不存在时禁止以旧装备出击
  {
    const world = stubWorld({ verdict: 'sortie' })
    const result = await withStubs(world.stubs, () =>
      rotation.pickFleet({ rotation: [{ deckId: 1, preset: '不存在的方案' }] }, {}),
    )
    assert.strictEqual(result.ok, false, 'cannot equip a missing preset')
    assert.strictEqual(world.composed.length, 0)
    behaviours += 1
  }

  for (const ok of [false, true]) {
    const world = stubWorld({ verdict: 'sortie' })
    world.presets.主力.equips = [[68]]
    const order = []
    world.stubs.push([preflight, 'beforeSortie', async () => { order.push('repair'); return { ok: true } }])
    world.stubs.push([require('../src/remodel-flow'), 'applyDeckEquipment', async () => {
      order.push('equip')
      return { ok, reason: '装备不足' }
    }])
    const result = await withStubs(world.stubs, () =>
      rotation.pickFleet({ rotation: [{ deckId: 3, preset: '主力' }] }))
    assert.deepStrictEqual(order, ['repair', 'equip'])
    assert.strictEqual(result.ok, ok)
    behaviours += 1
  }

  for (const initial of [{ useBucket: false }, { useBucket: true, bucketRepairMinutes: 60 }]) {
    let docks = [10, 11].map((shipId, i) => ({ id: i + 1, shipId, state: 1, remain: 600000 }))
    let policy = initial
    const calls = []
    const result = await withStubs([
      [poiModule, 'getDockStatus', () => docks],
      [poiModule, 'getResourceMap', () => ({ 桶: 2 })],
      [require('../src/pacing'), 'pause', async () => {
        calls.push('wait')
        if (calls.length > 4) throw Error('wait loop')
        policy = { useBucket: true, bucketRepairMinutes: 0 }
      }],
      [require('../src/expedition-flow'), 'returnToPort', async () => ({ ok: false })],
      [sortieFlow, 'portIsShowing', async () => { calls.push('refresh'); return false }],
      [require('../src/dock-flow'), 'goToDock', async () => ({ ok: true })],
      [require('../src/dock-flow'), 'speedUpDock', async (slot, label, opts) => {
        calls.push([slot, opts.shipId])
        docks = docks.filter(d => d.id !== slot)
        return { ok: true }
      }],
    ], () => preflight.waitForShipsRepaired([11], { readBucketPolicy: () => policy }))
    assert.strictEqual(result.ok, true)
    assert.deepStrictEqual(calls, ['wait', [2, 11], 'refresh'])
    behaviours += 1
  }

  // compose:false 时完全不碰编成
  {
    const world = stubWorld({ verdict: 'sortie' })
    const result = await withStubs(world.stubs, () =>
      rotation.pickFleet({ rotation: [{ deckId: 3, preset: '主力' }] }, { compose: false }),
    )
    assert.strictEqual(result.ok, true)
    assert.strictEqual(world.composed.length, 0)
    behaviours += 1
  }

  console.log(`\n${passed + behaviours} tests passed`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})

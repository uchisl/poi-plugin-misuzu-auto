'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const plan = require('../src/lbas-plan')
const screen = require('../src/lbas-screen')
const flow = require('../src/lbas-flow')
const auto = require('../src/lbas-auto')
const { settings } = require('../src/settings')
const { accountCache, planKey } = require('../src/quest-plan-cache')
const def = { sortieSquadrons: 2, distances: { J: 4, M: 5 } }
const pairs = [['M', 'M'], ['M', 'M']]
const plane = (id, uid = id) => ({ id, uid, lv: 0, alv: 3, count: 18, max: 18, state: 1, cond: 0 })
const base = (rid, ...ids) => ({ rid, action: 1, distance: 5, planes: ids.map(id => plane(id)) })
const group = (...ids) => ({ planes: ids.map(id => plane(id)), targets: ['M', 'M'] })

test('default boss pairs and independent custom waves for each active base', () => {
  assert.deepEqual(plan.targets('6-5', {}, def), pairs)
  for (const [map, boss] of [['6-4', 'N'], ['7-4', 'P']]) {
    assert.deepEqual(plan.targets(map, {}, { sortieSquadrons: 1, distances: { [boss]: 5 } }), [[boss, boss]])
  }
  const targets = plan.targets('6-5', { targets: [['j', 'M']] }, def)
  assert.deepEqual(targets, [['J', 'M'], ['M', 'M']])
  assert.throws(() => plan.targets('6-5', { targets: [['X']] }, def))
  assert.throws(() => plan.verifyGroups([group(), group()], targets))
  const info = { api_cleared: 1 }
  const q = auto.request('6-5', targets, info)
  assert.ok(!q.args.includes('--healthy'), 'regular LBAS planning no longer filters damaged ships')
  assert.deepEqual(q.args.slice(-3), ['J,M;M,M', '--phase', 'post'])
  assert.notEqual(planKey(q), planKey(auto.request('6-5', pairs, info)))
  assert.notEqual(planKey(q), planKey(auto.request('6-5', targets, {})))
})

test('continuous quests plan and sail with LBAS using the current aircraft config', async t => {
  const chain = require('../src/quest-chain')
  const flowSortie = require('../src/sortie-flow')
  const poi = require('../src/poi')
  const air = [group(1, 2, 3, 4), group(5, 6, 7, 8)]
  air[0].targets = ['J', 'M']
  const config = { enabled: true, auto: true, targets: [['J', 'M']] }
  const saved = settings.save({
    ...settings.get(), sortie: { ...settings.get().sortie, lbas: { '6-5': config } },
  })
  try {
    t.mock.method(plan, 'spec', () => ({ ...def, area: 6 }))
    t.mock.method(flow, 'bases', () => [base(1, 1, 2, 3, 4), base(2, 5, 6, 7, 8)])
    t.mock.method(poi, 'getStore', key => key === 'info.maps' ? { 65: { api_cleared: 1 } } : undefined)
    t.mock.method(poi, 'getShips', () => ({}))
    const events = []
    const q = { no: 9999, code: 'BwQ', key: 'q', map: '6-5', rank: 'S', args: ['--obj', 'bossS'] }
    const services = {
      optimize(task) {
        events.push(task.args.join(' '))
        return { ships: [1], equips: [[0]], rate: 81, tactics: { map: '6-5' }, air }
      },
      validate() { events.push('validated') },
      planCache: () => null,
    }
    const resolved = await chain.resolvePlan(q, services, null, () => true, () => {})
    assert.equal(resolved.plan.air, air)
    assert.deepEqual(events, ['--obj bossS --lbas auto --lbas-targets J,M;M,M --phase post', 'validated'])
    assert.ok(!events[0].includes('--healthy'))
    assert.ok(!q.args.includes('--lbas'), 'the quest catalog object is not mutated')
    const options = chain.sortieOptions(q, resolved.plan)
    assert.equal(options.questChain, true)
    assert.deepEqual(options.lbas, config)
    assert.equal(options.air, air)
    assert.equal(chain.sortieOptions(q, { tactics: { map: '6-5' } }).air, undefined)
    assert.equal(chain.sortieOptions({ ...q, map: '2-5' }).lbas, undefined)
    // lbas-auto requests already carry the flags; resolvePlan must not duplicate them.
    events.length = 0
    await chain.resolvePlan(auto.request('6-5', pairs, {}), services, null, () => true, () => {})
    assert.equal((events[0].match(/--lbas-targets/g) || []).length, 1)
    assert.equal(events[0].split(' ').filter(x => x === '--lbas').length, 1)
    // real validate rejects an LBAS-enabled plan that has no aircraft composition.
    const validate = chain.liveServices().validate
    assert.throws(() => validate({ map: '6-5', args: [] },
      { ships: [], equips: [[0]], rate: 80, tactics: { map: '6-5' } }), /缺少陆航出击编成/)
    // quest-chain sortie options carry LBAS while regular sorties keep reading the page map.
    assert.equal(flowSortie.sortieLbas({ questChain: true, lbas: config }, '6-5', { lbas: {} }), config)
    assert.equal(flowSortie.sortieLbas({ questChain: true }, '6-5', { lbas: { '6-5': config } }), undefined)
    assert.equal(flowSortie.sortieLbas({ farmStop: true }, '6-5', { lbas: { '6-5': config } }), undefined)
    assert.equal(flowSortie.sortieLbas({}, '6-5', { lbas: { '6-5': config } }), config)
    // the quest LBAS guard stops if the config changes mid-sortie.
    let live = { sortie: { lbas: { '6-5': { ...config } } } }
    const guard = auto.guardQuest('6-5', config, { current: () => true }, { get: () => live })
    assert.ok(guard())
    live = { sortie: { lbas: { '6-5': { ...config, targets: [['M', 'M']] } } } }
    assert.ok(!guard())
  } finally {
    settings.save(saved)
  }
})

test('turning off or changing the map invalidates the outstanding BrainOff job', () => {
  const config = { enabled: true, auto: true }
  const cfg = { master: true, sortie: { world: 6, mapIndex: 4, enabled: true, fleet: 1, lbas: { '6-5': config } } }
  const valid = auto.guard('6-5', config, {}, { get: () => cfg })
  assert.ok(valid())
  cfg.sortie.mapIndex = 3
  assert.ok(!valid())
  cfg.sortie.mapIndex = 4
  cfg.master = false
  assert.ok(!valid())
  cfg.master = true
  config.targets = pairs
  assert.ok(!valid())
})

test('sortie count, fatigue, relocation, range and jet override', () => {
  const b = base(2, 1, 2, 3, 4)
  const all = [base(1), b, base(3)]
  const { active } = plan.actions('6-5', { actions: { 1: '2' } }, all, def)
  assert.deepEqual(active.map(b => b.rid), [2, 3])
  assert.throws(() => plan.actions('6-5', {}, all, def))
  assert.throws(() => plan.actions('6-5', { auto: true }, [b], def))
  assert.throws(() => plan.actions('6-5', { actions: { 3: 1 } }, [b], def))
  assert.ok(plan.ready(b))
  b.planes[1].count--
  assert.equal(plan.ready(b), false)
  b.planes[1].cond = 2
  assert.throws(() => plan.ready(b), /疲劳/)
  b.planes[1].state = 2
  assert.throws(() => plan.ready(b), /转场/)
  b.distance = 4
  assert.throws(() => plan.checkRange(def, b, ['J', 'M']), /航程/)
  plan.checkRange({ ...def, distanceOverrides: [{ node: 'M', ifAnyPlaneIds: [1], radius: 2 }] }, b, pairs[0])
})

test('swap before replacing, keep matching slots, never take a plane from a third party', () => {
  const bases = [base(1, 1, 2, 3, 4), base(2, 5, 6, 7, 8)]
  const goals = [group(3, 2, 1, 9), group(7, 4, 5, 10)]
  const move = plan.moves(bases, goals)
  assert.deepEqual([move.rid, move.slot, move.donor.rid, move.donor.slot], [2, 1, 1, 3])
  const item = { ...plane(4), exchange: true, used: true, owner: 1 }
  assert.ok(flow.compatibleItem(item, move))
  for (const diff of [{ uid: 9 }, { owner: 3 }, { exchange: false }, { alv: 5 }]) {
    assert.ok(!flow.compatibleItem({ ...item, ...diff }, move))
  }
  assert.ok(!flow.compatibleItem(item, { plane: plane(4) }))
  assert.equal(plan.moves([bases[0]], [group(4, 2, 1, 3)]), undefined)
  const inventory = [9, 10].map(api_id => ({ api_id, api_slotitem_id: api_id, api_alv: 3 }))
  plan.checkStock(bases, goals, [], inventory, new Map())
  assert.throws(() => plan.checkStock(bases, goals, [], inventory, new Set([9])))
  assert.throws(() => plan.checkStock(bases, goals, [{ api_plane_info: [{ api_slotid: 10 }] }], inventory, new Map()))
})

test('fleet start button below radar and wave selection read back from the game scene', () => {
  const rect = (x, y, width, height) => ({ parent: {}, getBounds: () => ({ x, y, width, height }) })
  const fleet = screen.inspect({ _onDeckChange: true, _selected_map: { _o: { api_id: 65 } }, _deck_id: 1,
    _btn: { _airunit: {}, _btn: { ...rect(796, 633, 252, 43), interactive: true } } })
  assert.deepEqual(fleet, { mapId: 65, deck: 1, start: { gx: 922, gy: 655 } })
  const title = { ...rect(14, 60, 285, 72), _complete: true, interactive: true, _airunit_count: 3,
    _airunit_id: 1, parent: { _panel: { ...rect(25, 122, 336, 536), _selected_airunit_id: 1 } } }
  const layer = { _onDoubleClick: true, _selected_spot_no: [13, 13], _points: [
    { _no: 13, _clickCircle: { interactive: true }, worldTransform: { tx: 972, ty: 216 } },
  ] }
  const view = screen.targeting({ children: [title, layer] })
  assert.deepEqual(view.selected, [13, 13])
  assert.deepEqual(view.launch, { gx: 157, gy: 96 })
  assert.equal(flow.targetPoint(view, [972, 216]).no, 13)
  assert.throws(() => flow.targetPoint(view, [992, 216]))
  view.points[0].covered = true
  assert.throws(() => flow.targetPoint(view, [972, 216]))
})

test('cache preserves base details but no live game objects', () => {
  let data = {}
  const cache = accountCache({ readData: () => data, writeData: (_, value) => { data = value } }, {
    getBasic: () => ({ api_member_id: 1 }), getShips: () => ({ 1: { api_ship_id: 2 } }),
  })
  const air = plan.planesFrom({ options: { squadrons: [group(1, 2, 3, 4)] } })
  cache.set('test', { ships: [1], equips: [[5]], rate: 75, air })
  assert.deepEqual(cache.get('test').air, air)
  assert.equal(air[0].planes[0].uid, undefined)
})

test('dispatch verifies both waves on each unit and rejects a conflicting selection', async () => {
  const orders = [{ rid: 1, targets: ['M', 'M'] }, { rid: 3, targets: ['J', 'M'] }]
  const spots = { M: [972, 216], J: [897, 386] }
  const points = [{ no: 13, gx: 972, gy: 216 }, { no: 10, gx: 897, gy: 386 }]
  let rid = 1
  let selected = []
  const actions = []
  const read = () => ({ rid, selected: selected.slice(), points, launch: selected.length === 2 && { gx: 157, gy: 96 } })
  const click = p => {
    actions.push([rid, p.no || 'launch'])
    if (p.no) selected.push(p.no)
    else {
      assert.equal(selected.length, 2)
      rid = 3
      selected = []
    }
  }
  const run = () => flow.dispatch('6-5', orders, click, read, spots, async () => {})
  await run()
  assert.deepEqual(actions, [[1, 13], [1, 13], [1, 'launch'], [3, 10], [3, 13], [3, 'launch']])
  rid = 1
  selected = [10]
  await assert.rejects(run, /已有其他目标/)
  assert.equal(actions.length, 6)
})

test('regular auto sortie passes the selected targets, fleet and tactics through the quest planner', async t => {
  const chain = require('../src/quest-chain')
  const poi = require('../src/poi')
  const air = [group(1, 2, 3, 4), group(5, 6, 7, 8)]
  air[0].targets = ['J', 'M']
  const cfg = { enabled: true, auto: true, targets: [['J', 'M']] }
  const events = []
  let rate = 81
  const fleet = { ships: [1], air, tactics: { map: '6-5' } }
  t.mock.method(plan, 'spec', () => ({ ...def, area: 6 }))
  t.mock.method(flow, 'bases', () => [base(1, 1, 2, 3, 4), base(2, 5, 6, 7, 8)])
  t.mock.method(poi, 'getStore', key => key === 'info.maps' ? { 65: { api_cleared: 1 } } : undefined)
  t.mock.method(poi, 'getShips', () => ({}))
  t.mock.method(chain, 'liveServices', () => ({
    planCache: () => null,
    optimize(q) {
      events.push(q.args.slice(-3).join(' '))
      return { ...fleet, rate }
    },
    validate() { events.push('validated') },
    matches: () => events.includes('applied'),
    apply() { events.push('applied'); return { ok: true } },
  }))
  const run = () => auto.run('6-5', cfg, { current: () => true, fleetId: 1 }, async options => {
    assert.ok((await options.afterRepair()).ok)
    assert.equal(options.air, air)
    assert.equal(options.tactics, fleet.tactics)
    assert.equal(options.allowTaihaAdvance, false)
    events.push('sailed')
    return { ok: true }
  })
  assert.ok((await run()).ok)
  assert.deepEqual(events, ['J,M;M,M --phase post', 'validated', 'applied', 'sailed'])
  events.length = 0
  rate = 29
  assert.match((await run()).reason, /低于 30%/)
  assert.equal(events.length, 1)
})

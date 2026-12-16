'use strict'

const assert = require('assert')
const { createRunner, sortieOptions } = require('../src/quest-chain')
const catalog = require('../src/quest-catalog')
const { matches, composition } = require('../src/quest-brainoff')
const { DEFAULTS } = require('../src/settings')
const { decideNightFight } = require('../src/sortie-plan')

function fixture(order, rate) {
  let cfg = { ...DEFAULTS, master: true, questChain: { ...DEFAULTS.questChain, enabled: true, order } }
  const store = { get: () => cfg, update: fn => { cfg = fn(cfg) } }
  let equipped = false
  const events = []
  const services = {
    records: () => ({}),
    sync: async (no, options) => {
      events.push(options.accept ? 'accept' : 'read')
      return { ok: true, action: options.accept ? 'active' : 'available' }
    },
    optimize: async q => { events.push(q.map); return { rate } },
    validate() {},
    matches: () => equipped,
    apply: async () => { events.push('apply'); equipped = true; return { ok: true } },
    sortie: async () => { events.push('sortie'); return { ok: true, action: 'port' } },
  }
  return { store, services, events, step: createRunner(store, services), chain: () => cfg.questChain }
}

async function main() {
  const [bw, bm, sub] = catalog.parseOrder('bw10，249 → Bm2')
  assert.deepStrictEqual([bw.no, bm.no, sub.no], [261, 249, 256])
  assert.throws(() => catalog.parseOrder('Bw10,261'))
  assert.throws(() => catalog.parseOrder('invalid'))
  assert.strictEqual(sortieOptions(bw).mapIndex, 4)
  assert.strictEqual(sortieOptions(sub).world, 6)
  assert.strictEqual(decideNightFight({ policy: 'bossOnly', boss: true }).action, 'night')
  assert.strictEqual(decideNightFight({ policy: 'bossOnly', boss: false }).action, 'noNight')
  const plan = composition(bw, { map: '1-5', ships: [{ rosterId: 12, slots: [{ masterId: 42 }] }] })
  const fleet = [{ api_id: 12, api_slot: [10] }]
  assert(matches(plan, fleet, { 10: { api_slotitem_id: 42 } }))
  assert(!matches(plan, fleet, {}))
  const expanded = composition(bw, {
    map: '1-5', ships: [{ rosterId: 12, slots: [{ masterId: 42 }], exSlot: { masterId: 129 } }],
  })
  const items = { 10: { api_slotitem_id: 42 }, 11: { api_slotitem_id: 129 } }
  assert.strictEqual(expanded.equips[0][6], 129)
  assert(!matches(expanded, fleet, items))
  assert(matches(expanded, [{ ...fleet[0], api_slot_ex: 11 }], items))
  assert.throws(() => composition(bm, { map: '2-5', ships: [{ rosterId: 5, name: '妙高' }] }))

  const low = fixture('Bw10,Bm1', 29.99)
  await low.step()
  assert.deepStrictEqual(low.events, ['read', '1-5'])
  assert.strictEqual(low.chain().index, 1)
  const data = require('../src/quest-data')
  assert(data.acceptanceSkips('').includes(261))
  data.resetCache()
  assert(!data.acceptanceSkips('').includes(261))
  assert.match(low.chain().notices[0], /29.99% 低于 30%/)
  await low.step()
  assert(!low.chain().enabled)
  const unknown = fixture('Bw10', null)
  await unknown.step()
  assert.deepStrictEqual(unknown.events, ['read', '1-5'])

  for (const ok of [true, false]) {
    const run = fixture('Bw10', 50)
    let matched = true
    run.services.matches = () => matched
    run.services.equip = async () => { matched = ok; return { ok: true } }
    let checked
    run.services.sortie = async options => {
      matched = false
      checked = await options.afterRepair()
      return checked
    }
    await run.step()
    assert.strictEqual(checked.ok, ok)
  }

  const f = fixture('Bw10,Bm1', 30)
  await f.step()
  assert.deepStrictEqual(f.events, ['read', '1-5', 'accept', 'apply', 'sortie'])
  f.services.sync = async () => ({ ok: true, action: 'active' })
  await f.step()
  assert.strictEqual(f.chain().attempts, 2)
  assert.strictEqual(f.chain().index, 0)
  assert.strictEqual(f.events.filter(e => e === '1-5').length, 1)
  f.services.sync = async () => ({ ok: true, action: 'claimed' })
  await f.step()
  assert.strictEqual(f.chain().order, 'Bm1')
  assert.strictEqual(f.chain().index, 0)
  assert.strictEqual(f.chain().attempts, 0)
  await f.step()
  assert(!f.chain().enabled)
  assert.strictEqual(f.chain().order, '')

  const mixed = fixture('bw10，#249 → Bm2', 70)
  const visited = []
  mixed.services.sync = async no => {
    visited.push(no)
    return { ok: true, action: no === 261 ? 'absent' : no === 249 ? 'manual' : 'claimed' }
  }
  await mixed.step()
  assert.strictEqual(mixed.chain().order, 'bw10，#249 → Bm2')
  await mixed.step()
  assert.strictEqual(mixed.chain().order, 'bw10, Bm2')
  assert.strictEqual(mixed.chain().index, 1)
  assert.match(mixed.chain().notices[1], /手动领取/)
  await mixed.step()
  assert.deepStrictEqual(visited, [261, 249, 256])
  assert.strictEqual(mixed.chain().order, 'bw10')
  assert.strictEqual(mixed.chain().index, 0)
  assert(!mixed.chain().enabled)

  const mismatch = fixture('Bm2', 70)
  mismatch.services.matches = () => false
  assert(!(await mismatch.step()).ok)
  assert.strictEqual(mismatch.chain().order, 'Bm2')
  assert(!mismatch.events.includes('sortie'))
  const stop = fixture('Bm1', 100)
  stop.services.optimize = async () => {
    stop.store.update(s => ({ ...s, master: false }))
    return { rate: 100 }
  }
  await stop.step()
  assert.deepStrictEqual(stop.events, ['read'])

  const generic = fixture('99999', 100)
  await generic.step()
  assert.deepStrictEqual(generic.events, ['read', 'accept'])
  if (catalog.load().quests.length) {
    const squad = catalog.parseOrder('A16')[0]
    const candidates = [78, 86, 79, 85].map(id => ({ api_id: id, api_ship_id: id, master: { api_stype: 8 } }))
    assert.deepStrictEqual(catalog.formation(squad, candidates).ships, [78, 86, 79, 85])
    assert.throws(() => catalog.formation(squad, candidates.slice(1)))
    const stages = catalog.stages(catalog.parseOrder('Bq5')[0])
    assert.deepStrictEqual(stages.map(q => q.map), ['3-1', '3-2', '3-3'])
    const multi = fixture('Bq5', 70)
    multi.services.sync = async () => ({ ok: true, action: 'active' })
    multi.services.sortie = async () => ({ ok: true, trail: [{ boss: true, rank: 'A' }] })
    await multi.step()
    await multi.step()
    assert.deepStrictEqual(multi.events, ['3-1', 'apply', '3-2'])
    assert(catalog.stages(catalog.parseOrder('Bm6')[0])[0].args.includes('CVL+CV+CVB>=2,DD>=2'))
  }
  console.log('quest chain tests passed')
}
main().catch(err => { console.error(err); process.exitCode = 1 })

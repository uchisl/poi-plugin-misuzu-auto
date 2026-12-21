'use strict'
const assert = require('node:assert/strict')
const data = require('../src/quest-data')
const poi = require('../src/poi')
const { createIdle, supplyPlan } = require('../src/idle-quest')
const routes = require('../src/quest-routes')
const { DEFAULTS } = require('../src/settings')
const { TASKS } = require('../src/tasks')
const { planKey } = require('../src/quest-plan-cache')

const cfg = JSON.parse(JSON.stringify(DEFAULTS))
Object.assign(cfg.quest, { enabled: true, idleSortie: true, skipQuests: 'Bd7' })
cfg.master = true
Object.assign(cfg.sortie, { world: 2, mapIndex: 1, enabled: false })
let activeQuests = {}
poi.getQuests = () => ({ activeQuests, activeCapacity: 6, activeNum: Object.keys(activeQuests).length })
poi.getBasic = () => ({ api_member_id: 1 })
const route = n => routes.routeFor(n, cfg)
const stage = n => routes.stage(route(n))
const presets = {
  sortiePresets: { '2-2补给': { fleet: 1, world: 2, mapIndex: 1, nodes: [{ night: false, formation: 1 }], useBucket: false } },
  fleetPresets: { '2-2补给': { fleetId: 1, ships: [1], equips: [[5, 5, 0, 0, 0, null, 131]] } },
}
const store = { get: () => cfg, readData: name => presets[name] }
function hold(...ids) {
  const rows = ids.map(no => ({ api_no: no, api_type: [211, 212].includes(no) ? 5 :
    route(no)?.code.startsWith('Bw') ? 2 : 1, api_category: 2, api_state: 2 }))
  activeQuests = Object.fromEntries(rows.map(detail => [detail.api_no, { detail }]))
  data.remember(rows)
}
async function run() {
  const calls = []
  const cache = new Map()
  let rate = 90, match = false, action = 'active'
  const services = {
    planCache: () => cache,
    sync: async (no, opts) => { assert.equal(opts.accept, false); calls.push(no); return { ok: true, action } },
    optimize: async q => { calls.push(q.map); return { rate } },
    validate: () => {}, matches: () => match,
    apply: async () => { match = true; return { ok: true } },
    sortie: async opts => {
      assert.ok((await opts.afterRepair()).ok)
      calls.push([opts.world, opts.mapIndex, opts.sortiePreset?.useBucket])
      return { ok: true, action: 'finished' }
    },
  }
  const idle = createIdle(store, poi, services)
  const scheduler = TASKS.find(t => t.id === 'idleQuest')
  const evaluate = () => scheduler.evaluate({ settings: cfg, questReady: true, sortieReady: true })
  hold(226, 303)
  assert.equal(idle.next(cfg), null)
  hold(214, 226)
  assert.equal(evaluate().flow.no, 214)
  for (const name of ['sortie', 'questChain', 'dailyCraft', 'farm', 'sparkle']) {
    cfg[name].enabled = true
    assert.equal(evaluate(), null)
    await idle.runStep(214)
    cfg[name].enabled = false
  }
  assert.deepEqual(calls, [])
  await idle.runStep(214)
  assert.deepEqual(calls.splice(0), [214, '7-2-1', [7, 1, undefined]])
  await idle.runStep(214)
  assert.deepEqual(calls.splice(0), [214, [7, 1, undefined]])
  assert.ok(data.acceptanceOptions(cfg).meets(261).ok)
  assert.equal(route(230).map, '1-5')
  assert.equal(route(228).map, '1-5')
  assert.equal(route(220).map, '1-4')
  assert.ok(stage(220).args.includes('SS/SSV=6'))
  assert.equal(stage(211).map, '1-4')
  assert.deepEqual(stage(211).args, ['--obj', 'kills', '--target-stype', 'CV', '--require-stype', 'SS/SSV=6'])
  const dailyKey = planKey(stage(211))
  const regularKey = planKey(stage(214))
  const weeklyKey = planKey(stage(220))
  cfg.quest.idleTrainees = [123]
  assert.deepEqual(stage(214).trainees, [123])
  assert.notEqual(planKey(stage(214)), regularKey)
  assert.notEqual(planKey(stage(214)), planKey({ ...stage(214), key: 'idle-v1/train/123' }))
  assert.deepEqual(stage(201).trainees, [123])
  assert.deepEqual(stage(218).trainees, [])
  assert.deepEqual(stage(211).trainees, [])
  assert.deepEqual(stage(220).trainees, [])
  assert.equal(planKey(stage(211)), dailyKey)
  assert.equal(planKey(stage(220)), weeklyKey)
  cfg.quest.idleTrainees = []
  cfg.quest.idleFleets.Bd4 = ''
  assert.notEqual(planKey(stage(211)), dailyKey)
  assert.ok(!stage(211).args.includes('--require-stype'))
  assert.ok(stage(220).args.includes('SS/SSV=6'))
  const key = planKey(stage(220))
  cfg.quest.idleFleets.Bw2 = 'CL=1,DD>=3'
  assert.notEqual(planKey(stage(220)), key)
  cfg.quest.idleMaps.Bw2 = '2-1'
  assert.equal(stage(220).map, '2-1')
  cfg.quest.idleMaps.Bw10 = '1-4'
  assert.equal(route(261), null)
  for (const id of [218, 212, 213, 221]) {
    hold(id)
    await idle.runStep(id)
    assert.deepEqual(calls.splice(0), [id, [2, 1, false]])
  }
  assert.equal(5 in supplyPlan(store, '2-2补给').plan.equips[0], false)
  assert.throws(() => supplyPlan(store, 'missing'))
  hold(211)
  rate = 29.9
  assert.equal((await idle.runStep(211)).action, 'skipped')
  assert.equal(idle.next(cfg), null)
  assert.deepEqual(calls.splice(0), [211, '1-4'])
  hold(228)
  action = 'claimed'
  await idle.runStep(228)
  assert.deepEqual(calls.splice(0), [228])
  action = 'active'
  services.optimize = async () => { cfg.sortie.enabled = true; return { rate: 90 } }
  assert.equal((await idle.runStep(228)).action, 'stopped')
  assert.deepEqual(calls, [228])
  console.log('idle quest tests passed')
}
run().catch(err => { console.error(err); process.exitCode = 1 })

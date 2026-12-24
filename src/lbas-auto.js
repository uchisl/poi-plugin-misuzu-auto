'use strict'

const chain = require('./quest-chain')
const { settings } = require('./settings')
const { log } = require('./log')
const poi = require('./poi')
const plan = require('./lbas-plan')

function request(map, pairs, info) {
  const args = ['--obj', 'bossS', '--healthy', '--lbas', 'auto', '--lbas-targets',
    pairs.map(pair => pair.join(',')).join(';')]
  if (info?.api_cleared === 1) args.push('--phase', 'post')
  else if (map === '6-5' && info?.api_defeat_count >= 0 && info.api_defeat_count < 6) {
    args.push('--gauge-left', String(6 - info.api_defeat_count))
  }
  return { map, code: '陆航 ' + map, key: 'lbas', rank: 'S', args }
}

function guard(map, config, options, store = settings) {
  const snapshot = JSON.stringify(config)
  return () => {
    const cfg = store.get()
    const s = options.sortiePreset || cfg.sortie
    return (!options.current || options.current()) && (options.manual || (cfg.master && s.enabled)) &&
      map === Number(s.world) + '-' + (Number(s.mapIndex) + 1) && Number(s.fleet || 1) === Number(options.fleetId || 1) &&
      JSON.stringify(s.lbas?.[map]) === snapshot
  }
}

async function run(map, config, options, sortie) {
  const stopped = { ok: true, action: 'stopped', nodes: 0 }
  const fail = reason => ({ ok: false, reason, nodes: 0 })
  const notify = msg => log.info('[陆航] ' + msg)
  if (Number(options.fleetId || 1) !== 1) return fail('BrainOff 配队请先选择第一舰队')
  const { current } = options
  try {
    if (!current()) return stopped
    const def = plan.spec(map)
    const pairs = plan.targets(map, config, def)
    const { active } = plan.actions(map, config, require('./lbas-flow').bases(def.area), def)
    const q = request(map, pairs, poi.getStore('info.maps')?.[map.replace('-', '')])
    const services = chain.liveServices({ manual: !!options.manual })
    services.sortie = sortie
    const validate = services.validate
    services.validate = (q, fleet, reused) => {
      validate(q, fleet, reused)
      plan.verifyGroups(fleet.air, pairs)
      require('./lbas-flow').checkStock(active, fleet.air)
      if (reused && fleet.ships.some(id => {
        const ship = poi.getShips()[id]
        return ship.api_nowhp <= ship.api_maxhp / 2
      })) throw new Error('缓存舰娘已中破或大破')
    }
    const result = await chain.resolvePlan(q, services, services.planCache(), current, notify)
    if (result.stopped) return stopped
    if (!result.plan) return fail(result.reason)
    const fleet = result.plan
    notify((result.cached ? '已复核缓存' : '方案已生成') + '，模拟 Boss S 胜率 ' + fleet.rate + '%')
    return await chain.sail(services, fleet, {
      ...options, nodes: [], policy: 'perNode', tactics: fleet.tactics,
      lbas: config, air: fleet.air, allowTaihaAdvance: false,
    }, current, (options.runsDone || 0) + 1, options.runsWanted || '∞', notify)
  } catch (err) {
    return fail(err.message)
  }
}

module.exports = { run, request, guard }

'use strict'

const data = require('./quest-data')
const routes = require('./quest-routes')
const { log } = require('./log')
const { settings } = require('./settings')
const poi = require('./poi')

function enabled(cfg) {
  return cfg.master && cfg.quest?.enabled && cfg.quest.idleSortie &&
    !cfg.sortie?.enabled && !cfg.questChain?.enabled && !cfg.dailyCraft?.enabled &&
    !cfg.farm?.enabled && !cfg.farmMaterials?.enabled && !cfg.sparkle?.enabled
}

function supplyPlan(store, name) {
  const preset = store.readData('sortiePresets', {})?.[name]
  const fleet = store.readData('fleetPresets', {})?.[name]
  if (Number(preset?.world) !== 2 || Number(preset?.mapIndex) !== 1 || Number(preset?.fleet) !== 1 ||
      !Array.isArray(preset.nodes) || !preset.nodes.length)
    throw new Error('缺少第一舰队 2-2 出击预设「' + name + '」')
  if (Number(fleet?.fleetId) !== 1 || !Array.isArray(fleet.ships) || !fleet.ships.length ||
      fleet.ships.length > 6 || !Array.isArray(fleet.equips) || fleet.equips.length !== fleet.ships.length ||
      !fleet.equips.every(Array.isArray)) throw new Error('缺少第一舰队编成和装备预设「' + name + '」')
  const ships = fleet.ships.map(Number)
  if (new Set(ships).size !== ships.length || ships.some(id => !Number.isInteger(id) || id <= 0))
    throw new Error('补给预设舰娘编号无效')
  const equips = fleet.equips.map(row => {
    const slots = []
    row.forEach((id, i) => {
      if (id == null) return
      if (!Number.isInteger(id) || id < 0) throw new Error('补给预设装备编号无效')
      slots[i] = id
    })
    return slots
  })
  return {
    plan: { ships, equips, source: name },
    options: {
      questChain: true, sortiePreset: preset, world: 2, mapIndex: 1, fleetId: 1,
      formation: preset.formation, nodes: preset.nodes, branch: preset.branch || {}, policy: 'perNode',
      dropTargets: '', bossStop: { rank: 'off' },
    },
  }
}

function createIdle(store, client, services) {
  const chain = require('./quest-chain')
  let session = ''
  const runs = new Map()
  const skipped = new Set()
  const owner = () => String(client.getBasic()?.api_member_id || '') + '/' + data.questDay()
  const key = route => [route.no, route.map, route.fleet, route.trainees.join(',')].join('/')
  function next(cfg) {
    if (!enabled(cfg) || !Number.isFinite(data.ageMs())) return null
    const id = owner()
    if (session !== id) {
      runs.clear()
      skipped.clear()
      session = id
    }
    const active = client.getQuests()?.activeQuests || {}
    const opts = data.acceptanceOptions(cfg)
    const held = data.known().filter(q => active[q.no] && [2, 8, 9, 10].includes(q.category) &&
      [data.STATE.IN_PROGRESS, data.STATE.COMPLETED].includes(q.state) &&
      [1, 2].includes(data.periodType(q)) && !opts.skip.includes(q.no) && !data.readyToCollect(q.no))
    // Prefer specific targets. A transport hunt can also progress general battle counts.
    const choices = held.map(q => routes.routeFor(q.no, cfg)).filter(r => r && opts.meets(r.no).ok &&
      !skipped.has(key(r)))
    const priority = r => (r.code.startsWith('Bd') ? 0 : 2) + (r.hunt || r.restricted ? 0 : 1)
    return choices.sort((a, b) => priority(a) - priority(b))[0] || null
  }

  async function runStep(no) {
    const cfg = store.get()
    const route = next(cfg)
    const stopped = { ok: true, action: 'stopped' }
    if (!route || route.no !== no) return stopped
    const id = owner()
    const k = key(route)
    const current = () => {
      const live = store.get()
      const updated = routes.routeFor(no, live)
      return enabled(live) && owner() === id && updated && key(updated) === k &&
        !data.parseQuestNumbers(live.quest.skipQuests).includes(no) &&
        data.acceptanceOptions(live).meets(no).ok
    }
    const limit = Math.min(200, Math.max(1, Number(cfg.quest.idleLimit) || 60))
    const label = '[空闲出击] ' + route.code + ' ' + route.map
    const info = text => log.info(label + ' · ' + text)
    const skip = reason => {
      skipped.add(k)
      log.warn(label + ' · 本日跳过 · ' + reason.replace(/，跳过$/, ''))
      return { ok: true, action: 'skipped', reason }
    }
    const api = services || chain.liveServices()
    const state = await api.sync(no, { accept: false, current, choice: false })
    if (!state.ok) return state
    if (!current()) return stopped
    if (state.action !== 'active') {
      if (state.action === 'claimed') info('已领奖')
      return { ok: true, action: state.action }
    }
    const count = runs.get(no) || 0
    if (count >= limit) return skip('达到出击上限，任务栏未确认完成')
    const q = routes.stage(route)
    let plan, options
    if (route.preset) {
      try {
        const saved = supplyPlan(store, route.preset)
        plan = saved.plan
        options = saved.options
        api.validate(q, plan)
        info('使用出击和编成预设「' + route.preset + '」')
      } catch (err) { return skip(err.message) }
    } else {
      const result = await chain.resolvePlan(q, api, api.planCache(), current, info)
      if (result.stopped || !current()) return stopped
      if (result.reason) return skip(result.reason)
      plan = result.plan
      options = { ...chain.sortieOptions(q, plan), branch: {} }
      info((result.cached ? '已复核缓存' : '已生成方案') + ' · Boss ' + q.rank + ' ' + plan.rate + '%')
    }
    const canSail = () => current() && Boolean(client.getQuests()?.activeQuests?.[no]) && !data.readyToCollect(no)
    const result = await chain.sail(api, plan, options, canSail, count + 1, limit, info)
    if (result.action === 'repair-pending' || (result.action === 'skip' && /士气不足/.test(result.reason)))
      return { ok: true, waiting: true }
    if (result.ok && !['skip', 'stopped'].includes(result.action)) runs.set(no, count + 1)
    return result
  }
  return { next, runStep }
}

let idle
function instance() {
  if (!idle) idle = createIdle(settings, poi)
  return idle
}
module.exports = { createIdle, supplyPlan, next: cfg => instance().next(cfg), runStep: no => instance().runStep(no) }

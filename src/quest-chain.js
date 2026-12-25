'use strict'

const catalog = require('./quest-catalog')
const brainoff = require('./quest-brainoff')
const { settings } = require('./settings')
const { log } = require('./log')
const questData = require('./quest-data')
const { accountCache, planKey } = require('./quest-plan-cache')

function lbasFor(q, store = settings) {
  const config = store.get().sortie?.lbas?.[q.map]
  return config?.enabled ? config : null
}

// Continuous quests run the same 6-4 / 6-5 / 7-4 LBAS simulation as regular auto sorties:
// append the BrainOff LBAS flags to the quest's own args so the plan carries `air` and the
// cache key changes with the map gauge / targets.  `lbas-auto`'s own requests already carry
// the flags and must not add them twice.
function withLbasArgs(q, store = settings) {
  const config = lbasFor(q, store)
  if (!config?.auto || (q.args || []).includes('--lbas')) return q
  const lbasPlan = require('./lbas-plan')
  const def = lbasPlan.spec(q.map)
  const pairs = lbasPlan.targets(q.map, config, def)
  const info = require('./poi').getStore('info.maps')?.[q.map.replace('-', '')]
  return { ...q, args: [...(q.args || []), ...require('./lbas-auto').lbasArgs(q.map, pairs, info)] }
}

function sortieOptions(q, plan = {}) {
  const [world, map] = q.map.split('-').map(Number)
  const lbas = lbasFor(q)
  return {
    questChain: true, fleetId: 1, world, mapIndex: map - 1,
    nodes: [], policy: 'perNode',
    tactics: plan.tactics || require('./quest-tactics').fromPlan(q),
    bossStop: { rank: 'off' }, dropTargets: '', repairPerShip: {},
    ...(lbas ? { lbas, ...(plan.air ? { air: plan.air } : {}) } : {}),
  }
}

function liveServices({ manual = false } = {}) {
  const domain = require('./domain')
  const poi = require('./poi')
  return {
    formation(q) {
      const unavailable = require('./formation-flow').sailingShipIds()
      for (const dock of poi.getDockStatus() || []) unavailable.add(Number(dock.shipId))
      const roster = Object.values(poi.getShips()).filter(s => !unavailable.has(Number(s.api_id)))
        .map(s => ({ ...s, master: domain.shipMaster(s.api_ship_id) }))
        .sort((a, b) => b.api_lv - a.api_lv)
      return catalog.formation(q, roster)
    },
    records: no => (poi.getQuests().records || {})[no] || {},
    sync: require('./quest-flow').syncTarget,
    planCache: accountCache,
    optimize: brainoff.optimize,
    matches: plan => brainoff.matches(plan, domain.getDeckShips(1), poi.getStore('info.equips') || {}),
    apply: (plan, current) => require('./apply-fleet').applyComposition(1, plan, { manual, clearFirst: true, repairUniqueHolders: true, current }),
    equip(plan, current) {
      const ships = domain.getDeckShips(1)
      if (ships.length !== plan.ships.length || ships.some((s, i) => Number(s.api_id) !== plan.ships[i])) {
        return { ok: false, reason: '修理后舰队已变化，已阻止出击' }
      }
      return require('./remodel-flow').applyDeckEquipment(1, plan.equips, { manual, repairUniqueHolders: true, current })
    },
    sortie: options => require('./sortie-flow').runSortie(options),
    validate(q, plan, reused = false) {
      const ships = poi.getShips()
      if (q.trainees?.some(id => !plan.ships.includes(id))) throw new Error('方案缺少指定练级舰娘')
      if (q.trainees?.length && plan.ships[0] !== q.trainees[0]) throw new Error('练级名单首舰未担任旗舰')
      if (plan.ships.some(id => !ships[id])) throw new Error('港区快照与当前舰娘列表不符')
      if (plan.ships.some((id, i) => plan.equips[i][6] && !require('./equipment').expansionOpen(ships[id])))
        throw new Error('增设状态与港区快照不符，未确认已开孔')
      if (q.predicates && !catalog.validFleet(q.predicates, plan.ships.map(id => ({
        ...ships[id], master: domain.shipMaster(ships[id].api_ship_id),
      })))) throw new Error('brainoff 方案未满足任务编成')
      if (q.no === 256 && plan.ships.filter(id => {
        const master = domain.shipMaster(ships[id].api_ship_id)
        return master && [13, 14].includes(Number(master.api_stype))
      }).length < 3) throw new Error('6-1 方案缺少潜水舰')
      const lbas = lbasFor(q)
      if (lbas?.auto) {
        const lbasPlan = require('./lbas-plan')
        const pairs = lbasPlan.targets(q.map, lbas, lbasPlan.spec(q.map))
        if (!Array.isArray(plan.air) || !plan.air.length) throw new Error('方案缺少陆航出击编成')
        lbasPlan.verifyGroups(plan.air, pairs)
      }
      if (reused) {
        if (!plan.carrierVersion && plan.ships.some(id =>
          [7, 11, 18].includes(Number(domain.shipMaster(ships[id].api_ship_id)?.api_stype)))) {
          throw new Error('旧版空母配装需重新复验')
        }
        if (plan.tactics?.map !== q.map) throw new Error('海域与缓存战术不符')
        // A cache written before branch routes were carried in tactics cannot steer the planned
        // 能動分岐; recompute once so the continuous quest follows the simulated route.
        if (require('./branch-coords').hasBranches(q.map) && !plan.tactics.routeChoices) {
          throw new Error('旧版方案缺少分歧路线，重新计算')
        }
      }
      // The port may have changed during optimization. Check before caching or rebuilding the fleet.
      const sailing = require('./formation-flow').sailingShipIds()
      const docked = domain.dockedShipIds()
      for (const id of plan.ships) {
        if (sailing.has(id)) throw new Error('舰娘正在远征')
        if (docked.has(id)) throw new Error('舰娘正在入渠')
        if (!(ships[id].api_nowhp > 0)) throw new Error('舰娘耐久异常')
      }
      const preview = require('./remodel-flow').previewLoadout(1, plan.ships, plan.equips, { repairUniqueHolders: true })
      if (preview.plan.missingCount) throw new Error(preview.plan.warnings.join('；'))
      if (preview.donors.size && preview.donors.size > (Number(poi.getResourceMap()['桶']) || 0)) {
        throw new Error('取用唯一装备所需的高速修复桶不足')
      }
    },
  }
}

async function resolvePlan(q, services, cache, current, notify) {
  const fail = reason => ({ reason })
  try {
    q = withLbasArgs(q)
  } catch (err) {
    return fail('陆航配置不可用，跳过 · ' + err.message)
  }
  const key = planKey(q)
  let plan
  try {
    const saved = cache?.get(key)
    if (saved) {
      services.validate(q, saved, true)
      return { plan: saved, cached: true }
    }
  } catch (err) {
    notify('缓存未通过复核，重新计算：' + err.message)
  }
  notify('BrainOff 配队配装中')
  try {
    plan = await services.optimize(q)
    if (!current()) return { stopped: true }
    if (!Number.isFinite(plan.rate) || plan.rate < 0 || plan.rate > 100) return fail('胜率未知，跳过')
    if (plan.rate < 30) {
      if (q.no) questData.deferAcceptance(q.no)
      return fail('Boss ' + q.rank + ' 胜率 ' + plan.rate + '% 低于 30%，跳过')
    }
    services.validate(q, plan)
  } catch (err) {
    if (!current()) return { stopped: true }
    return fail('无法生成可用方案，跳过 · ' + err.message.slice(0, 240))
  }
  try { cache?.set(key, plan) }
  catch (err) { log.warn('[连续任务] 缓存写入失败：' + err.message) }
  return { plan }
}

async function sail(services, plan, options, current, attempt, limit, notify) {
  const stopped = { ok: true, action: 'stopped' }
  if (!current()) return stopped
  if (!services.matches(plan)) {
    notify('应用第一舰队编成与装备')
    const result = await services.apply(plan, current)
    if (!current()) return stopped
    if (!result.ok) throw new Error(result.reason)
    if (!services.matches(plan)) throw new Error('编成或装备与方案不一致，已阻止出击')
  }
  notify('第 ' + attempt + '/' + limit + ' 次出击')
  return services.sortie({
    ...options,
    current,
    afterRepair: async () => {
      if (!current()) return { ok: false, reason: '连续任务已停止' }
      if (services.matches(plan)) return { ok: true }
      const equipped = await services.equip(plan, current)
      if (!equipped.ok) return equipped
      if (!current() || !services.matches(plan)) return { ok: false, reason: '修理后编成或装备不符，已阻止出击' }
      return { ok: true }
    },
  })
}

// One scheduler turn handles at most one sortie. Only the quest board advances the cursor.
function createRunner(store, services) {
  const memory = new Map()
  return async function runStep() {
    const cfg = store.get()
    const chain = cfg.questChain
    const current = () => {
      const live = store.get()
      return live.master && live.questChain.enabled && live.questChain.order === chain.order &&
        live.questChain.index === chain.index && live.questChain.session === chain.session
    }
    const save = (status, patch = {}) => {
      log.info('[连续任务] ' + status)
      store.update(s => ({ ...s, questChain: { ...s.questChain, status, ...patch } }))
    }
    const stopped = { ok: true, action: 'stopped' }
    if (!current()) return stopped
    try {
      const order = catalog.parseOrder(chain.order)
      const task = order[chain.index]
      if (!task) throw new Error('任务顺序已变更，请重新启动')
      let label = task.code + ' ' + task.title
      const limit = Math.max(1, Math.min(99, Number(chain.limit) || 12))
      const skip = questData.parseQuestNumbers(cfg.quest.skipQuests).includes(task.no)
      const advance = (reason, action = 'skipped') => {
        const warning = action !== 'claimed'
        const completed = action === 'claimed' || action === 'manual'
        const next = chain.index + 1
        const done = next === order.length
        const message = label + ' · ' + reason
        if (warning) log.warn('[连续任务] ' + message)
        // A completed row disappears, so its successor takes the same index.
        // Skipped rows stay in the saved list for the next run.
        save(message + (done ? '，队列结束' : '，下一项 ' + order[next].code), {
          order: completed ? catalog.orderTokens(chain.order).filter((_, i) => i !== chain.index).join(', ') : chain.order,
          enabled: !done, index: done ? 0 : completed ? chain.index : next, attempts: 0, progress: {},
          notices: warning ? [...chain.notices, message] : chain.notices,
        })
        return { ok: true, action }
      }
      const sync = accept => services.sync(task.no, { accept, skip, choice: task.choice, current })
      const handle = state => {
        if (!state.ok) throw new Error(state.reason)
        if (state.action === 'claimed') return advance('已领奖', 'claimed')
        if (state.action === 'absent') return advance('任务栏未列出，跳过')
        if (state.action === 'manual') return advance('已达成，请手动领取自选或未确认奖励', 'manual')
        if (state.action === 'excluded') return advance('已设为跳过')
        if (!['active', 'available'].includes(state.action)) throw new Error('未确认任务状态')
        return null
      }
      save(label + ' · 检查任务栏')
      const state = await sync(false)
      if (!current()) return stopped
      const finished = handle(state)
      if (finished) return finished
      let stages
      try {
        stages = catalog.stages(task)
      } catch (err) {
        return advance(err.message + '，跳过')
      }
      if (!stages.length) {
        let formation
        if (task.raw?.category === 'composition') {
          if (chain.attempts) return advance('编成后未确认达成，请核对任务条件')
          try { formation = services.formation(task) }
          catch (err) { return advance(err.message + '，跳过') }
        }
        if (state.action === 'available') {
          const accepted = await sync(true)
          if (!current()) return stopped
          const ended = handle(accepted)
          if (ended) return ended
        }
        if (formation) {
          const result = await services.apply(formation)
          if (!current()) return stopped
          if (!result.ok) throw new Error(result.reason)
          save(label + ' · 已编成，等待核对任务栏', { attempts: 1 })
          return { ok: true, action: 'formed' }
        }
        return advance('已接取，无自动出击目标，请由对应模块或手动完成')
      }
      const records = services.records(task.no) || {}
      const progress = state.action === 'available' ? {} : { ...chain.progress }
      const count = stage => Math.max(Number(progress[stage.key]) || 0,
        state.action === 'active' && stage.recordKey ? Number(records[stage.recordKey]?.count) || 0 : 0)
      const q = stages.length === 1 ? stages[0] : stages.find(stage => count(stage) < stage.count)
      if (!q) return advance('本地计数已满，任务栏未确认达成，请核对')
      label += ' ' + q.map
      if (chain.attempts >= limit) return advance('达到出击上限，任务仍未完成')
      const cache = services.planCache ? services.planCache() : memory
      const resolved = await resolvePlan(q, services, cache, current, text => save(label + ' · ' + text))
      if (resolved.stopped) return stopped
      if (resolved.reason) return advance(resolved.reason)
      const { plan } = resolved
      if (resolved.cached) label += ' · 复用缓存（上次模拟）'
      label += ' · Boss ' + q.rank + ' ' + plan.rate + '%'
      if (state.action === 'available') {
        const accepted = await sync(true)
        if (!current()) return stopped
        const ended = handle(accepted)
        if (ended) return ended
        if (accepted.action !== 'active') throw new Error('接取未确认')
      }
      if (!current()) return stopped
      const previous = count(q)
      const result = await sail(services, plan, sortieOptions(q, plan), current, chain.attempts + 1, limit,
        message => save(label + ' · ' + message))
      if (!current()) return result
      if (result.action === 'repair-pending' || (result.action === 'skip' && /士气不足/.test(result.reason))) {
        save(label + ' · ' + result.reason)
        return { ok: true, waiting: true }
      }
      if (!result.ok || result.action === 'skip') throw new Error(result.reason || '出击失败')
      // POI may only persist some objective counters. The board still decides completion.
      if (stages.length > 1 && result.trail?.some(battle =>
        battle.boss && (['SS', 'S', 'A', 'B'].slice(0, { S: 2, A: 3, B: 4 }[q.rank])).includes(battle.rank)
      )) progress[q.key] = previous + 1
      save(label + ' · 等待核对任务进度', { attempts: chain.attempts + 1, progress })
      return result
    } catch (err) {
      if (current()) save('已停止 · ' + err.message, { enabled: false })
      return { ok: false, reason: err.message }
    }
  }
}

let runner
function runStep() {
  if (!runner) runner = createRunner(settings, liveServices())
  return runner()
}

module.exports = { runStep, createRunner, sortieOptions, liveServices, resolvePlan, sail }

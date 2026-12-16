'use strict'

const catalog = require('./quest-catalog')
const brainoff = require('./quest-brainoff')
const { settings } = require('./settings')
const { log } = require('./log')
const questData = require('./quest-data')

function sortieOptions(q, plan = {}) {
  const [world, map] = q.map.split('-').map(Number)
  return {
    questChain: true, fleetId: 1, world, mapIndex: map - 1,
    nodes: [], policy: 'perNode',
    tactics: plan.tactics || require('./quest-tactics').fromPlan(q),
    bossStop: { rank: 'off' }, dropTargets: '', repairPerShip: {},
  }
}

function liveServices() {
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
    optimize: brainoff.optimize,
    matches: plan => brainoff.matches(plan, domain.getDeckShips(1), poi.getStore('info.equips') || {}),
    apply: plan => require('./apply-fleet').applyComposition(1, plan, { clearFirst: true, repairUniqueHolders: true }),
    equip(plan) {
      const ships = domain.getDeckShips(1)
      if (ships.length !== plan.ships.length || ships.some((s, i) => Number(s.api_id) !== plan.ships[i])) {
        return { ok: false, reason: '修理后舰队已变化，已阻止出击' }
      }
      return require('./remodel-flow').applyDeckEquipment(1, plan.equips, { repairUniqueHolders: true })
    },
    sortie: options => require('./sortie-flow').runSortie(options),
    validate(q, plan) {
      const ships = poi.getShips()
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
    },
  }
}

// One scheduler turn handles at most one sortie. Only the quest board advances the cursor.
function createRunner(store, services) {
  let cached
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
        cached = null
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
      const key = [task.no, q.key, q.map, chain.session].join('/')
      if (cached?.key !== key) {
        save(label + ' · brainoff 配队配装中')
        try {
          const plan = await services.optimize(q)
          if (!current()) return stopped
          if (!Number.isFinite(plan.rate) || plan.rate < 0 || plan.rate > 100) return advance('胜率未知，跳过')
          if (plan.rate < 30) {
            questData.deferAcceptance(q.no)
            return advance('Boss ' + q.rank + ' 胜率 ' + plan.rate + '% 低于 30%，跳过')
          }
          services.validate(q, plan)
          cached = { key, plan }
        } catch (err) {
          if (!current()) return stopped
          return advance('无法生成可用方案，跳过 · ' + err.message.slice(0, 240))
        }
      }
      const plan = cached.plan
      label += ' · Boss ' + q.rank + ' ' + plan.rate + '%'
      if (state.action === 'available') {
        const accepted = await sync(true)
        if (!current()) return stopped
        const ended = handle(accepted)
        if (ended) return ended
        if (accepted.action !== 'active') throw new Error('接取未确认')
      }
      if (!current()) return stopped
      if (!services.matches(plan)) {
        save(label + ' · 应用第一舰队编成与装备')
        const result = await services.apply(plan)
        if (!current()) return stopped
        if (!result.ok) throw new Error(result.reason)
        if (!services.matches(plan)) throw new Error('编成或装备与方案不一致，已阻止出击')
      }
      save(label + ' · 第 ' + (chain.attempts + 1) + '/' + limit + ' 次出击')
      const previous = count(q)
      const result = await services.sortie({
        ...sortieOptions(q, plan),
        afterRepair: async () => {
          if (!current()) return { ok: false, reason: '连续任务已停止' }
          if (services.matches(plan)) return { ok: true }
          const equipped = await services.equip(plan)
          if (!equipped.ok) return equipped
          if (!current() || !services.matches(plan)) return { ok: false, reason: '修理后编成或装备不符，已阻止出击' }
          return { ok: true }
        },
      })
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
      cached = null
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

module.exports = { runStep, createRunner, sortieOptions }

'use strict'

const HALF_DAY = 12 * 60 * 60 * 1000
const OFFSET = 6 * 60 * 60 * 1000
const MAX_FLEET_SIZE = 6

// The refreshes at 02:00 and 14:00 in UTC+8 correspond to 18:00 and 06:00 UTC.
function windowAt(now = Date.now()) {
  const key = Math.floor((now - OFFSET) / HALF_DAY)
  return { key, next: OFFSET + (key + 1) * HALF_DAY }
}

function progressAt(value, key) {
  return value?.key === key ? value : { key, completed: false, opponents: [], settledQuest: 0 }
}

function planDue(config, progress, now) {
  if (!config?.enabled) return false
  const state = progressAt(progress, windowAt(now).key)
  if (state.completed) return false
  return config.mode === 'quest' ? Boolean(Number(config.questNo) && Number(config.questNo) !== state.settledQuest)
    : Array.isArray(config.fixedShips) && config.fixedShips.length > 0
}

/** Accept only a complete, recognized opponent list before declaring the window finished. */
function opponents(body) {
  const list = body?.api_list
  if (!Array.isArray(list) || list.length !== 5) return null
  const rows = list.map((item, index) => ({ id: Number(item?.api_enemy_id), state: Number(item?.api_state ?? NaN), index }))
  if (rows.some(row => !Number.isSafeInteger(row.id) || row.id <= 0 ||
      itemStateInvalid(row.state)) || new Set(rows.map(row => row.id)).size !== rows.length) return null
  return rows
}

function itemStateInvalid(state) {
  return !Number.isInteger(state) || state < 0 || state > 7
}

function fixedFleet(ids, roster) {
  const usable = new Map(roster.map(ship => [ship.api_id, ship]))
  if (!Array.isArray(ids) || !ids.length || ids.length > MAX_FLEET_SIZE || new Set(ids.map(Number)).size !== ids.length) {
    throw new Error('请保存 1～6 艘不同的舰娘作为固定演习阵容')
  }
  return ids.map(id => {
    const ship = usable.get(Number(id))
    if (!ship) throw new Error(`固定阵容的舰娘 #${id} 当前不可用`)
    return ship
  })
}

/**
 * Search by descending training count. For interchangeable ships retain at most
 * six different families, since the fleet never has more than six positions.
 */
function trainingFleet(roster, preferredIds, rules, catalog) {
  const preferred = new Set(preferredIds.map(Number))
  const isTrainee = ship => preferred.has(ship.api_id)
  const family = ship => catalog.familyOf(ship) || ship.api_ship_id
  const selectors = rules.flatMap(rule => [...rule.positions, ...rule.groups].map(item => item.selector))
  const positions = rules.flatMap(rule => rule.positions)
  const min = Math.max(1, ...rules.map(rule => rule.size?.min || 1))
  const max = Math.min(MAX_FLEET_SIZE, ...rules.map(rule => rule.size?.max ?? MAX_FLEET_SIZE))
  const signatures = new Map()
  const pool = roster.filter(ship => rules.every(rule =>
    !rule.forbidden.some(selector => catalog.testSelector(selector, ship)) &&
    (!rule.allowOnlyListed || [...rule.positions, ...rule.groups].some(item => catalog.testSelector(item.selector, ship)))))
    .sort((a, b) => Number(isTrainee(b)) - Number(isTrainee(a)) ||
      Number(b.current) - Number(a.current) || b.api_lv - a.api_lv)
    .filter(ship => {
      const signature = [isTrainee(ship), ...selectors.map(selector => catalog.testSelector(selector, ship))].join(',')
      if (!signatures.has(signature)) signatures.set(signature, new Set())
      const seen = signatures.get(signature)
      if (seen.has(family(ship)) || seen.size >= MAX_FLEET_SIZE) return false
      seen.add(family(ship))
      return true
    })
  const chosen = []
  const used = new Set()
  let budget = 250000
  function visit(size, trainees, start) {
    if (--budget < 0) throw new Error('演习编成搜索超出范围，请缩小练级名单或使用固定阵容')
    if (trainees < 0 || trainees > size - chosen.length) return false
    if (chosen.length === size) return trainees === 0 && catalog.validFleet(rules, chosen)
    for (let i = start; i < pool.length; i++) {
      const ship = pool[i]
      const id = family(ship)
      if (used.has(id)) continue
      if (!chosen.length && !positions.every(pos => catalog.testSelector(pos.selector, ship))) continue
      used.add(id)
      chosen.push(ship)
      const next = chosen.length === 1 ? 0 : i + 1
      if (visit(size, trainees - Number(isTrainee(ship)), next)) return true
      chosen.pop()
      used.delete(id)
    }
    return false
  }
  for (let trainees = Math.min(max, pool.filter(isTrainee).length); trainees >= 0; trainees--) {
    for (let size = Math.min(max, pool.length); size >= min; size--) {
      if (visit(size, trainees, 0)) return chosen
    }
  }
  throw new Error('没有找到符合演习任务条件的可用舰队')
}

module.exports = { windowAt, progressAt, planDue, opponents, fixedFleet, trainingFleet }

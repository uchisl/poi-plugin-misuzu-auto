'use strict'

const { createHash } = require('crypto')
const { settings } = require('./settings')
const poi = require('./poi')

// The board still owns completion and progress. Only the reusable loadout and
// tactics survive a quest reset, and each objective has its own entry.
function planKey(q) {
  return createHash('sha256').update(JSON.stringify([
    1, q.no, q.key, q.map, q.rank, q.args, q.predicates,
  ])).digest('hex')
}

function accountCache(store = settings, client = poi) {
  const owner = String(client.getBasic()?.api_member_id || '')
  if (!owner || owner === '0') return null
  const name = 'questPlans_' + createHash('sha256').update(owner).digest('hex')
  const read = () => store.readData(name, {}) || {}
  return {
    count: () => Object.keys(read()).length,
    clear: () => store.writeData(name, {}),
    get(key) {
      const entry = read()[key]
      if (!entry) return null
      const plan = JSON.parse(entry)
      const ships = client.getShips()
      if (!Array.isArray(plan.ships) || !plan.ships.length || plan.ships.length > 6 ||
          new Set(plan.ships).size !== plan.ships.length || plan.equips.length !== plan.ships.length ||
          !Number.isFinite(plan.rate) || plan.rate < 30 || plan.rate > 100) throw new Error('缓存方案无效')
      plan.ships.forEach((id, i) => {
        const ship = ships[id]
        if (!ship || !ship.api_ship_id || ship.api_ship_id !== plan.masters[i]) throw new Error('舰娘已改造或不在港区')
        const row = plan.equips[i]
        if (!Array.isArray(row) || !row.length || row.length > 7) throw new Error('装备栏数据异常')
        // JSON represents the unused positions before expansion slot 6 as
        // null. Keep them unmanaged; 0 still explicitly requests an empty slot.
        row.forEach((item, j) => {
          if (item === null && j < 6 && row[6]) delete row[j]
          else if (!Number.isInteger(item) || item < 0) throw new Error('装备编号异常')
        })
      })
      return plan
    },
    set(key, plan) {
      if (String(client.getBasic()?.api_member_id) !== owner) return
      const ships = client.getShips()
      const masters = plan.ships.map(id => ships[id].api_ship_id)
      const { equips, tactics, rate, source, air } = plan
      store.writeData(name, { ...read(), [key]: JSON.stringify({ ships: plan.ships, masters, equips, tactics, rate, source, air, carrierVersion: 1 }) })
    },
  }
}

module.exports = { planKey, accountCache }

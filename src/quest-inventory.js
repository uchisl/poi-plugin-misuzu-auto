'use strict'

// BrainOff removes expedition gear but includes docked ships' copies.
// Only a unique item can trigger a bucket in remodel-flow.
function forQuest(port) {
  const totals = new Map()
  for (const item of port.allWarehouse || port.warehouse) {
    totals.set(item.id, (totals.get(item.id) || 0) + 1)
  }
  const warehouse = port.warehouse.slice()
  for (const ship of port.ships) {
    if (!ship.inDock || ship.inExpedition) continue
    for (const item of [...ship.equips, ship.exEquip]) {
      if (!item || !(totals.get(item.id) > 1)) continue
      const index = warehouse.findIndex(copy => copy.id === item.id &&
        (copy.lv || 0) === (item.lv || 0) && (copy.alv || 0) === (item.alv || 0))
      if (index >= 0) warehouse.splice(index, 1)
    }
  }
  return { ...port, warehouse }
}

// --include matches the whole remodel family. Keep only the selected copy of each family.
function withTrainees(port, ids, constraints) {
  const selected = ids.map(id => port.shipByRosterId.get(id))
  if (selected.some(s => !s)) throw new Error('练级舰娘不在港区快照中')
  const unavailable = selected.find(s => s.inDock || s.inExpedition)
  if (unavailable) throw new Error(unavailable.name + ' 正在入渠或远征')
  const names = selected.map(s => s.name)
  const required = constraints.mustIncludeResolver(port, names)
  if (new Set(required.keyOf.values()).size !== ids.length || required.missing.length) {
    throw new Error('练级名单包含同一舰娘的多个版本或无法识别的舰名')
  }
  const ships = port.ships.filter(s => ids.includes(s.rosterId) || !required.isMust(s))
  return { ...port, ships, shipByRosterId: new Map(ships.map(s => [s.rosterId, s])) }
}

module.exports = { forQuest, withTrainees }

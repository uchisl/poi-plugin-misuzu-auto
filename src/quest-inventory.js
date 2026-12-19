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

module.exports = { forQuest }

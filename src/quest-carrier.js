'use strict'

// Runs only in the isolated BrainOff CLI process. Keep the optimizer's fleet,
// formation and route constant while testing alternative aircraft assignments.
const same = (a, b) => a.id === b.id && (a.lv || 0) === (b.lv || 0) && (a.alv || 0) === (b.alv || 0)

function materialize(port, item) {
  const pool = port.warehouse.slice()
  function take(spec) {
    if (!spec) return null
    const i = pool.findIndex(e => same(e, spec))
    if (i < 0) throw new Error('快照缺少方案装备 #' + spec.id)
    return pool.splice(i, 1)[0]
  }
  const ships = item.ships.map(row => {
    const ship = port.shipByRosterId.get(row.rosterId)
    if (!ship || row.equipItems.length !== ship.slotPlanes.length) throw new Error('舰娘格数与快照不一致')
    return { ...ship, equips: row.equipItems.map(take), exEquip: take(row.exEquipItem) }
  })
  // Extra aircraft must be transferable. Do not borrow from other fleets or docks.
  const occupied = new Set(port.fleets.filter(f => f.id !== 1).flatMap(f => f.shipRosterIds))
  for (const ship of port.ships) {
    if (ship.inExpedition || (!ship.inDock && !occupied.has(ship.rosterId))) continue
    for (const eq of [...ship.equips, ship.exEquip]) {
      if (!eq) continue
      const index = pool.findIndex(e => same(e, eq))
      if (index >= 0) pool.splice(index, 1)
    }
  }
  return { ships, pool }
}

function candidate(base, combat, fits, fba, night) {
  const ships = base.ships.map(s => ({ ...s, equips: s.equips.slice() }))
  const pool = base.pool.slice()
  const carriers = ships.filter(combat.isCarrier)
  const kind = combat.nightPlaneKind
  const canNight = (s, equips) => combat.canCarrierNightAirAttack({
    ...s, hp: s.maxHp, planes: s.slotPlanes, equips,
  })
  const slots = s => s.equips.map((_, i) => i).filter(i => s.slotPlanes[i] > 0)
    .sort((i, j) => s.slotPlanes[j] - s.slotPlanes[i])
  const attack = e => e?.type2 === 7 || e?.type2 === 8
  let changed = false
  if (night) {
    for (const ship of carriers) {
      const own = ship.equips.findIndex(e => kind(e) === 'NTB')
      const source = own >= 0 ? ship : carriers.find(s => s.equips.some(e => kind(e) === 'NTB') && !canNight(s, s.equips))
      const pos = source ? source.equips.findIndex(e => kind(e) === 'NTB') : pool.findIndex(e => kind(e) === 'NTB')
      if (pos < 0) continue
      const from = source ? source.equips : pool
      const plane = from[pos]
      const target = slots(ship).find(i => attack(ship.equips[i]) && fits(ship, plane, i) &&
        (!source || fits(source, ship.equips[i], pos)))
      if (target == null || (own >= 0 && ship.slotPlanes[own] >= ship.slotPlanes[target])) continue
      const proposed = ship.equips.slice()
      proposed[target] = plane
      if (!canNight(ship, proposed)) continue
      from[pos] = ship.equips[target]
      ship.equips[target] = plane
      changed = true
      // Pair the night attacker with a night fighter if a spare is available.
      if (!ship.equips.some(e => kind(e) === 'NF')) {
        const small = slots(ship).reverse().find(i => i !== target && attack(ship.equips[i]) && !kind(ship.equips[i]))
        const nf = small == null ? -1 : pool.findIndex(e => kind(e) === 'NF' && fits(ship, e, small))
        if (nf >= 0 && ship.slotPlanes[small] < ship.slotPlanes[target]) ship.equips[small] = pool.splice(nf, 1)[0]
      }
    }
  }
  if (fba) {
    for (const ship of carriers) {
      if (!ship.equips.every(e => e?.type2 === 8)) continue
      const order = slots(ship)
      if (order.length < 3) continue
      const spare = order.slice(1).reverse().filter(i => !kind(ship.equips[i]))
      const fighter = spare.find(i => pool.some(e => e.type2 === 6 && fits(ship, e, i)))
      const bomb = spare.find(i => i !== fighter && ship.slotPlanes[i] >= 8 &&
        pool.some(e => e.type2 === 7 && fits(ship, e, i)))
      if (fighter == null || bomb == null) continue
      for (const [slot, type, stat] of [[fighter, 6, 'aa'], [bomb, 7, 'bomb']]) {
        const best = pool.filter(e => e.type2 === type && fits(ship, e, slot))
          .sort((a, b) => b[stat] - a[stat] || b.alv - a.alv || b.lv - a.lv)[0]
        ship.equips[slot] = pool.splice(pool.indexOf(best), 1)[0]
      }
      changed = true
    }
  }
  return changed ? ships : null
}

// BrainOff 1.1 split engine/ into rules/ and sim/. Keep the 1.0.x layout usable.
function enginePath(root, file) {
  const current = file === 'combat' ? 'rules/combat' : 'sim/sortie'
  return require('fs').existsSync(require('path').join(root, current + '.js')) ? current : 'engine/' + file
}

function refine(root, map, item, options, rank) {
  const load = file => require(require('path').join(root, file))
  const combat = load(enginePath(root, 'combat'))
  const loader = load('data/portLoader')
  const port = loader.loadPort()
  if (!item.ships.some(s => combat.isCarrier(port.shipByRosterId.get(s.rosterId)))) return item
  const base = materialize(port, item)
  const variants = []
  const seen = new Set()
  for (const [fba, night] of [[true, false], [false, true], [true, true]]) {
    const ships = candidate(base, combat, loader.canEquipInSlot, fba, night && options.nightOnBoss)
    if (!ships) continue
    const key = JSON.stringify(ships.map(s => s.equips.map(e => e?.id)))
    if (seen.has(key) || !loader.checkEquipInventory(ships, port.warehouse).ok) continue
    seen.add(key)
    variants.push(ships)
  }
  if (!variants.length) return item
  const { MAPS, ENEMIES } = load('data/maps')
  const { runMonteCarlo } = load(enginePath(root, 'sortie'))
  const opts = {
    trials: 10000, seed: 7254, hqLevel: port.admiral.level, fullHpStart: true, condOverride: 49,
    formation: item.formation, nodeFormations: item.nodeFormations, routeChoices: item.routeChoices,
    nightOnBoss: options.nightOnBoss, nightNodes: options.nightNodes, retreatOnTaiha: true,
    useEmpirical: true, empiricalCompWeights: load('data/empiricalComps').getCompTable(),
  }
  const simulate = ships => runMonteCarlo(ships, MAPS[map], ENEMIES, opts)
  const baseline = simulate(base.ships)
  const key = 'boss' + rank
  let best = baseline
  let chosen
  for (const ships of variants) {
    const result = simulate(ships)
    if (!prefer(result, best, baseline, key)) continue
    best = result
    chosen = ships
  }
  if (!chosen) return item
  console.log(`[空母复验] Boss ${rank} ${baseline.rates[key]}% → ${best.rates[key]}%，铝 ${baseline.avgCost.bauxite} → ${best.avgCost.bauxite}`)
  return { ...item, result: best, ships: item.ships.map((row, i) => ({ ...row, equipItems: chosen[i].equips })) }
}

function prefer(result, best, baseline, key) {
  const rate = result.rates[key]
  if (!Number.isFinite(rate) || rate < 30 || rate < baseline.rates[key] - 0.2 ||
      result.rates.bossReach < baseline.rates.bossReach - 0.3) return false
  return rate > best.rates[key] + 0.2 ||
    (rate >= best.rates[key] - 0.2 && result.avgCost.bauxite <= best.avgCost.bauxite &&
      result.avgCost.buckets <= best.avgCost.buckets + 0.05)
}

module.exports = { refine, candidate, materialize, prefer, enginePath }

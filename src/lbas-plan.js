'use strict'

const bosses = { '6-4': 'N', '6-5': 'M', '7-4': 'P' }

function spec(map) {
  if (!bosses[map]) throw new Error('该海域不支持陆航')
  const def = require(require('./brainoff-path')('data', 'maps')).MAPS[map]?.lbas
  if (!def) throw new Error('BrainOff 缺少陆航地图数据')
  return def
}

function targets(map, config = {}, def = spec(map)) {
  return Array.from({ length: def.sortieSquadrons }, (_, i) => [0, 1].map(j => {
    const letter = String(config.targets?.[i]?.[j] || bosses[map]).trim().toUpperCase()
    if (!Number.isFinite(def.distances[letter]) || !/^[A-Z][0-9]?$/.test(letter)) throw new Error('无效陆航目标 ' + letter)
    return letter
  }))
}

function planesFrom(result) {
  const groups = result?.options?.squadrons
  if (!Array.isArray(groups) || !groups.length) throw new Error('BrainOff 未返回可执行的陆航方案')
  return groups.map(group => ({
    targets: group.targets,
    planes: group.planes.map(p => ({ id: p?.id, lv: p?.lv || 0, alv: p?.alv || 0 })),
  }))
}

const same = (x, y) => x?.id > 0 && x.id === y?.id && x.lv === y.lv && x.alv === y.alv

// Retain matching aircraft in their current slots. Removing and reinstalling
// the same plane causes relocation cooldowns and consumes deployment bauxite.
function changes(base, group) {
  if (base.planes.length !== 4 || group.planes.length !== 4 ||
      group.planes.some(p => !Number.isSafeInteger(p.id) || p.id <= 0)) {
    throw new Error('仅自动应用四个中队均有飞机的方案')
  }
  const wanted = group.planes.slice()
  const gaps = []
  base.planes.forEach((plane, slot) => {
    const i = wanted.findIndex(p => same(p, plane))
    if (i >= 0) wanted.splice(i, 1)
    else gaps.push(slot)
  })
  return gaps.map((slot, i) => ({ slot, plane: wanted[i] }))
}

function checkRange(def, base, pair) {
  for (const node of pair) {
    const special = def.distanceOverrides?.find(r => r.node === node &&
      base.planes.some(p => r.ifAnyPlaneIds.includes(p.id)))
    const radius = special?.radius ?? def.distances[node]
    if (!(radius > 0 && base.distance >= radius)) throw new Error('第' + base.rid + '队航程不足，无法到达 ' + node)
  }
}

function roster(area, raw, inventory) {
  return (raw || []).filter(b => b?.api_area_id === area).map(b => ({
    rid: b.api_rid, action: b.api_action_kind,
    distance: Number(b.api_distance?.api_base ?? b.api_distance) + Number(b.api_distance?.api_bonus || 0),
    planes: (b.api_plane_info || []).map(s => {
      const item = inventory[s.api_slotid]
      return { uid: s.api_slotid || 0, id: item?.api_slotitem_id, lv: item?.api_level || 0, alv: item?.api_alv || 0,
        state: s.api_state, count: s.api_count, max: s.api_max_count, cond: s.api_cond }
    }),
  })).sort((a, b) => a.rid - b.rid)
}

function actions(map, config, bases, def = spec(map)) {
  for (const [rid, mode] of Object.entries(config.actions || {})) {
    if (mode !== 'keep' && !bases.some(b => b.rid === Number(rid))) throw new Error('第' + rid + '基地未开放')
  }
  const chosen = bases.map(b => {
    const mode = config.actions?.[b.rid]
    const action = mode == null || mode === 'keep' ? b.action : Number(mode)
    if (!Number.isInteger(action) || action < 0 || action > 4) throw new Error('陆航状态未知')
    return { ...b, action }
  })
  const active = chosen.filter(b => b.action === 1)
  if (!active.length || active.length > def.sortieSquadrons) throw new Error(map + ' 需要设置 1～' + def.sortieSquadrons + ' 支出击航空队')
  if (config.auto && active.length !== def.sortieSquadrons) throw new Error('自动换机需要启用全部可出击航空队')
  return { chosen, active }
}

function verifyGroups(groups, pairs) {
  if (!Array.isArray(groups) || groups.length !== pairs.length ||
      groups.some((g, i) => !Array.isArray(g.targets) || g.targets.join() !== pairs[i].join())) {
    throw new Error('缺少与投点一致的 BrainOff 方案')
  }
}

// Recheck proficiency and stars on cache hits, and before any swap. An
// inactive base or a ship holding another copy does not add to our stock.
function checkStock(active, groups, raw, inventory, equipped) {
  const deployed = new Set(raw.flatMap(b => (b.api_plane_info || []).map(s => s.api_slotid)))
  const pool = active.flatMap(b => b.planes.filter(p => p.state === 1))
  for (const item of Object.values(inventory)) {
    if (!item || deployed.has(item.api_id) || equipped.has(item.api_id)) continue
    pool.push({ id: item.api_slotitem_id, lv: item.api_level || 0, alv: item.api_alv || 0 })
  }
  for (const plane of groups.flatMap(g => g.planes)) {
    const i = pool.findIndex(p => same(p, plane))
    if (i < 0) throw new Error('缺少可调配的飞机 #' + plane.id + ' ★' + plane.lv + ' 熟练度 ' + plane.alv)
    pool.splice(i, 1)
  }
}

function moves(active, groups) {
  if (active.length !== groups.length) throw new Error('陆航队数量与 BrainOff 不符')
  const gaps = active.flatMap((base, i) => changes(base, groups[i]).map(change => ({
    ...change, rid: base.rid, old: base.planes[change.slot],
  })))
  // Exchange before replacing: once taken off a base the aircraft may spend
  // several minutes in relocation and cannot be picked from the warehouse.
  for (const gap of gaps) {
    const donor = gaps.find(d => d.rid !== gap.rid && same(d.old, gap.plane))
    if (donor) return { ...gap, donor }
  }
  return gaps[0]
}

function ready(base) {
  if (!base || base.planes.length !== 4) throw new Error('陆航中队数据不完整')
  if (!base.planes.some(p => p.state === 1)) throw new Error('第' + base.rid + '队没有飞机')
  for (const p of base.planes) {
    if (p.state === 0) continue
    if (p.state !== 1 || !p.id || !p.uid || !(p.max > 0) || !(p.count >= 0)) throw new Error('陆航转场中或飞机资料不完整')
    if (p.cond >= 2) throw new Error('第' + base.rid + '队飞机疲劳，等待恢复')
  }
  return base.planes.every(p => p.state === 0 || p.count === p.max)
}

module.exports = { bosses, spec, targets, planesFrom, same, changes, checkRange, roster, actions, moves, ready, verifyGroups, checkStock }

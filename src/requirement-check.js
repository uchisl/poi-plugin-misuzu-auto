'use strict'

/**
 * Evaluates ezexped's requirement objects against a fleet.
 *
 * The requirement list for expedition X is a declarative description of the
 * fleet the game expects ("flagship Lv>=40, 5 ships, total ASW>=200, ...").
 * This module turns each entry into a pass/fail answer plus the actual value, so
 * the panel can explain *why* a fleet does not qualify instead of just saying no.
 */

const ezexped = require('./ezexped')
const shipTypes = require('./data/ship-types')

/**
 * Abbreviations ezexped uses in composition maps but does not list in its type
 * table.  A CVE (escort carrier) is a CVL in the game data.
 */
const TYPE_ALIASES = { CVE: 'CVL', CVS: 'CVL', LHA: 'LHA' }

/**
 * Expand one composition map into *groups*: `{ CL: 1, DDorDE: 2 }` becomes
 * `[{types: [3], count: 1}, {types: [2, 1], count: 2}]`.
 *
 * A group is one "slot" in the composition: the fleet needs `count` ships whose
 * type is any of `types`.  Keeping the groups separate is what makes the check
 * correct — the old code flattened the map into per-type totals and then let
 * unrelated pseudo types lend each other ships, so four destroyers "satisfied"
 * a requirement that demands one light cruiser.
 */
function compoGroups(compo) {
  const groups = []
  for (const key of Object.keys(compo || {})) {
    const count = Number(compo[key]) || 0
    if (!count) continue
    const composite = ezexped.COMPOSITE[key]
    const alias = TYPE_ALIASES[key]
    const types = composite || ezexped.STYPE_BY_ABBR[key] || (alias ? ezexped.STYPE_BY_ABBR[alias] : null)
    // An unknown key must FAIL rather than be dropped: omitting it silently
    // relaxed the requirement and made unusable fleets look valid.
    groups.push({ key, types: types && types.length ? types.map(Number) : [], count })
  }
  return groups
}

/**
 * Does this fleet satisfy one composition map?
 *
 * Greedy assignment, groups from most to least restrictive: each group takes
 * ships only from what is still unassigned, and a group that cannot be filled
 * fails the whole map.  A ship can never fill two groups, which is exactly the
 * rule the game applies.
 */
function matchesCompo(ships, compo) {
  const groups = compoGroups(compo)
  if (!groups.length) return true

  const pool = ships.map(ship => Number(ship.api_stype))
  // fill the narrow groups first so an "any of DD/DE" group cannot eat the only
  // light cruiser that an exact group needs
  groups.sort((a, b) => a.types.length - b.types.length || b.count - a.count)

  for (const group of groups) {
    // an unresolvable type can never be satisfied, so the whole map fails
    if (!group.types.length) return false
    for (let need = 0; need < group.count; need += 1) {
      const index = pool.findIndex(stype => group.types.includes(stype))
      if (index < 0) return false
      pool.splice(index, 1)
    }
  }
  return true
}

function sum(ships, pick) {
  let total = 0
  for (const ship of ships) total += Number(pick(ship)) || 0
  return total
}

/**
 * Evaluate one requirement.
 * @returns {{type: string, ok: boolean, actual: *, expected: *, label: string}}
 */
function evaluateOne(req, ctx) {
  const ships = ctx.ships || []
  const flagship = ships[0] || {}
  switch (req.type) {
    case 'FSLevel': {
      const actual = Number(flagship.api_lv) || 0
      return {
        type: req.type,
        ok: actual >= Number(req.level),
        actual,
        expected: Number(req.level),
        label: `旗舰等级 ≥ ${req.level}`,
      }
    }
    case 'FSType': {
      const types = ezexped.STYPE_BY_ABBR[req.estype] || []
      const actual = Number(flagship.api_stype)
      return {
        type: req.type,
        ok: types.includes(actual),
        actual: shipTypes.label(actual),
        expected: req.estype,
        label: `旗舰为 ${req.estype}`,
      }
    }
    case 'ShipCount': {
      const actual = ships.length
      return {
        type: req.type,
        ok: actual >= Number(req.count),
        actual,
        expected: Number(req.count),
        label: `舰数 ≥ ${req.count}`,
      }
    }
    case 'LevelSum': {
      const actual = sum(ships, ship => ship.api_lv)
      return {
        type: req.type,
        ok: actual >= Number(req.level),
        actual,
        expected: Number(req.level),
        label: `等级总和 ≥ ${req.level}`,
      }
    }
    case 'FleetCompo':
    case 'AnyFleetCompo': {
      const list =
        req.type === 'FleetCompo' ? [req.compo] : Array.isArray(req.compos) ? req.compos : [req.compo]
      const ok = list.some(compo => matchesCompo(ships, compo))
      return {
        type: req.type,
        ok,
        actual: ships.length ? ships.map(ship => shipTypes.abbr(ship.api_stype)).join(' ') : '-',
        expected: list,
        label:
          req.type === 'FleetCompo'
            ? `编成 ${describeCompo(req.compo)}`
            : `编成满足 ${list.map(describeCompo).join(' 或 ')}`,
      }
    }
    case 'Morale': {
      // ezexped encodes it as `morale`, older builds used `value`
      const want = Number(req.morale !== undefined ? req.morale : req.value) || 0
      const actual = ships.length ? Math.min(...ships.map(ship => Number(ship.cond) || 0)) : 0
      return {
        type: req.type,
        ok: actual >= want,
        actual,
        expected: want,
        label: `最低士气 ≥ ${want}`,
      }
    }
    case 'TotalFirepower': {
      const actual = sum(ships, ship => ship.firepower)
      return {
        type: req.type,
        ok: actual >= Number(req.firepower),
        actual,
        expected: Number(req.firepower),
        label: `总火力 ≥ ${req.firepower}`,
      }
    }
    case 'TotalAntiAir': {
      const actual = sum(ships, ship => ship.antiAir)
      return {
        type: req.type,
        ok: actual >= Number(req.antiAir),
        actual,
        expected: Number(req.antiAir),
        label: `总对空 ≥ ${req.antiAir}`,
      }
    }
    case 'TotalAsw': {
      const actual = sum(ships, ship => ship.asw)
      return {
        type: req.type,
        ok: actual >= Number(req.asw),
        actual,
        expected: Number(req.asw),
        label: `总对潜 ≥ ${req.asw}`,
      }
    }
    case 'TotalLos': {
      const actual = sum(ships, ship => ship.los)
      return {
        type: req.type,
        ok: actual >= Number(req.los),
        actual,
        expected: Number(req.los),
        label: `总索敌 ≥ ${req.los}`,
      }
    }
    case 'DrumCount': {
      const actual = Number(ctx.drums) || 0
      return {
        type: req.type,
        ok: actual >= Number(req.count),
        actual,
        expected: Number(req.count),
        label: `桶总数 ≥ ${req.count}`,
      }
    }
    case 'DrumCarrierCount': {
      const actual = Number(ctx.drumCarriers) || 0
      return {
        type: req.type,
        ok: actual >= Number(req.count),
        actual,
        expected: Number(req.count),
        label: `带桶舰娘 ≥ ${req.count} 艘`,
      }
    }

    /* ---- great-success stage ---- */
    case 'GSRateDrum': {
      // the bonus needs both enough carriers and enough drums in total
      const needShips = Number(req.min) || 0
      const needDrums = Number(req.max) || 0
      const drums = Number(ctx.drums) || 0
      const carriers = Number(ctx.drumCarriers) || 0
      return {
        type: req.type,
        ok: drums >= needDrums && carriers >= needShips,
        actual: `桶 ${drums}/${needDrums} · 携带 ${carriers}/${needShips}`,
        expected: { ships: needShips, drums: needDrums },
        label: `大成功桶条件（${needShips} 艘带桶、共 ${needDrums} 桶）`,
      }
    }
    case 'GSRateNorm': {
      // the ordinary formula is driven purely by the spark count
      const sparkling = ships.filter(ship => Number(ship.cond) >= 50).length
      return {
        type: req.type,
        ok: sparkling >= 4,
        actual: `${sparkling} 闪`,
        expected: '≥4 闪',
        label: '大成功（通常：全队刷闪）',
      }
    }
    case 'GSRateFlag': {
      // flagship level raises the rate; always satisfiable, reported as info
      const lv = Number(flagship.api_lv) || 0
      return {
        type: req.type,
        ok: true,
        actual: `旗舰 Lv${lv}`,
        expected: '越高越好',
        label: '大成功（旗舰等级加成）',
        informational: true,
      }
    }
    case 'AllSparkled': {
      const sparkling = ships.filter(ship => Number(ship.cond) >= 50).length
      return {
        type: req.type,
        ok: sparkling === ships.length && ships.length > 0,
        actual: `${sparkling}/${ships.length} 闪`,
        expected: '全队刷闪',
        label: '全队刷闪',
      }
    }
    case 'GSHigherLevel': {
      const lv = Number(flagship.api_lv) || 0
      return {
        type: req.type,
        ok: true,
        actual: `旗舰 Lv${lv}`,
        expected: '—',
        label: '旗舰等级（影响大成功率）',
        informational: true,
      }
    }
    default:
      return {
        type: req.type,
        ok: true,
        actual: null,
        expected: null,
        label: `${req.type}（未校验）`,
        unknown: true,
      }
  }
}

function describeCompo(compo) {
  if (!compo) return '-'
  return Object.keys(compo)
    .map(key => `${key}×${compo[key]}`)
    .join(' ')
}

/**
 * Evaluate every requirement for an expedition.
 *
 * @param {number} missionId
 * @param {object} ctx `{ ships, drums, drumCarriers }`
 * @returns {{available: boolean, ok?: boolean, normal?: Array, great?: Array, family?: string}}
 */
function evaluate(missionId, ctx) {
  if (!ezexped.available()) return { available: false }
  const entry = ezexped.forExpedition(missionId)
  if (!entry) return { available: true, ok: false, missing: true }
  const normal = entry.norm.map(req => evaluateOne(req, ctx))
  const great = entry.gs.map(req => evaluateOne(req, ctx))
  return {
    available: true,
    ok: normal.every(item => item.ok),
    normal,
    great,
    family: ezexped.greatSuccessFamily(missionId),
    drums: ezexped.drumTargets(missionId),
    successDrums: ezexped.successDrumTargets(missionId),
    problems: normal.filter(item => !item.ok).map(item => `${item.label}（当前 ${item.actual}）`),
    greatProblems: great
      .filter(item => !item.ok && !item.unknown)
      .map(item => `${item.label}（当前 ${item.actual}）`),
  }
}

module.exports = { evaluate, evaluateOne, matchesCompo, compoGroups, describeCompo }

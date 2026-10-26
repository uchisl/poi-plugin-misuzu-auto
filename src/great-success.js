'use strict'

/**
 * Great success (大成功) rules for expeditions.
 *
 * Source: https://zh.kcwiki.cn/wiki/远征列表#远征大成功
 *
 * Three rule families:
 *   1. 通常远征       — every ship must be sparkling (cond >= 50); the chance
 *                       depends only on how many sparkling ships there are.
 *   2. 运输桶类远征   — drums add a flat +35% when both the per-ship and the
 *                       total drum requirement are met.
 *   3. 旗舰等级类远征 — the flagship level adds `sqrt(lv) + lv/10` percent.
 *
 *   normal:  chance = SPARK_TABLE[sparkling]
 *   drum:    chance = 5 + 15 * sparkling + (drumBonus ? 35 : 0)
 *   flagship:chance = 16 + 15 * sparkling + (sqrt(lv) + lv / 10)
 */

/** Chance (%) by number of sparkling ships, for ordinary expeditions. */
const SPARK_TABLE = [0, 50, 60, 70, 80, 95, 99]

/** Expeditions where drums raise the great-success rate. */
const DRUM_MISSIONS = {
  21: { ships: 3, drums: 4, name: '北方鼠输送作战' },
  37: { ships: 3, drums: 5, name: '东京急行' },
  38: { ships: 4, drums: 10, name: '东京急行(弐)' },
  44: { ships: 3, drums: 8, name: '航空装备输送任务' },
  24: { ships: 1, drums: 2, name: '北方航路海上护卫' },
  40: { ships: 1, drums: 4, name: '水上机前线运输' },
}

/** Expeditions where the flagship level raises the great-success rate. */
const FLAGSHIP_LV_MISSIONS = new Set([
  32, 41, 43, 45, 46,
  // A2-A6, B3-B6, D1-D3, E1 are event/extra expeditions; the numeric ids the
  // API reports for those are 1xx, so they are matched by name at runtime.
])

const FLAGSHIP_LV_NAMES = ['A2', 'A3', 'A4', 'A5', 'A6', 'B3', 'B4', 'B5', 'B6', 'D1', 'D2', 'D3', 'E1']

/** A ship is sparkling at cond >= 50 (キラキラ). */
const SPARK_COND = 50

function sparkCount(ships) {
  return (ships || []).filter(ship => Number(ship.cond) >= SPARK_COND).length
}

/**
 * Which rule family applies to a mission.
 * @param {number} missionId
 * @param {string} missionName optional, used to catch A2/B3/D1 style names
 */
function familyOf(missionId, missionName) {
  const id = Number(missionId)
  if (DRUM_MISSIONS[id]) return 'drum'
  if (FLAGSHIP_LV_MISSIONS.has(id)) return 'flagship'
  const name = String(missionName || '')
  if (FLAGSHIP_LV_NAMES.some(code => name.startsWith(code))) return 'flagship'
  return 'normal'
}

/**
 * Estimate the great-success chance.
 *
 * @param {object} input
 * @param {number} input.missionId
 * @param {string} [input.missionName]
 * @param {Array} input.ships `[{ cond, level }]` — the planned fleet, flagship first
 * @param {number} [input.drums] drums the fleet will carry
 * @param {number} [input.drumShips] how many ships carry at least one drum
 * @returns {{family: string, chance: number, sparkling: number, missing: string[]}}
 */
function estimate(input) {
  const ships = input.ships || []
  const family = familyOf(input.missionId, input.missionName)
  const sparkling = sparkCount(ships)
  const flagshipLv = ships.length ? Number(ships[0].level || ships[0].api_lv || 0) : 0
  const drums = Number(input.drums) || 0
  const drumShips = Number(input.drumShips) || 0
  const missing = []
  let chance = 0

  if (family === 'drum') {
    const rule = DRUM_MISSIONS[Number(input.missionId)] || { ships: 3, drums: 4 }
    const drumBonus = drums >= rule.drums && drumShips >= rule.ships
    chance = 5 + 15 * sparkling + (drumBonus ? 35 : 0)
    if (!drumBonus) {
      if (drums < rule.drums) missing.push(`再带 ${rule.drums - drums} 个桶`)
      if (drumShips < rule.ships) missing.push(`再让 ${rule.ships - drumShips} 艘舰娘各带 1 个桶`)
      if (sparkling < 4) missing.push(`刷闪 ${4 - sparkling} 艘（4 闪 + 桶即可 100%）`)
    } else if (sparkling < 4) {
      missing.push(`刷闪 ${4 - sparkling} 艘（4 闪 + 桶即可 100%）`)
    }
  } else if (family === 'flagship') {
    chance = 16 + 15 * sparkling + (Math.sqrt(flagshipLv) + flagshipLv / 10)
    if (flagshipLv < 128 && sparkling < 5) {
      missing.push(`旗舰 Lv${flagshipLv}：${sparkling} 闪下约 ${Math.min(100, chance).toFixed(1)}%`)
    }
  } else {
    chance = SPARK_TABLE[Math.min(sparkling, 6)] || 0
    if (sparkling < 6) missing.push(`刷闪 ${6 - sparkling} 艘（6 闪 99%）`)
  }

  return {
    family,
    familyLabel:
      family === 'drum' ? '运输桶类' : family === 'flagship' ? '旗舰等级类' : '通常',
    chance: Math.min(100, Math.max(0, chance)),
    sparkling,
    flagshipLv,
    drums,
    drumShips,
    missing,
    // reward multiplier when it succeeds
    multiplier: 1.5,
  }
}

/** Drum requirement needed for the great-success bonus, if any. */
function drumRequirement(missionId) {
  return DRUM_MISSIONS[Number(missionId)] || null
}

module.exports = {
  SPARK_COND,
  SPARK_TABLE,
  DRUM_MISSIONS,
  FLAGSHIP_LV_MISSIONS,
  FLAGSHIP_LV_NAMES,
  sparkCount,
  familyOf,
  estimate,
  drumRequirement,
}

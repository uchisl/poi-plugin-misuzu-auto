'use strict'

/**
 * Safety guard: 大破 (heavy damage) detection.
 *
 * In KanColle a ship sinks only when it advances while at ≤25% HP, so the one
 * rule that actually matters is "never advance with a 大破 in the fleet".  The
 * check is deliberately based on the *current* HP read from poi's state instead
 * of a damage prediction: a prediction has to assume enemy composition,
 * formation, engagement and air control, and any wrong assumption can let a
 * sinking through.
 */

/** A ship is 大破 at or below this fraction of its max HP. */
const TAIHA_RATIO = 0.25

/**
 * @param {Array} ships `[{ name, hp, maxHp }]`
 * @returns {{taiha: Array, ok: boolean, worst: object|null}}
 */
function findTaiha(ships) {
  const list = (ships || []).filter(ship => ship && Number(ship.maxHp) > 0)
  const taiha = list
    .map(ship => ({
      name: ship.name || `#${ship.id || '?'}`,
      hp: Number(ship.hp) || 0,
      maxHp: Number(ship.maxHp) || 0,
      ratio: (Number(ship.hp) || 0) / (Number(ship.maxHp) || 1),
    }))
    .filter(ship => ship.ratio <= TAIHA_RATIO)
    .sort((a, b) => a.ratio - b.ratio)
  return { taiha, ok: taiha.length === 0, worst: taiha[0] || null }
}

/** Human readable summary, e.g. `时雨改二 12/31` . */
function describe(list) {
  return (list || []).map(ship => `${ship.name} ${ship.hp}/${ship.maxHp}`).join('、')
}

/** Responses after which a damage check makes sense. */
const BATTLE_PATHS = [
  'api_req_battle_midnight/battle',
  'api_req_battle_midnight/sp_midnight',
  'api_req_combined_battle/battle',
  'api_req_combined_battle/battle_water',
  'api_req_combined_battle/midnight_battle',
  'api_req_combined_battle/sp_midnight',
  'api_req_air_corps/airbattle',
  'api_req_sortie/battleresult',
  'api_req_combined_battle/battleresult',
]

/** Is this response path worth a HP check? */
function isBattleResponse(path) {
  const p = String(path || '')
  return BATTLE_PATHS.some(item => p.endsWith(item))
}

module.exports = { TAIHA_RATIO, findTaiha, describe, isBattleResponse, BATTLE_PATHS }

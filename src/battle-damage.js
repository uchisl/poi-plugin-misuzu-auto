'use strict'

/**
 * Work out our ships' HP from a battle response.
 *
 * This is needed because the night-battle decision happens *before* poi's ship store is
 * updated: the store only moves when the client sends a fresh port snapshot, which is after
 * the fleet is home.  Measured: during the battle and its result screens the store still
 * reported 有明 16/16 while the game showed 7/16.  Deciding to fight at night on that
 * reading would be deciding on a fleet that no longer exists — and advancing with a 大破
 * ship is the one mistake that sinks one.
 *
 * The battle response carries everything: `api_f_nowhps` is our fleet's HP when the fight
 * started, and each phase reports the damage it dealt.  Summing what our ships took and
 * subtracting gives the current HP, exactly, without simulating anything.
 *
 * Phase by phase (confirmed against a live response):
 *
 *   api_kouku.api_stage3.api_fdam          air battle, our damage
 *   api_kouku2.api_stage3.api_fdam         second air battle (event maps)
 *   api_opening_atack.api_fdam             opening torpedo, our damage
 *   api_opening_taisen.api_fdam            opening ASW, our damage
 *   api_hougeki.api_damage                 night shelling (indexed by attacker)
 *   api_hougeki1/2/3.api_damage            day shelling, same shape
 *   api_raigeki.api_fdam                   torpedo phase, our damage
 *
 * The shelling phases need `api_at_eflag`: when it is 1 the *enemy* is attacking, so the
 * ship taking the damage is `api_df_list[i]` in our fleet and the amount is
 * `api_damage[i]` — the mirror image of the friendly case, where the same numbers point at
 * the enemy fleet.
 */

/** The phases that report our own damage as a flat list. */
const FLAT_PHASES = ['api_kouku', 'api_kouku2', 'api_opening_atack', 'api_opening_taisen', 'api_raigeki']

/** The phases that report per-attack damage and need `api_at_eflag`. */
const SHELLING_PHASES = ['api_hougeki', 'api_hougeki1', 'api_hougeki2', 'api_hougeki3']

/** The first number of a value that may or may not be wrapped in an array. */
function firstNumber(value) {
  if (Array.isArray(value)) return Number(value[0]) || 0
  return Number(value) || 0
}

/**
 * Damage our fleet took in the shelling phases.
 *
 * @param {object} phase one `api_hougeki*` object
 * @returns {number[]} per-ship damage, index = our slot
 */
function shellingDamage(phase, size) {
  const out = new Array(size).fill(0)
  if (!phase || typeof phase !== 'object') return out
  const flags = phase.api_at_eflag || []
  const targets = phase.api_df_list || []
  const damage = phase.api_damage || []
  for (let i = 0; i < flags.length; i += 1) {
    // 1 = the enemy is the attacker, so the damage lands on our fleet
    if (Number(flags[i]) !== 1) continue
    // `api_df_list[i]` and `api_damage[i]` are parallel arrays: one entry per hit of this
    // attack, so a ship hit several times is hit several times over.  Reading only the first
    // entry counted 34 of 51 damage against 足柄改 at 5-3's first node, leaving it at 15/55 —
    // a hair above the 25% 大破 line — and the fleet advanced with a ship that was really at
    // 4/55.  Summing every hit is what the next node's own start HP confirms.
    const slotsForHit =
      targets[i] === undefined || targets[i] === null
        ? []
        : Array.isArray(targets[i])
          ? targets[i]
          : [targets[i]]
    const damageForHit =
      damage[i] === undefined || damage[i] === null
        ? []
        : Array.isArray(damage[i])
          ? damage[i]
          : [damage[i]]
    if (!slotsForHit.length) continue
    for (let k = 0; k < Math.max(slotsForHit.length, damageForHit.length); k += 1) {
      // A shot list may be shorter than its damage list (the game pads the tail with -1); fall
      // back to the single target when there is nothing to pair with.
      const slot = Number(slotsForHit[k] !== undefined ? slotsForHit[k] : slotsForHit[0])
      if (!Number.isFinite(slot) || slot < 0 || slot >= size) continue
      // -1 marks "no damage here" rather than a negative amount.
      out[slot] += Math.max(0, Number(damageForHit[k]) || 0)
    }
  }
  return out
}

/**
 * HP of our fleet during or after a battle.
 *
 * @param {object} body the battle response
 * @returns {{ok: boolean, hp: number[], maxHp: number[], taken: number[], reason?: string}}
 *   `hp` is in deck slot order; `taken` is the damage attributed to each slot
 */
function fleetHpFromBattle(body) {
  const start = body && (body.api_f_nowhps_combined || body.api_f_nowhps)
  if (!Array.isArray(start) || !start.length) {
    return { ok: false, hp: [], maxHp: [], taken: [], reason: '响应里没有 api_f_nowhps' }
  }
  const maxHp = (body.api_f_maxhps_combined || body.api_f_maxhps || []).map(Number)
  const size = start.length
  const taken = new Array(size).fill(0)

  for (const name of FLAT_PHASES) {
    const phase = body[name]
    if (!phase || typeof phase !== 'object') continue
    // air phases nest their damage one level deeper
    const list = phase.api_stage3 && Array.isArray(phase.api_stage3.api_fdam) ? phase.api_stage3.api_fdam : phase.api_fdam
    if (!Array.isArray(list)) continue
    for (let i = 0; i < size && i < list.length; i += 1) taken[i] += Number(list[i]) || 0
  }

  for (const name of SHELLING_PHASES) {
    const phase = body[name]
    if (!phase) continue
    const perShip = shellingDamage(phase, size)
    for (let i = 0; i < size; i += 1) taken[i] += perShip[i]
  }

  // The game truncates a fractional total, and a ship can never go below 0.
  const hp = start.map((value, i) => Math.max(0, Math.floor(Number(value) || 0) - Math.floor(taken[i])))
  return { ok: true, hp, maxHp, taken: taken.map(value => Math.floor(value)) }
}

/**
 * Merge a later phase into an earlier reading.
 *
 * A sortie sends several battle packets (day, then night).  Each carries the fleet's HP at
 * *its* start, so the newest one is authoritative on its own — but a night packet's
 * `api_f_nowhps` already includes the day damage, which is exactly what is wanted.
 *
 * @param {object} body the newest battle response
 */
function currentFleetHp(body) {
  return fleetHpFromBattle(body)
}

module.exports = { FLAT_PHASES, SHELLING_PHASES, shellingDamage, fleetHpFromBattle, currentFleetHp }

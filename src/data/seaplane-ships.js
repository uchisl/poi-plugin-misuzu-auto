'use strict'

/**
 * Ships that can mount 水上爆撃機 (equipment type 11) and 水上戦闘機 (type 45)
 * beyond what the client's `api_equip_type` allows.
 *
 * Seaplane tenders, aviation cruisers and aviation battleships already report these
 * types as mountable.  A few light cruisers can carry them too — the client says 0 for
 * every CL — so the rule lives server-side and this table is transcribed from kcwiki.
 * Verified against the 改装 picker: 由良改二 lists Laté 298B (type 11) and 二式水戦改
 * (type 45) although her `api_equip_type` reports 0 for both.
 *
 * Names match the ship master's `api_name` exactly; a remodel is a different name.
 */
const SEAPLANE_SHIPS = new Set([
  '由良改二',
  '由良改二侦',
  '阿武隈改二',
  '矢矧改二乙',
  '川内改二侦',
  '青葉改侦',
  '最上改二特',
])

/** Equipment type indices handled by this table. */
const SEAPLANE_BOMBER_TYPE = 11
const SEAPLANE_FIGHTER_TYPE = 45

function canCarry(ship) {
  const name = typeof ship === 'string' ? ship : ship && (ship.displayName || ship.name || ship.api_name)
  return SEAPLANE_SHIPS.has(String(name || ''))
}

module.exports = { SEAPLANE_SHIPS, SEAPLANE_BOMBER_TYPE, SEAPLANE_FIGHTER_TYPE, canCarry }

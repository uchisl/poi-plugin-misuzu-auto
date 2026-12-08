'use strict'

/**
 * Ships that can mount 甲標的 / 蛟龍改 (equipment type 22) beyond what the client's
 * `api_equip_type` allows.
 *
 * The client reports 22 = 0 for every light cruiser, heavy cruiser and aviation
 * cruiser, but the server lets a handful of them carry a midget submarine.  The rule
 * lives server-side, so this table is transcribed from kcwiki:
 * https://zh.kcwiki.cn/wiki/甲標的
 *
 * Submarines (SS/SSV), torpedo cruisers (CLT) and seaplane tenders (AV) already report
 * 22 = 1 in `api_equip_type`, so they need no entry here.  Names match the ship
 * master's `api_name` exactly; a remodel is a different name.
 */
const KOHYOTEKI_SHIPS = new Set([
  // light cruisers
  '球磨改二丁',
  '由良改二',
  '阿武隈改二',
  '夕張改二特',
  '矢矧改二乙',
  '由良改二侦',
  '川内改二侦',
  // heavy cruiser
  '青葉改侦',
  // aviation cruiser
  '最上改二特',
])

/** Equipment type index for 甲標的 / 蛟龍改. */
const KOHYOTEKI_TYPE = 22

/**
 * Can this ship mount a 甲標的 (equipment type 22)?
 *
 * Accepts either a ship object (like `daihatsu.canCarry`) or a plain name, so call
 * sites can pass whichever they already have.
 */
function canCarry(ship) {
  const name = typeof ship === 'string' ? ship : ship && (ship.displayName || ship.name || ship.api_name)
  return KOHYOTEKI_SHIPS.has(String(name || ''))
}

module.exports = { KOHYOTEKI_SHIPS, KOHYOTEKI_TYPE, canCarry }

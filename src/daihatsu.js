'use strict'

/**
 * 大发动艇（daihatsu）expedition bonus.
 *
 * Source: https://zh.kcwiki.cn/wiki/大发动艇收益
 *
 *   gain = base × (1 + min(Σ基本補正, 0.2) + 0.01 × min(Σ基本補正, 0.2) × avg★) × great
 *        + base × 特大発特効 × great
 *
 *   基本補正        大発動艇 / 特大発動艇 各 5%，合计上限 20%
 *   特大発特効      仅与「特大発数量」和「大発数量」有关，见下表，最高 6%
 *   改修★平均       满改修 10 → 最多 +2%
 *
 * 所以理论最高 28%。其他对陆装备（特二式内火艇等）收益低，只在没有大发时兜底。
 */

const shipData = require('./data/daihatsu-ships')

/**
 * 上陸用舟艇 = 大発動艇 / 特大発動艇 / 装甲艇 等的装备类型。
 * Declared literally (not imported from ./equipment) to keep this module free
 * of a require cycle: equipment.js imports *this* file to tag the inventory.
 */
const LANDING_CRAFT = 24
/** 特型内火艇，wiki 的「内火艇」列，与大发分属不同装备类型。 */
const SPECIAL_BOAT = 46

/**
 * Per-equipment 基本補正 (fraction of the expedition's base resource amount).
 * Matched by master id first, then by name, because ids move between events.
 */
const BASE_BONUS = [
  { match: /特大発動艇/, bonus: 0.05, kind: 'tokudai' },
  { match: /大発動艇/, bonus: 0.05, kind: 'daihatsu' },
  { match: /武装大発/, bonus: 0.03, kind: 'other' },
  { match: /装甲艇/, bonus: 0.02, kind: 'other' },
  { match: /特二式内火艇/, bonus: 0.01, kind: 'other' },
]

/** 特大発特効（%）: 行 = 特大発数量, 列 = 大発数量 0,1,2,3,4+ */
const SPECIAL_TABLE = {
  1: [0.02, 0.02, 0.02, 0.02, 0.02],
  2: [0.04, 0.04, 0.04, 0.04, 0.04],
  3: [0.05, 0.05, 0.052, 0.054, 0.054],
  4: [0.054, 0.056, 0.058, 0.059, 0.06],
}

/**
 * Equipment excluded from expedition planning.
 *
 * These share the landing-craft family but are land-combat items with a much
 * smaller expedition bonus (2% or 1%), and they are worth keeping for other
 * uses.  Counting them as a 5% daihatsu would also make the planner think the
 * 20% base cap is closer than it is, so it would load fewer real daihatsu.
 */
const EXCLUDED_VARIANTS =
  /八九式中戦車|八九式中戰車|陸戦隊|陸戰隊|二号戦車|二號戰車|北非|戦車第11連隊|戰車第11連隊|特二式内火艇|特二式內火艇|特四式内火艇|特四式內火艇|特型内火艇/

/** Classify one equipment master. */
function classify(master) {
  if (!master) return null
  const name = String(master.api_name || '')
  const type = Array.isArray(master.api_type) ? Number(master.api_type[2]) : Number(master.api_type)
  if (EXCLUDED_VARIANTS.test(name)) return null
  if (type !== LANDING_CRAFT) return null
  for (const rule of BASE_BONUS) {
    if (rule.match.test(name)) return { kind: rule.kind, bonus: rule.bonus, name }
  }
  return null
}

/**
 * Can this ship mount a 大発動艇 (equipment type 24)?
 *
 * The client-side `api_equip_type` map is per ship *type* and reports 0 for
 * every destroyer and light cruiser, so it cannot answer this.  The server owns
 * the rule; kcwiki's 搭载一览表 mirrors it, and remodels differ (球磨改二丁 can,
 * 球磨改 cannot), so the lookup is by ship name.
 */
function canCarry(ship) {
  const name = ship && (ship.displayName || ship.name || ship.api_name)
  return shipData.canCarry(name)
}

/** Can this ship mount a 特型内火艇 (equipment type 46)? */
function canCarrySpecialBoat(ship) {
  const name = ship && (ship.displayName || ship.name || ship.api_name)
  return shipData.canCarrySpecialBoat(name)
}

/**
 * Compute the total bonus.
 *
 * @param {Array} items `[{ kind, bonus, level }]` — level is the 改修★ count
 * @returns {{base: number, special: number, repair: number, total: number,
 *            daihatsu: number, tokudai: number, other: number, capped: boolean}}
 */
function bonusFor(items) {
  const list = (items || []).filter(Boolean)
  const daihatsu = list.filter(item => item.kind === 'daihatsu').length
  const tokudai = list.filter(item => item.kind === 'tokudai').length
  const other = list.filter(item => item.kind === 'other').length

  // 基本補正: every counted item contributes, but the sum is capped at 20%
  const rawBase = list.reduce((sum, item) => sum + (Number(item.bonus) || 0), 0)
  const base = Math.min(0.2, rawBase)

  // 改修: 1% of the capped base per average star, i.e. max +2%
  const stars = list.map(item => Math.max(0, Math.min(10, Number(item.level) || 0)))
  const avg = stars.length ? stars.reduce((sum, n) => sum + n, 0) / stars.length : 0
  const repair = 0.01 * base * avg

  // 特大発特効: depends on both counts
  let special = 0
  if (tokudai > 0) {
    const row = SPECIAL_TABLE[Math.min(4, tokudai)] || SPECIAL_TABLE[4]
    special = row[Math.min(4, daihatsu)]
  }

  return {
    base,
    special,
    repair,
    total: base + special + repair,
    daihatsu,
    tokudai,
    other,
    capped: rawBase > 0.2,
    count: list.length,
  }
}

/** Percent string for the UI, e.g. `20.0%`. */
function formatPercent(value) {
  return `${(Number(value || 0) * 100).toFixed(1)}%`
}

module.exports = {
  LANDING_CRAFT,
  SPECIAL_BOAT,
  BASE_BONUS,
  SPECIAL_TABLE,
  classify,
  canCarry,
  canCarrySpecialBoat,
  bonusFor,
  formatPercent,
}

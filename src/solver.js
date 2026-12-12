'use strict'

/**
 * Fleet solver.
 *
 * Turns an expedition requirement set into an actual ship list.  The rules are
 * of two kinds and they conflict, which is why a naive "cheapest ships first"
 * pass is not enough:
 *
 *   - *hard composition*: "CL×1 + DD×5", "at least 5 ships", "flagship Lv>=50"
 *   - *numeric floors*: level sum, total firepower / AA / ASW / LOS
 *
 * Strategy:
 *   1. pick the cheapest ships that satisfy the hard composition,
 *   2. fill the remaining slots preferring 驱逐舰 (DD), then 海防舰 (DE),
 *   3. run an "upgrade pass" that swaps weak ships for stronger ones until the
 *      numeric floors are met (or no further improvement is possible).
 *
 * The upgrade pass is what makes 等级总和 / 旗舰等级 work: it can only choose
 * from ships that keep the composition valid.
 */

const STYPE = { DE: 1, DD: 2, CL: 3, CLT: 4, CA: 5, CAV: 6, CVL: 7, BB: 8, BBV: 10, CV: 11, SS: 13, AV: 16, LHA: 17, CVB: 18, CT: 21, AO: 15, AS: 20, AR: 19 }
const STYPE_ABBR = {}
for (const key of Object.keys(STYPE)) STYPE_ABBR[STYPE[key]] = key
const daihatsuShips = require('./data/daihatsu-ships')

/**
 * Types that satisfy a combined/pseudo requirement like `DDorDE` or `CVLike`.
 *
 * Single source of truth is `ezexped.COMPOSITE`: it is the same table the
 * requirement check uses, so the solver can no longer disagree with validation
 * about which ships are eligible.  The old local copy omitted `CVLike`, so
 * expedition 35 (`CVLike:2, CA:1, DD:1`) had no eligible carrier and was filled
 * with six destroyers.
 */
const COMPOSITE_MEMBERS = require('./ezexped').COMPOSITE

/** Preferred order when filling spare slots. */
const FILLER_PREFERENCE = [STYPE.DD, STYPE.DE, STYPE.CL, STYPE.CT, STYPE.CAV, STYPE.CA, STYPE.CVL, STYPE.CV, STYPE.BB, STYPE.AV, STYPE.LHA, STYPE.SS]

function membersOf(abbrKey) {
  if (COMPOSITE_MEMBERS[abbrKey]) return COMPOSITE_MEMBERS[abbrKey]
  const stype = STYPE[abbrKey]
  return stype ? [stype] : []
}

/** Does the ship list still satisfy the composition option? */
function satisfiesCompo(ships, compo) {
  if (!compo) return true
  const remaining = ships.slice()
  const keys = Object.keys(compo)
  // most restrictive first: plain types before combined ones
  keys.sort((a, b) => Number(Boolean(COMPOSITE_MEMBERS[a])) - Number(Boolean(COMPOSITE_MEMBERS[b])))
  for (const key of keys) {
    const need = Number(compo[key]) || 0
    const members = membersOf(key)
    let filled = 0
    for (let i = remaining.length - 1; i >= 0 && filled < need; i -= 1) {
      if (members.includes(Number(remaining[i].api_stype))) {
        remaining.splice(i, 1)
        filled += 1
      }
    }
    if (filled < need) return false
  }
  return true
}

function statOf(ship, key) {
  switch (key) {
    case 'firepower':
      return Number(ship.firepower) || 0
    case 'antiAir':
      return Number(ship.antiAir) || 0
    case 'asw':
      return Number(ship.asw) || 0
    case 'los':
      return Number(ship.los) || 0
    default:
      return 0
  }
}

/**
 * @param {object} spec normalized requirements
 * @param {Array} pool candidate ships (already filtered)
 * @param {object} options `{ greatSuccess }`
 */
function solve(spec, pool, options = {}) {
  const issues = []
  // Ships the caller would rather not use — typically hulls parked in another fleet that were
  // released only because the free ones cannot meet the expedition at all.  They stay usable but
  // sort behind every free ship at each selection step, so borrowing is limited to what the
  // composition genuinely needs instead of quietly emptying another fleet.
  const deferred = options.deferred instanceof Set ? options.deferred : new Set()
  const tierOf = ship => (deferred.has(Number(ship && ship.id)) ? 1 : 0)
  const tiered = compare => (a, b) => tierOf(a) - tierOf(b) || compare(a, b)
  const byCheap = pool.slice().sort(tiered((a, b) => (Number(a.api_lv) || 0) - (Number(b.api_lv) || 0)))
  // When the expedition needs drums, spare slots matter more than a level or
  // two: a ship with no free slot simply cannot carry one.
  //
  // Two different strengths, and the difference decides the sort order:
  //   - `drums` / `drumCarriers` are the *success* requirement.  Miss them and the
  //     expedition fails outright, so a free slot wins over anything else.
  //   - `gsDrums` is only the great-success bonus.  Missing it costs a percentage
  //     point, so a daihatsu-capable ship can still be the better pick.
  //
  // Measured: sorting daihatsu capability ahead of free slots picked three ships
  // with 3/3 slots used for expedition 21, which needs three drum carriers.  Only
  // two of the five could take a drum, so the plan came out one carrier short and
  // the expedition would have failed its own requirement.
  const needSuccessDrumSlots = Number(spec.drums) > 0 || Number(spec.drumCarriers) > 0
  const needDrumSlots = needSuccessDrumSlots || Number(spec.gsDrums) > 0
  // How many slots a ship brings to the plan.  The existing loadout is not counted against it:
  // applying a composition replaces whatever the ship is holding, so a ship at 3/3 can still take
  // three drums.  Counting only empty slots is what made expedition 21 come up a carrier short.
  const freeSlotOf = ship => Number(ship.slotCount) || 0
  // ships able to mount 上陸用舟艇 can multiply the expedition payout, so they
  // win spare slots even if they are a little more expensive to send
  const canCarryDaihatsu = ship => {
    const name = ship && (ship.displayName || ship.name || ship.api_name)
    return Boolean(name && daihatsuShips.canCarry(name))
  }
  // whether the caller wants the fleet built around landing craft at all
  const daihatsuWanted = Number(options.daihatsuBudget) > 0
  const byFiller = pool.slice().sort(
    tiered((a, b) => {
      // a free slot is mandatory when the success requirement needs drums
      if (needSuccessDrumSlots) {
        const slots = freeSlotOf(b) - freeSlotOf(a)
        if (slots !== 0) return slots
      }
      if (daihatsuWanted) {
        const dai = Number(canCarryDaihatsu(b)) - Number(canCarryDaihatsu(a))
        if (dai !== 0) return dai
      }
      if (needDrumSlots) {
        const slots = freeSlotOf(b) - freeSlotOf(a)
        if (slots !== 0) return slots
      }
      return (Number(a.api_lv) || 0) - (Number(b.api_lv) || 0)
    }),
  )
  const used = new Set()
  let picks = []

  /**
   * Order used when filling the fleet.
   *
   * Fixed policy: first enough daihatsu-capable ships to actually mount the
   * landing craft we can use (four reaches the 20% cap), then the cheapest
   * hulls for the remaining slots.  Capable ships are taken cheapest-first, and
   * `budget` stops the fleet from being dragged high-level for bonus that is
   * already capped.
   *
   * The composition stage reads this order directly, so a ship whose slots are
   * already full has to be pushed back *here* — `byFiller` only governs the
   * top-up afterwards.  Measured: with expeditions that require drum carriers,
   * putting daihatsu capability first produced a fleet of three ships with 3/3
   * slots used, so only two of the five could take a drum and the requirement
   * that needs three went unmet.
   */
  const levelAsc = (a, b) => (Number(a.api_lv) || 0) - (Number(b.api_lv) || 0)
  const capable = pool.filter(canCarryDaihatsu).sort(tiered(levelAsc))
  const budget = Math.min(4, Number(options.daihatsuBudget) || 0)
  let daihatsuPicks = capable.slice(0, budget)
  if (needSuccessDrumSlots) {
    // a drum that cannot be mounted fails the expedition; a missing daihatsu only costs payout
    daihatsuPicks = daihatsuPicks.sort(
      tiered((a, b) => freeSlotOf(b) - freeSlotOf(a) || levelAsc(a, b)),
    )
  }
  const rest = pool
    .filter(ship => !daihatsuPicks.includes(ship))
    .sort(
      tiered(
        needSuccessDrumSlots
          ? (a, b) => freeSlotOf(b) - freeSlotOf(a) || levelAsc(a, b)
          : levelAsc,
      ),
    )
  const byCompo = daihatsuPicks.concat(rest)

  /* --- 1. composition ------------------------------------------------- */
  const options_ = spec.compoOptions || []
  let chosen = null
  if (options_.length) {
    // prefer the option this pool can actually satisfy, then the smallest
    const viable = options_
      .map(compo => ({ compo, cost: Object.values(compo).reduce((sum, n) => sum + (Number(n) || 0), 0) }))
      .sort((a, b) => a.cost - b.cost)
    for (const candidate of viable) {
      const trial = { picks: [], used: new Set() }
      let ok = true
      // how many more daihatsu-capable ships this attempt may still promote
      let capableBudget = budget
      for (const key of Object.keys(candidate.compo)) {
        const need = Number(candidate.compo[key]) || 0
        const members = membersOf(key)
        for (let i = 0; i < need; i += 1) {
          // Within a demanded type, prefer a ship that can also carry a
          // daihatsu: a plain `.find()` over the ordered pool would skip them
          // whenever their type is not the one just taken (e.g. a Lv31 light
          // cruiser beating a Lv98 light cruiser that can mount landing craft).
          const eligible = byCompo.filter(
            ship => !trial.used.has(ship.id) && members.includes(Number(ship.api_stype)),
          )
          const capableFirst = capableBudget > 0 ? eligible.find(canCarryDaihatsu) : null
          const found = capableFirst || eligible[0]
          if (!found) {
            ok = false
            break
          }
          if (capableFirst) capableBudget -= 1
          trial.used.add(found.id)
          trial.picks.push(found)
        }
        if (!ok) break
      }
      if (ok) {
        chosen = candidate.compo
        picks = trial.picks
        for (const ship of trial.picks) used.add(ship.id)
        break
      }
    }
    if (!chosen) {
      // Name what is actually missing.  "缺少所需舰种" alone left the player to work out
      // which one, and the answer is usually "it is parked in another fleet" — the pool has
      // already had every other deck's ships removed from it.
      const wanted = new Set()
      for (const option of viable) for (const key of Object.keys(option.compo)) wanted.add(key)
      const missing = Array.from(wanted).filter(
        key => !pool.some(ship => membersOf(key).includes(Number(ship.api_stype))),
      )
      issues.push(
        `没有任何一种编成能满足（缺少所需舰种${missing.length ? `：${missing.join('、')}` : ''}）`,
      )
      // Do not fill the empty slots with whatever happens to be left over.
      //
      // A fleet that provably breaks the expedition's composition is worse than no fleet at
      // all: the panel renders it as a 编队方案, and a caller that forgets to re-check
      // `validation.ok` would apply it.  Measured on 遠征 132 西方潜水艦作戦 — flagship must be
      // a 潜水母艦 — where the only AS sat in another fleet, so the solver offered six
      // destroyers that the game would have refused.
      return { picks: [], issues, compo: null }
    }
  }

  /* --- 2. fill to the required ship count, DD first -------------------- */
  const minShips = Math.max(Number(spec.minShips) || 0, picks.length)
  while (picks.length < minShips) {
    let added = null
    // within each type, prefer ships that can actually carry a drum
    for (const stype of FILLER_PREFERENCE) {
      const found = byFiller.find(ship => !used.has(ship.id) && Number(ship.api_stype) === stype)
      if (found) {
        used.add(found.id)
        picks.push(found)
        added = found
        break
      }
    }
    if (!added) {
      issues.push(`可用舰娘不足，只能凑到 ${picks.length} 艘`)
      break
    }
  }

  /* --- 3. flagship + numeric floors ----------------------------------- */
  //
  // These two constraints fight each other: raising the level sum means
  // swapping ships in, and the swap must not break either the composition or
  // the flagship rule.  They are solved in rounds — fix the flagship, raise the
  // numbers, then make sure the flagship is still valid — because a single pass
  // can undo the other one.
  const numeric = buildNumericTargets(spec, options)
  const needLevel = Number(spec.fsLevel) || 0
  const needTypes = spec.fsTypeAbbr ? membersOf(spec.fsTypeAbbr) : null
  const qualifies = ship =>
    (!needLevel || (Number(ship.api_lv) || 0) >= needLevel) &&
    (!needTypes || needTypes.includes(Number(ship.api_stype)))

  const placeFlagship = list => {
    if (!needLevel && !needTypes) return list
    const candidates = list
      .filter(qualifies)
      .sort(tiered((a, b) => (a.api_lv || 0) - (b.api_lv || 0)))
    if (!candidates.length) return list
    const lead = candidates[0]
    return [lead].concat(list.filter(ship => ship !== lead))
  }

  /** Swap a qualifying ship in, replacing the weakest ship that keeps compo. */
  const bringFlagship = () => {
    if (!needLevel && !needTypes) return false
    if (picks.some(qualifies)) return false
    const spares = pool
      .filter(ship => !used.has(ship.id) && qualifies(ship))
      .sort(tiered((a, b) => (a.api_lv || 0) - (b.api_lv || 0)))
    for (const strong of spares) {
      // drop a borrowed ship before a free one
      const weakestFirst = picks
        .slice()
        .sort((a, b) => tierOf(b) - tierOf(a) || (a.api_lv || 0) - (b.api_lv || 0))
      for (const weak of weakestFirst) {
        const attempt = picks.filter(ship => ship !== weak).concat([strong])
        if (!satisfiesCompo(attempt, chosen)) continue
        used.delete(weak.id)
        used.add(strong.id)
        picks = attempt
        return true
      }
    }
    return false
  }

  let rounds = 0
  while (rounds < 4) {
    rounds += 1
    const flagshipChanged = bringFlagship()
    picks = placeFlagship(picks)

    let upgraded = false
    let guard = 0
    while (guard < 40) {
      guard += 1
      const deficit = biggestDeficit(picks, numeric)
      if (!deficit) break
      const swapped = tryUpgrade(picks, pool, used, chosen, deficit, tierOf)
      if (!swapped) break
      picks = swapped
      upgraded = true
      // never leave the fleet without a qualifying flagship after a swap
      if (needLevel || needTypes) picks = placeFlagship(picks)
      if (!picks.some(qualifies) && !bringFlagship()) break
      picks = placeFlagship(picks)
    }
    if (!flagshipChanged && !upgraded) break
  }

  if ((needLevel || needTypes) && !picks.some(qualifies)) {
    issues.push(
      `旗舰不满足要求（需 Lv${needLevel}${spec.fsTypeAbbr ? ` / ${spec.fsTypeAbbr}` : ''}）`,
    )
  }

  /* --- 4. summary of unmet numeric floors ----------------------------- */
  for (const target of numeric) {
    const actual = target.actual(picks)
    if (actual < target.value) {
      issues.push(`${target.label} 未达标（${actual}/${target.value}）`)
    }
  }

  return { picks, issues, compo: chosen }
}

function buildNumericTargets(spec, options) {
  const targets = []
  if (Number(spec.levelSum)) {
    targets.push({
      key: 'levelSum',
      label: '等级总和',
      value: Number(spec.levelSum),
      actual: ships => ships.reduce((sum, ship) => sum + (Number(ship.api_lv) || 0), 0),
      weight: ship => Number(ship.api_lv) || 0,
    })
  }
  for (const key of ['firepower', 'antiAir', 'asw', 'los']) {
    const value = Number((spec.totals || {})[key]) || 0
    if (!value) continue
    const label = { firepower: '总火力', antiAir: '总对空', asw: '总对潜', los: '总索敌' }[key]
    targets.push({
      key,
      label,
      value,
      actual: ships => ships.reduce((sum, ship) => sum + statOf(ship, key), 0),
      weight: ship => statOf(ship, key),
    })
  }
  return targets
}

function biggestDeficit(picks, targets) {
  let worst = null
  for (const target of targets) {
    const actual = target.actual(picks)
    if (actual >= target.value) continue
    const gap = target.value - actual
    if (!worst || gap > worst.gap) worst = { ...target, gap }
  }
  return worst
}

/**
 * Swap the ship that contributes least to `deficit` for the strongest spare,
 * keeping the composition valid.
 *
 * The check is on the *resulting* fleet, not on the fleet with one ship removed:
 * a full 1CL+5DD fleet is invalid the moment you take a DD out, so checking the
 * intermediate state would reject every possible upgrade.
 */
function tryUpgrade(picks, pool, used, compo, deficit, tierOf = () => 0) {
  // borrow-free first: a deferred ship is only swapped in when no free ship is stronger, and a
  // deferred ship already in the fleet is the first one to be replaced
  const ascending = picks
    .slice()
    .sort((a, b) => tierOf(b) - tierOf(a) || deficit.weight(a) - deficit.weight(b))
  const spare = pool
    .filter(ship => !used.has(ship.id))
    .sort((a, b) => tierOf(a) - tierOf(b) || deficit.weight(b) - deficit.weight(a))
  for (const weak of ascending) {
    const rest = picks.filter(ship => ship !== weak)
    for (const strong of spare) {
      if (deficit.weight(strong) <= deficit.weight(weak)) continue
      const attempt = rest.concat([strong])
      if (!satisfiesCompo(attempt, compo)) continue
      used.delete(weak.id)
      used.add(strong.id)
      return attempt
    }
  }
  return null
}

module.exports = { solve, satisfiesCompo, membersOf, STYPE, STYPE_ABBR, FILLER_PREFERENCE }

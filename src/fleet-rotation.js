const { log } = require('./log')

/**
 * Fleet rotation for sorties.
 *
 * The player's rule: when the chosen fleet cannot sail — morale too low, or a ship still under repair —
 * try the next fleet instead of standing still.  The order is the player's, and the composition of each
 * fleet comes from the saved 编成方案, so a rotation fleet is rebuilt from its preset before it sails.
 *
 * The order of checks inside a fleet matters and the player stated it:
 *
 *   1. repair first, buckets included — repairing is what makes a fleet legal
 *   2. only then judge morale
 *
 * so a fleet that could be fixed with a bucket is fixed and used, rather than skipped in favour of the
 * next one.
 */

/** How many fleets a rotation may look at before giving up. */
const MAX_DECKS = 4

/**
 * The fleets to consider, in the player's order.
 *
 * `sortie.fleets` is the rotation list.  When it is empty the flow falls back to `sortie.fleet` alone,
 * which is what every existing setup means and keeps this feature from changing behaviour for anyone who
 * has not asked for it.
 *
 * @param {object} sortieCfg the `sortie` settings block
 * @returns {number[]}
 */
function rotationOrder(sortieCfg = {}) {
  const raw = Array.isArray(sortieCfg.fleets) ? sortieCfg.fleets : []
  const list = raw
    .map(Number)
    .filter(id => Number.isInteger(id) && id >= 1 && id <= MAX_DECKS)
  const unique = [...new Set(list)]
  if (unique.length) return unique
  const single = Number(sortieCfg.fleet)
  return Number.isInteger(single) && single >= 1 && single <= MAX_DECKS ? [single] : [1]
}

/**
 * Which preset, if any, belongs to a fleet.
 *
 * A preset is just a composition and is not bound to the tab it was saved from, so the match is by the
 * `preset` name the player attached to that fleet in the rotation settings.  Without a name the fleet
 * sails as it is — the flow never rewrites a fleet the player did not ask it to touch.
 *
 * @param {object} sortieCfg
 * @param {number} deckId
 * @returns {string|null}
 */
function presetFor(sortieCfg = {}, deckId) {
  const map = sortieCfg.fleetPresets
  if (!map || typeof map !== 'object') return null
  const name = map[String(deckId)]
  return typeof name === 'string' && name ? name : null
}

/**
 * The composition stored under a preset name.
 *
 * @param {string} name
 * @returns {{fleetId: number, ships: number[], equips: number[][]}|null}
 */
function loadPreset(name) {
  const settings = require('./settings')
  const all = settings.readData('fleetPresets') || {}
  const entry = all[name]
  if (!entry || !Array.isArray(entry.ships)) return null
  return {
    fleetId: Number(entry.fleetId) || 1,
    ships: entry.ships.map(Number).filter(id => Number.isInteger(id) && id > 0),
    equips: Array.isArray(entry.equips) ? entry.equips : [],
  }
}

/**
 * Why a fleet cannot sail, or `null` when it can.
 *
 * Repair happens inside `preflight.beforeSortie` and therefore *before* the morale judgement — the
 * player's stated order.  A fleet with a bucket-able ship is repaired and then judged, not skipped.
 *
 * @param {number} deckId
 * @param {{repair?: boolean, useBucket?: boolean, thresholdPercent?: number, condFloor?: number, runsDone?: number, runsWanted?: number}} options
 * @returns {Promise<{ok: boolean, action?: string, reason?: string}>}
 */
async function checkFleet(deckId, options = {}) {
  const preflight = require('./preflight')
  const ready = await preflight.beforeSortie(deckId, {
    repair: options.repair !== false,
    thresholdPercent: options.thresholdPercent,
    useBucket: options.useBucket,
    minFree: options.minFreeSlots,
    onWait: options.onWait,
  })
  if (!ready.ok) return { ok: false, action: ready.action, reason: ready.reason }

  // morale, read from the one fleet reader that carries it
  const sparkleFlow = require('./sparkle-flow')
  const ships = sparkleFlow.fleetShips(deckId)
  const minCond = ships.length ? Math.min(...ships.map(ship => Number(ship.cond) || 0)) : 0

  // a ship in a dock is mid-repair: its snapshot still shows pre-repair HP, which reads as 大破
  const docked = new Set(
    (require('./poi').getDockStatus() || []).map(dock => Number(dock.shipId)).filter(Boolean),
  )
  const sortiePlan = require('./sortie-plan')
  const verdict = sortiePlan.decideBeforeSortie({
    ships: require('./sortie-flow').fleetShips(deckId).filter(ship => !docked.has(Number(ship.id))),
    minCond,
    condFloor: options.condFloor,
    runsDone: options.runsDone,
    runsWanted: options.runsWanted,
  })
  if (verdict.action !== 'sortie') return { ok: false, action: verdict.action, reason: verdict.reason }
  return { ok: true, minCond }
}

/**
 * Find a fleet that can sail, in the player's order.
 *
 * Fleets are rebuilt from their preset first when one is configured, so a rotation fleet that lost ships
 * to a previous repair is whole again before it is judged.
 *
 * @param {object} sortieCfg the `sortie` settings block
 * @param {object} options passed through to the per-fleet checks
 * @returns {Promise<{ok: boolean, deckId?: number, reason?: string, tried: Array<{deckId: number, reason: string}>}>}
 */
async function pickFleet(sortieCfg = {}, options = {}) {
  const order = rotationOrder(sortieCfg)
  const tried = []
  for (const deckId of order) {
    // eslint-disable-next-line no-await-in-loop
    const presetName = presetFor(sortieCfg, deckId)
    if (presetName && options.compose !== false) {
      const preset = loadPreset(presetName)
      if (preset) {
        log.info(`第 ${deckId} 舰队按方案「${presetName}」编成`)
        // eslint-disable-next-line no-await-in-loop
        const composed = await require('./formation-flow')
          .applyDeck(deckId, preset.ships, { manual: Boolean(options.manual) })
          .catch(err => ({ ok: false, reason: err.message }))
        if (!composed.ok) log.warn(`第 ${deckId} 舰队编成失败：${composed.reason}`)
      } else {
        log.warn(`方案「${presetName}」不存在，第 ${deckId} 舰队按当前编成出击`)
      }
    }

    // eslint-disable-next-line no-await-in-loop
    const check = await checkFleet(deckId, options)
    if (check.ok) {
      if (tried.length) log.info(`改用第 ${deckId} 舰队出击（前 ${tried.length} 队不可用）`)
      return { ok: true, deckId, tried }
    }
    tried.push({ deckId, reason: check.reason || check.action || '不可用' })
    log.info(`第 ${deckId} 舰队不能出击：${check.reason || check.action}`)
  }
  const why = tried.map(entry => `第${entry.deckId}队：${entry.reason}`).join('；')
  return { ok: false, reason: `没有可出击的舰队（${why}）`, tried }
}

module.exports = {
  MAX_DECKS,
  rotationOrder,
  presetFor,
  loadPreset,
  checkFleet,
  pickFleet,
}

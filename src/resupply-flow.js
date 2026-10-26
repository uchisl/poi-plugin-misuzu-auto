'use strict'

/**
 * 補給 before a sortie.
 *
 * Separate from the expedition side.  An expedition resupplies inside its own dispatch dialog;
 * this one is for the sortie and 刷闪 flows, which leave port directly and need the fleet topped up
 * before they do.  The two share no code on purpose — the prompts, the screens and the moment they
 * run are all different.
 *
 * The route, as measured on the client:
 *
 *   母港 ──(118,338)──► 補給画面 ──(舰隊 tab)──► ──(180,180)──► charge ──(107,386)──► 母港
 *
 * Success is not judged by the screen: `api_req_member/charge` is the client's own announcement
 * that fuel and ammunition were actually transferred.  A press that produced no charge is a
 * failure, even if the button looked like it worked.
 */

const poi = require('./poi')
const bridge = require('./bridge')
const domain = require('./domain')
const pacing = require('./pacing')
const sortieFlow = require('./sortie-flow')
const { log } = require('./log')
const { sleep } = require('./util')

/** Entry from the 母港, and the way back. */
const SUPPLY_UI = {
  portEntry: { gx: 118, gy: 338 },
  portBack: { gx: 107, gy: 386 },
  /** the 補給 button inside the supply screen */
  apply: { gx: 180, gy: 180 },
  /** fleet tabs, 1-4 */
  fleetTabs: {
    1: { gx: 225, gy: 180 },
    2: { gx: 270, gy: 180 },
    3: { gx: 310, gy: 180 },
    4: { gx: 355, gy: 180 },
  },
}

/** Paths that mean "the client moved fuel and ammunition". */
const CHARGE_PATHS = ['api_req_hokyu/charge']

/** How long to wait for the charge reply after pressing 補給. */
const CHARGE_TIMEOUT_MS = 15000

let busy = false

/** Is a resupply running? */
function isBusy() {
  return busy
}

/**
 * Press a point, then move the cursor off it.
 *
 * The park is part of the press on purpose — every navigation in this module has to end with the
 * pointer somewhere inert, and leaving that to each call site is how one branch forgot.
 *
 * @param {{gx: number, gy: number}} point
 * @param {string} label for the click log
 * @param {boolean} manual whether the player asked for this
 */
async function press(point, label, manual) {
  await bridge.clickGameDirect(point.gx, point.gy, { source: label, force: true, manual })
  await bridge.hoverAway().catch(() => {})
}

/**
 * Is the 母港 showing?
 *
 * Delegated: `portIsShowing` already asks the API before it looks at pixels, and keeping one
 * implementation means the rule cannot drift between the flows that share it.
 *
 * @returns {Promise<boolean>}
 */
async function atPort() {
  return sortieFlow.portIsShowing()
}

/**
 * Does this fleet need topping up?
 *
 * Anything below full counts.  A ship that is 1% short sails with 1% less fuel, which over a long
 * session is exactly the drift that turns into an unexplained retreat — and the check is free, so
 * there is no reason to tolerate it.
 *
 * @param {number} deckId
 * @returns {{needs: boolean, fuelRatio: number, ammoRatio: number, deckId: number}}
 */
function needsSupply(deckId) {
  const fleet = domain.fleetStats(Number(deckId)) || {}
  const fuelRatio = Number.isFinite(fleet.fuelRatio) ? fleet.fuelRatio : 1
  const ammoRatio = Number.isFinite(fleet.ammoRatio) ? fleet.ammoRatio : 1
  return {
    needs: fuelRatio < 1 || ammoRatio < 1,
    fuelRatio,
    ammoRatio,
    deckId: Number(deckId),
  }
}

/** Wait for the charge reply, or time out. */
function waitForCharge(timeoutMs = CHARGE_TIMEOUT_MS) {
  return poi.onceResponse(
    detail => {
      const path = String((detail && detail.path) || '')
      return CHARGE_PATHS.some(suffix => path.endsWith(suffix))
    },
    timeoutMs,
  )
}

/**
 * Resupply one fleet.
 *
 * @param {number} deckId 1-4
 * @param {{manual?: boolean, force?: boolean}} [options]
 *   `force` — resupply even when the fleet already reads full (used to test the screen)
 * @returns {Promise<{ok: boolean, action?: string, reason?: string, charged?: boolean}>}
 */
async function run(deckId, options = {}) {
  if (busy) return { ok: false, reason: '补给已在执行' }
  const id = Number(deckId) || 1
  const tab = SUPPLY_UI.fleetTabs[id]
  if (!tab) return { ok: false, reason: `没有第 ${id} 舰队的补给标签坐标` }

  const before = needsSupply(id)
  if (!before.needs && !options.force) {
    log.info(`第 ${id} 舰队油弹已满（油 ${Math.round(before.fuelRatio * 100)}% 弹 ${Math.round(before.ammoRatio * 100)}%），跳过补给`)
    return { ok: true, action: 'already-full', deckId: id }
  }

  if (!(await atPort())) {
    const back = await require('./expedition-flow').returnToPort()
    if (!back.ok) return { ok: false, reason: `无法回到母港（${back.reason || back.via}）` }
  }

  busy = true
  try {
    // 1) open the supply screen
    await press(SUPPLY_UI.portEntry, '母港「補給」', Boolean(options.manual))
    // Park the cursor before reading anything: a button left hovering animates, and the
    // animation is what makes a template match fail on a screen that is plainly there.
    await pacing.pause(1800)

    // 2) pick the fleet
    await press(tab, `补给：第 ${id} 舰队`, Boolean(options.manual))
    await pacing.pause(1200)

    // 3) press 補給 and wait for the client to say it happened
    const proof = waitForCharge()
    proof.catch(() => {})
    await press(SUPPLY_UI.apply, '「補給」', Boolean(options.manual))

    let charged = false
    try {
      await proof
      charged = true
    } catch (_) {
      charged = false
    }

    if (!charged) {
      // Leave the screen tidy before reporting: the caller may retry, and a half-open supply
      // screen is not the 母港 the retry expects.
      await press(SUPPLY_UI.portBack, '补给页「母港」', Boolean(options.manual)).catch(() => {})
      await pacing.pause(1500)
      return { ok: false, reason: '点击「補給」后没有收到 charge', charged: false }
    }

    const after = needsSupply(id)
    log.info(
      `第 ${id} 舰队已补给：油 ${Math.round(before.fuelRatio * 100)}%→${Math.round(after.fuelRatio * 100)}%` +
        ` 弹 ${Math.round(before.ammoRatio * 100)}%→${Math.round(after.ammoRatio * 100)}%`,
    )

    // 4) back to the 母港, so the caller starts where it expects
    await press(SUPPLY_UI.portBack, '补给页「母港」', Boolean(options.manual))
    await pacing.pause(1500)

    for (let i = 0; i < 5 && !(await atPort()); i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await sleep(1200)
    }
    if (!(await atPort())) {
      return { ok: false, reason: '补给完成但没能回到母港', charged: true }
    }

    return { ok: true, action: 'supplied', deckId: id, charged: true, before, after }
  } finally {
    busy = false
  }
}

/**
 * Resupply a fleet if it needs it, then make sure the client is at the 母港.
 *
 * This is the call the sortie and 刷闪 flows make before leaving.  It is a no-op when the fleet is
 * already full, so a caller does not have to check first.
 *
 * @param {number} deckId
 * @param {{manual?: boolean}} [options]
 */
async function ensureSupplied(deckId, options = {}) {
  const id = Number(deckId) || 1
  const state = needsSupply(id)
  if (!state.needs) return { ok: true, action: 'already-full', deckId: id }
  return run(id, options)
}

module.exports = {
  SUPPLY_UI,
  CHARGE_PATHS,
  CHARGE_TIMEOUT_MS,
  isBusy,
  needsSupply,
  atPort,
  run,
  ensureSupplied,
  waitForCharge,
}

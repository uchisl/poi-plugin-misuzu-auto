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
const uiAnchors = require('./ui-anchors')
const sortieFlow = require('./sortie-flow')
const { log } = require('./log')
const { sleep } = require('./util')

/** The 母港's own 補給 button — its absence is how the supply screen is recognised. */
const PORT_SUPPLY_ANCHOR = 'port.supply'

/** Where to tap to dismiss a report covering the port: the middle, away from every port button. */
const REPORT_TAP = { gx: 900, gy: 430 }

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

/** How many times to press the fleet tab + 補給 before giving up. */
const SUPPLY_ATTEMPTS = 3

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
 * Is the supply screen up?
 *
 * It has no API of its own — the client does not announce it — so the test is the absence of the
 * port: the 母港's 補給 button is not drawn anywhere on the supply screen.
 *
 * @returns {Promise<boolean>}
 */
async function supplyScreenShowing() {
  await bridge.hoverAway().catch(() => {})
  if (!uiAnchors.ready(PORT_SUPPLY_ANCHOR)) return false
  const hit = await uiAnchors.verify(bridge, PORT_SUPPLY_ANCHOR, { local: true }).catch(() => ({ ok: false }))
  // still drawn means the press did not leave the port
  return !hit.ok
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
    // 0) Get rid of anything covering the port before aiming at one of its buttons.
    //
    // A returning expedition pops a report a second or two after `api_port/port`, so `returnToPort`
    // can legitimately report success and the report still arrive behind it.  The 補給 coordinate then
    // lands on the report, dismissing it, and the next two presses land on the bare port — the failure
    // only shows up 15 s later as "no charge".  Measured at 03:23: 編成 done, home at :13,
    // 補給 pressed at :15 onto the report, charge never came.
    await require('./expedition-flow').clearPortOverlays({ manual: Boolean(options.manual) }).catch(() => {})

    // 1) open the supply screen
    //
    // Retried once behind a report-clearing pass.  A returning expedition pops its report a beat after
    // `api_port/port`, and one clearing pass at step 0 is not always enough: measured during a farming
    // cycle at 22:09, the reload put the client on a fresh port, the report arrived after the clear,
    // the 補給 press landed on it and dismissed it, the screen never opened, and the whole cycle failed.
    // Pressing again after clearing is cheap and turns that into a normal run.
    const openSupplyScreen = async () => {
      let opened = false
      for (let attempt = 1; attempt <= 2 && !opened; attempt += 1) {
        // eslint-disable-next-line no-await-in-loop
        await press(SUPPLY_UI.portEntry, `母港「補給」${attempt > 1 ? `（重试 ${attempt}）` : ''}`, Boolean(options.manual))
        // Park the cursor before reading anything: a button left hovering animates, and the
        // animation is what makes a template match fail on a screen that is plainly there.
        // eslint-disable-next-line no-await-in-loop
        await pacing.pause(1800)

        // 1b) Confirm the supply screen actually opened.  There is no API for it, so the test is that
        //     the port's own buttons are gone — if they are still there the press did not take.
        // eslint-disable-next-line no-await-in-loop
        opened = await supplyScreenShowing()
        if (!opened && attempt === 1) {
          log.warn('点击「補給」后仍停在母港，清掉挡住的东西再试一次')
          // eslint-disable-next-line no-await-in-loop
          await require('./expedition-flow').clearPortOverlays({ manual: Boolean(options.manual), knownCovered: true }).catch(() => {})
        }
      }
      return opened
    }
    const opened = await openSupplyScreen()
    if (!opened) {
      log.warn('清掉弹窗后仍无法打开补给界面')
      return { ok: false, reason: '点击「補給」后没有离开母港' }
    }

    // 2) pick the fleet and press 補給, waiting for the client to say it happened.
    //
    // A press can miss: the fleet tab or the 補給 button may land while the screen is still
    // animating, or the hover animation swallows the tap.  Measured at 19:27: 補給 pressed, no
    // charge for 15 s, and the sortie was aborted with 「补给失败」.  Re-selecting the tab and
    // pressing again is cheap (a full fleet simply ignores it), so give a missed press a few
    // retries before letting the failure reach the caller.
    let charged = false
    let attempts = 0
    for (let attempt = 1; attempt <= SUPPLY_ATTEMPTS && !charged; attempt += 1) {
      attempts = attempt
      if (attempt > 1) {
        log.warn(`点击「補給」后没有收到 charge，重试第 ${attempt}/${SUPPLY_ATTEMPTS} 次`)
        // A stray press can leave the supply screen; return to the port and open it again.
        // eslint-disable-next-line no-await-in-loop
        if (!(await supplyScreenShowing())) {
          // eslint-disable-next-line no-await-in-loop
          await press(SUPPLY_UI.portBack, '补给页「母港」', Boolean(options.manual)).catch(() => {})
          // eslint-disable-next-line no-await-in-loop
          await pacing.pause(1500)
          // eslint-disable-next-line no-await-in-loop
          if (!(await atPort())) {
            // eslint-disable-next-line no-await-in-loop
            const back = await require('./expedition-flow').returnToPort()
            if (!back.ok) break
          }
          // eslint-disable-next-line no-await-in-loop
          if (!(await openSupplyScreen())) break
        }
      }
      const retryLabel = attempt > 1 ? `（重试 ${attempt}）` : ''
      // eslint-disable-next-line no-await-in-loop
      await press(tab, `补给：第 ${id} 舰队${retryLabel}`, Boolean(options.manual))
      // eslint-disable-next-line no-await-in-loop
      await pacing.pause(1200)

      const proof = waitForCharge()
      proof.catch(() => {})
      // eslint-disable-next-line no-await-in-loop
      await press(SUPPLY_UI.apply, `「補給」${retryLabel}`, Boolean(options.manual))

      try {
        // eslint-disable-next-line no-await-in-loop
        await proof
        charged = true
      } catch (_) {
        charged = false
        // The reply may have arrived just after the wait timed out (or been missed).  The fleet's
        // fuel/ammo is the ground truth: if it reads full now, the charge did happen.
        if (!needsSupply(id).needs) {
          log.info(`未收到 charge 回应，但第 ${id} 舰队油弹已满，视为补给成功`)
          charged = true
        }
      }
    }

    if (!charged) {
      // Leave the screen tidy before reporting: the caller may retry, and a half-open supply
      // screen is not the 母港 the retry expects.
      await press(SUPPLY_UI.portBack, '补给页「母港」', Boolean(options.manual)).catch(() => {})
      await pacing.pause(1500)
      const tried = attempts > 1 ? `（已重试 ${attempts} 次）` : ''
      return { ok: false, reason: `点击「補給」后没有收到 charge${tried}`, charged: false }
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
  SUPPLY_ATTEMPTS,
  isBusy,
  needsSupply,
  atPort,
  run,
  ensureSupplied,
  waitForCharge,
}

'use strict'

const fs = require('fs')
const path = require('path')

/**
 * Dispatch through the game's expedition UI. poi identifies the requested mission
 * and confirms the resulting fleet state. Screenshots locate the UI controls and
 * confirm the selection before the irreversible start click.
 */

const bridge = require('./bridge')
const visionPng = require('./vision/png')
const visionMatch = require('./vision/match')
const poi = require('./poi')
const domain = require('./domain')
const uiAnchors = require('./ui-anchors')
const expeditionVision = require('./expedition-vision')
const { log } = require('./log')
const { sleep } = require('./util')
const pacing = require('./pacing')

/** Ceiling for every wait in the flow. */
const WAIT_MS = 5000

/**
 * Where the game *is*, according to the game itself.
 *
 * Each screen change makes the game request a characteristic member resource, and
 * those requests are far more trustworthy than pixels: the five-button bottom bar
 * is drawn on the port, the supply screen and the map screen alike, so a template
 * vote happily "confirms" the port while the player is looking at 補給.
 *
 *   api_port/port                    → the port itself
 *   api_get_member/chart_additional_info
 *                                    → the sortie submenu just opened
 *   api_get_member/mission           → the expedition list
 *   api_get_member/mapinfo           → the sortie map screen
 *
 * Only the most recent event counts, with a generous freshness window.
 */
const screenState = { at: 0, path: '', screen: 'unknown' }
let reportReceivedAt = 0

const SCREEN_BY_API = [
  ['api_port/port', 'port'],
  ['api_get_member/chart_additional_info', 'sortieMenu'],
  ['api_get_member/mission', 'list'],
  ['api_get_member/practice', 'practice'],
  ['api_req_member/get_practice_enemyinfo', 'practice'],
  ['api_get_member/mapinfo', 'sortieMap'],
  // Opening 入渠 refetches the dock list; that request is the only announcement of
  // the dock screen, which otherwise has no unique element to match against.
  ['api_get_member/ndock', 'dock'],
  // Opening 編成 refetches the preset decks — likewise the only signal that the
  // formation screen is showing.
  ['api_get_member/preset_deck', 'formation'],
  // Opening 任務 refetches the quest list.  This one matters more than it looks: the quest
  // screen leaves the last API event as "port" while 出撃 is not drawn on it, and that
  // combination used to be read as "an expedition report is covering the port" — so the
  // navigator tapped the middle of the screen three times and lost its place.
  ['api_get_member/questlist', 'quest'],
  // Opening 改装 or switching ships / equipment picker requests ship3 and unsetslot; powerup stays on 改装.
  ['api_get_member/ship3', 'remodel'],
  ['api_get_member/unsetslot', 'remodel'],
  ['api_req_kaisou/powerup', 'remodel'],
  // Opening 工廠 refetches the 開発 presets.  This one is load-bearing: 工廠 has no other
  // announcement, so without it the last event stayed `port` while the build-dock column was
  // on screen — and (900,430), which is blank artwork on the 母港, is a dock row there.
  ['api_get_member/preset_dev_items', 'factory'],
]

poi.onResponse(detail => {
  const path = String((detail && detail.path) || '')
  if (path.endsWith('api_req_mission/result')) reportReceivedAt = Date.now()
  for (const [suffix, screen] of SCREEN_BY_API) {
    if (path.endsWith(suffix)) {
      reportReceivedAt = 0
      screenState.at = Date.now()
      screenState.path = path
      screenState.screen = screen
      break
    }
  }
})

/** The screen the API last announced, if it is still fresh.
 *
 * The window is generous on purpose: the expedition list requests
 * `api_get_member/mission` once on entry and then nothing while the player scrolls,
 * so a short window would expire while the flow is still on that screen.  A stale
 * event is corrected as soon as the next click fires a new one.
 */
function apiScreen(withinMs = 180000) {
  if (screenState.at > 0 && Date.now() - screenState.at < withinMs) {
    return { screen: screenState.screen, at: screenState.at }
  }
  return { screen: 'unknown', at: 0 }
}

/** Forget the cached screen signal, e.g. right before asking the game for it again. */
function forgetScreen() {
  screenState.at = 0
  screenState.path = ''
  screenState.screen = 'unknown'
}

/** Keep only the legacy alias used by the recovery path. */
function sawPortRecently(withinMs = 90000) {
  const state = apiScreen(withinMs)
  return state.screen === 'port'
}

/**
 * Wait until the game reports the port.
 *
 * This is the reliable "are we home?" test: it does not depend on any template, and
 * the response arrives only after the port screen has loaded.
 */
async function waitForPort(timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (sawPortRecently(timeoutMs)) return { ok: true }
    await sleep(250)
  }
  return { ok: false }
}

/**
 * How long a single navigation step may take to show its result.
 *
 * Shorter than `WAIT_MS` on purpose: a menu that has not appeared in 2.5s means
 * the click missed, and waiting longer only delays the retry.  The caller can
 * still retry, and a repeat is capped by the stall detector.
 */
const STEP_WAIT_MS = 2500

/**
 * Where to tap to accept an expedition report.
 *
 * Any point works — the whole port is the hit area while a report is pending — so a
 * spot that is blank on the port is used, to avoid opening a ship or a sea area if a
 * tap lands after the report has already closed.
 */
const REPORT_TAP = { gx: 900, gy: 430 }

/**
 * Screens on which (900,430) is a real control.
 *
 * REPORT_TAP is blank artwork on the 母港 and *only* there.  On 編成 it is the roster list,
 * on the sortie menu the map list, on 任務 a quest row, and on the 工廠 pages it is the
 * build-dock column — pressing it there hits 「ドックを追加する」/ a dock.  The player has
 * asked repeatedly that this point never be pressed on the factory screen.
 *
 * `factory` only became answerable once `api_get_member/preset_dev_items` was registered in
 * `SCREEN_BY_API`: 工廠 announces nothing else, so the last event stayed `port` and every
 * caller below believed it was home while the dock column was on screen.
 */
const BLANK_TAP_BLOCKED = new Set([
  'quest',
  'formation',
  'remodel',
  'dock',
  'list',
  'sortieMap',
  'sortieMenu',
  'factory',
  'login',
])

/**
 * The decision itself, separated from the two things that produce its inputs.
 *
 * Pure on purpose: this is the rule the player asked for ("never press that point on the factory
 * screen"), so it has to be testable without a running client.
 *
 * @param {string} screen what `apiScreen()` last announced
 * @param {boolean} portShowing whether the 出撃 template is visible
 */
function blankTapDecision(screen, portShowing) {
  if (screen === 'port') return { ok: true, via: 'api' }
  // The 出撃 template is drawn on the port and nowhere else, so a hit proves what is on screen even
  // when the last API announcement says otherwise.  `api_get_member/ship3` / `unsetslot` are mapped to
  // `remodel` but can arrive while the port is up: measured right after a sortie came home, the
  // announcement read `remodel`, an expedition report was waiting, and every blank tap was refused
  // with `跳过母港空白点击：screen:remodel` — the report stayed up and the quest task kept failing on
  // 「打开任务界面前没能确认在母港」 until the player cleared it by hand.
  if (portShowing) return { ok: true, via: 'template' }
  if (BLANK_TAP_BLOCKED.has(screen)) return { ok: false, reason: `screen:${screen}` }
  return { ok: false, reason: 'screen:unknown' }
}

/**
 * May the blank port spot be pressed right now?
 *
 * Two sources, and either one is proof that (900,430) is the port's blank artwork:
 *
 *   - the API's most recent screen announcement (authoritative while fresh)
 *   - the 出撃 template, which is what `portIsShowing()` trusts
 *   - the expedition result-panel template: the result page hides 出撃, so only its own panel can
 *     recognise it when the API announcement has gone stale (the same `remodel` case above)
 *
 * A stale signal that nothing confirms is *not* permission: it is exactly the state the factory
 * screen leaves behind.  Being conservative there costs one dismissed report that a later pass will
 * clear; being optimistic costs a stray press on another screen.
 *
 * @returns {Promise<{ok: boolean, via?: string, reason?: string}>}
 */
async function portBlankAllowed() {
  const api = apiScreen()
  if (api.screen === 'port') return blankTapDecision('port', false)
  // The template check costs a screenshot, so it is only paid when the API does not already agree.
  const showing = await portIsShowing().catch(() => false)
  if (showing) return blankTapDecision(api.screen, true)
  // The result page is the one overlay that covers 出撃: without its own template a stale announcement
  // left it unclosable, which is how the same incident got stuck a second time after the report was
  // accepted.
  const result = await resultScreenShowing().catch(() => ({ ok: false }))
  if (result.ok) return { ok: true, via: 'result' }
  return blankTapDecision(api.screen, false)
}

/**
 * Press the port's blank spot, but only while the port is actually showing.
 *
 * Every "dismiss whatever is covering the port" path goes through here so there is one
 * place that decides it — the scattered copies are what let a press reach the factory
 * screen.  Callers treat `tapped: false` as "nothing was there to dismiss", not as an
 * error: the report may simply not have been drawn yet.
 *
 * @param {{source?: string, manual?: boolean}} [options]
 * @returns {Promise<{tapped: boolean, reason?: string, via?: string}>}
 */
async function tapPortBlank(options = {}) {
  const allowed = await portBlankAllowed()
  if (!allowed.ok) {
    log.debug(`跳过母港空白点击：${allowed.reason}`)
    return { tapped: false, reason: allowed.reason }
  }
  await bridge
    .clickGameDirect(REPORT_TAP.gx, REPORT_TAP.gy, {
      source: options.source || '清除母港弹窗',
      force: true,
      manual: Boolean(options.manual),
    })
    .catch(() => {})
  await bridge.hoverAway().catch(() => {})
  return { tapped: true, via: allowed.via }
}

/**
 * The expedition result panel, as a template.
 *
 * The result page announces nothing over the API and its fleet mission has already moved to state 0
 * by the time it is on screen, so neither of the data signals can tell it apart from the port.  It has
 * to be recognised from what is drawn.
 *
 * This is the dark panel with the expedition name and rewards at (200,300)-(450,420).  Measured against
 * every screenshot to hand: 1.0000 on the result page, 0.1182 on the next best page, ≤0.07 on the rest.
 * A threshold of 0.85 is therefore far inside the gap rather than near an edge.
 *
 * The crop has to be the panel itself, not a corner of it: a plain-coloured area carries almost no
 * variance, and correlation against it collapses towards zero no matter how distinctive the screen is.
 */
const RESULT_PANEL = { gx: 200, gy: 300, w: 250, h: 120 }
/** Correlation above this means the result page is up. */
const RESULT_SCORE = 0.85

/**
 * A score this high is not a coincidence and can settle a question on its own.
 *
 * The ordinary threshold (0.75) answers "is this button somewhere on the screen", which is fine for
 * deciding whether it is safe to press.  It is not enough to decide *which screen* is up: 遠征 scores
 * 0.759 on the 母港 — just over the line — and on the strength of that a healthy port was reported as
 * the sortie submenu, so the navigator kept trying to leave a submenu that was not open.  A template
 * taken from a screen while it was showing scores ~1.00 there, so anything in this band is real.
 */
const STRONG_SCORE = 0.9

/** Anchors the flow needs before it can run. */
const REQUIRED = {
  // 遠征 is a second level entry: 母港 → 「出撃」 → 「遠征」
  portSortie: 'port.sortie',
  expeditionEntry: 'expedition.entry',
  decide: 'expedition.decide',
  start: 'expedition.start',
  // optional: only clicked when the confirm dialog actually shows it
  resupply: 'expedition.resupply',
}

/**
 * The six buttons along the bottom of the port screen.
 *
 * Kept only as calibration targets.  They must NOT be used to identify the port:
 * the same bar is drawn on the 補給 / 編成 / 海域選択 screens, so matching it said
 * "we are home" while the player was looking at the supply screen — and the flow
 * then pressed 出撃 from the wrong place.  The `api_port/port` fetch decides instead.
 */
const PORT_BUTTONS = [
  'port.sortie',
  'port.formation',
  'port.supply',
  'port.remodel',
  'port.dock',
  'port.factory',
]

/**
 * Wait until an anchor shows up on screen.
 *
 * Every navigation step is followed by "wait for the thing that proves the click
 * landed".  A fixed sleep either wastes time or, worse, races the UI; polling with
 * a ceiling does neither.  Five seconds is generous for a screen transition and
 * still fails fast on a stuck client.
 *
 * @returns {Promise<{ok: boolean, score: number}>}
 */
async function waitFor(name, timeoutMs = WAIT_MS, intervalMs = 350) {
  const deadline = Date.now() + timeoutMs
  let last = { ok: false, score: 0 }
  while (Date.now() < deadline) {
    // use the hover-tolerant matcher: the cursor may be sitting on the button
    last = await uiAnchors.verifyStable(bridge, name).catch(() => ({ ok: false, score: 0 }))
    if (last.ok) return last
    await sleep(intervalMs)
  }
  return last
}

/** Wait for a screen change that is not an anchor: just give the UI a moment. */
async function settle(timeoutMs = WAIT_MS) {
  await sleep(Math.min(timeoutMs, WAIT_MS))
}

function fleetAnchor(deckId) {
  return `expedition.fleet${deckId}`
}

function readiness(deckId, missionId) {
  const missing = []
  if (![2, 3, 4].includes(Number(deckId))) missing.push('第 2～4 舰队')
  if (missionId && !expeditionVision.missionSpec(domain.missionMaster(missionId))) {
    missing.push(`远征 #${missionId} 的游戏数据或普通远征界面支持`)
  }
  return { ok: missing.length === 0, missing }
}

/**
 * Which screen are we looking at?
 *
 * The whole navigation is driven by this answer instead of by "what did I click
 * last".  Each state is identified by the anchors that are actually visible:
 *
 *   port       出撃 visible, 遠征 not  → the submenu is closed
 *   sortieMenu 遠征 visible            → the submenu is open
 *   list       決定 visible            → the expedition list
 *   unknown    neither                 → some other screen
 *
 * Only two of these need an action, and each action moves the state forward by
 * exactly one step, so a repeated press can no longer close what the previous
 * press opened.
 */
async function detectScreen() {
  // One screenshot for the whole decision, and *no cursor movement*: the sortie
  // submenu closes when the pointer leaves it, so parking the cursor here used to
  // dismiss the menu that was about to be checked.
  const frame = await uiAnchors.grabFrame(bridge)
  const seen = {}
  const check = async name => {
    if (!uiAnchors.ready(name)) return { ok: false, score: 0 }
    // Rows scroll, so they are searched across the whole screen; buttons sit still
    // at a fixed 1200×720 layout, so a local window is enough and much cheaper.
    const entryInfo = uiAnchors.catalogEntry(name)
    const options = { frame, ...(entryInfo && entryInfo.row ? {} : { local: true }) }
    const result = await uiAnchors.verify(bridge, name, options).catch(() => ({ ok: false, score: 0 }))
    seen[name] = result.score
    return result
  }

  // The list first: it is the deepest screen and the only one whose arrival means
  // "done".  決定 is tried first because one hit is enough, but its patch is not
  // the only evidence — the sea-area tabs also exist only on that screen, and any
  // two of them agreeing is just as conclusive when 決定 has gone stale.
  // 1. The API announced the screen.  This is authoritative and free: the game
  //    requests a characteristic resource on every screen change, so whenever the
  //    last event is fresh enough it wins over anything the templates say.
  const api = apiScreen()
  if (api.screen === 'sortieMap') return { screen: 'sortieMap', via: 'api_get_member/mapinfo' }

  if (expeditionVision.scanList(frame)) return { screen: 'list', scores: seen, via: '遠征一覧' }

  // 2b. The login screen.  It has to be named explicitly, not left as "unknown": every
  //     navigation step that sees "unknown" wants to dismiss a report or press 母港,
  //     and on the login screen both of those are stray clicks.  Naming it lets the
  //     navigator do the only useful thing there — press 開始.
  if (uiAnchors.ready('login.start')) {
    const login = await check('login.start')
    if (login.ok) return { screen: 'login', scores: seen, via: 'login.start' }
  }

  // 2c. Any screen the API announced that is not the port.  These have no template of
  //     their own — 任務 and 編成 look like an empty port by the "no 出撃" test — so the
  //     API signature is the only way to tell the navigator it is somewhere real and
  //     should not be tapped blindly.
  if (api.screen === 'quest' || api.screen === 'dock' || api.screen === 'formation' || api.screen === 'remodel' || api.screen === 'factory') {
    return { screen: api.screen, scores: seen, via: api.path || 'api' }
  }

  // 3. The port.  This has to be decided *before* the 遠征 menu test below, because 遠征 also matches
  //    weakly on the port — measured 0.759 against the 0.75 threshold, just enough to be "found" — so
  //    a healthy port was being reported as the sortie submenu.  The navigator then tried to leave a
  //    submenu that was not open, and everything downstream waited for a screen that never changed.
  //
  //    The port's own evidence is much stronger than that weak hit: the 出撃 button matches ~1.00 and
  //    the API has announced the port.  So a strong 出撃 match wins outright, and the weak 遠征 hit is
  //    only believed when 出撃 is genuinely absent.
  const portSortie = await check(REQUIRED.portSortie)
  if (portSortie.ok && Number(portSortie.score || 0) >= STRONG_SCORE) {
    return { screen: 'port', scores: seen, via: 'api_port/port + 出撃' }
  }

  // 4. 遠征 exists only in the submenu, and it matched a clean 1.00 there.  A strong score is
  //    required precisely because it also matches weakly on the port (0.759) — the port itself is
  //    settled above, so by here a weak 遠征 hit means "some other screen", not the submenu.
  const entry = await check(REQUIRED.expeditionEntry)
  if (entry.ok && Number(entry.score || 0) >= STRONG_SCORE) return { screen: 'sortieMenu', scores: seen }
  if (entry.ok) return { screen: 'unknown', scores: seen, weakEntry: entry.score }

  // 5. The API's last word, but only when the screen agrees with it.
  //
  //    This used to be an unconditional `if (api.screen === 'port') return port`,
  //    which was wrong: pressing 出撃 opens the sortie submenu and the API keeps
  //    saying "port" until *some* later request arrives.  The flow then believed it
  //    was still on the port, waited for a 出撃 button that was no longer drawn, and
  //    gave up — while the submenu was open the whole time.
  //
  //    So an API "port" is confirmed by the 出撃 template; a stale "port" with no
  //    button on screen is reported as unknown, which makes the caller re-read rather
  //    than act.
  if (api.screen === 'port') {
    if (portSortie.ok) return { screen: 'port', scores: seen, via: 'api_port/port' }
    return { screen: 'unknown', scores: seen, lastApi: api.screen, staleApi: true }
  }

  // 6. Last resort: the bottom bar's 出撃 button is on the port, so its presence
  //    means the port is showing.  Without this, a forgotten API state (the signal
  //    is cleared whenever the flow deliberately re-reads the screen) made a healthy
  //    port look unknown and the flow stalled instead of clicking.
  if (portSortie.ok) return { screen: 'port', scores: seen, via: REQUIRED.portSortie }

  return { screen: 'unknown', scores: seen, lastApi: api.screen }
}

/**
 * The single step a screen allows.
 *
 * Pure so it can be tested without a game: the whole navigation is a table
 * lookup, and every interesting bug in this area has been "the code took a step
 * the screen did not allow" (pressing 出撃 while the submenu was already open).
 *
 * @param {string} screen one of port / sortieMenu / list / unknown
 * @returns {{action: 'click'|'home'|'done', anchor?: string, label?: string, waitFor?: string}}
 */
function actionFor(screen) {
  if (screen === 'list') return { action: 'done' }
  if (screen === 'port') {
    return { action: 'click', anchor: REQUIRED.portSortie, label: '点出撃' }
  }
  if (screen === 'sortieMenu') {
    return { action: 'click', anchor: REQUIRED.expeditionEntry, label: '点遠征' }
  }
  // The login screen has exactly one useful action, and pressing 母港 there does
  // nothing at all (the button does not exist yet).
  if (screen === 'login') return { action: 'login' }
  // The quest screen has its own 母港 button, in its own corner.  The port's coordinate
  // does nothing here, so a run that wandered onto 任務 could never get back.
  if (screen === 'quest') return { action: 'questHome' }
  // Escape cannot be used here: this client ignores it outside dialogs, so an
  // unrecognised screen is handled by pressing 「母港」 instead.
  return { action: 'home' }
}

/**
 * Walk from wherever we are to the expedition list.
 *
 * A loop of "look, then take the single step that the current screen allows",
 * bounded by `maxSteps`.  Because every iteration re-reads the screen, a step that
 * did not take effect simply results in the same step being chosen again *after
 * observing the screen*, and a step that already took effect is never repeated —
 * which is what fixes both the double click and the flow stalling on the port.
 *
 * Repeating the same step is only allowed once: if a click does not change the
 * screen, the cause is a bad anchor or a missed click, and pressing again just
 * spams the game.  Two stalls in a row means "stop and report", not "keep going".
 *
 * @returns {Promise<{ok: boolean, screen: string, steps: string[], reason?: string}>}
 */
async function goToExpeditionList(options = {}) {
  // the budget has to cover waiting for the port button to appear (~8 × 1.2s) plus
  // the two real steps
  const maxSteps = options.maxSteps === undefined ? 16 : options.maxSteps
  const steps = []
  let lastScreen = ''
  let lastAction = ''
  let stalls = 0
  let recoveryTried = false
  let waitsForPortButton = 0

  // Wait for the game to be ready before touching anything.  Acting on the loading
  // screen is what produced the worst failure mode: the flow pressed 母港 into a
  // half-loaded client, after which 出撃 stopped responding and every later step
  // clicked into the void.
  //
  // "Ready" is judged from the fleet data, not from an API event: the plugin is
  // usually loaded *after* the port fetch has already happened, so waiting for that
  // event would stall a perfectly healthy client.  The event is only awaited when
  // there is no data to go on at all.
  const hasData = (poi.getFleets() || []).length > 0
  if (!hasData && apiScreen(180000).screen === 'unknown') {
    log.info('等待游戏加载完成…')
    const ready = await waitForPort(12000)
    if (!ready.ok) {
      return {
        ok: false,
        screen: 'unknown',
        steps: ['等待游戏加载'],
        reason: '游戏还没有加载到母港（12s 内没有收到 api_port/port，也没有舰队数据），已停止',
      }
    }
  }

  for (let i = 0; i < maxSteps; i += 1) {
    const state = await detectScreen()
    lastScreen = state.screen
    const step = actionFor(state.screen)
    log.debug(`当前画面：${state.screen} → ${step.action}${step.anchor ? ` ${step.anchor}` : ''}`)

    if (step.action === 'done') return { ok: true, screen: 'list', steps }

    // A step repeated without the screen changing means the click missed.
    const signature = `${state.screen}:${step.action}:${step.anchor || ''}`
    if (signature === lastAction) {
      stalls += 1
      if (stalls >= 2) {
        return {
          ok: false,
          screen: lastScreen,
          steps,
          reason: `点击 ${step.anchor} 后画面没有变化（连续 ${stalls + 1} 次），锚点可能不准`,
        }
      }
    } else {
      stalls = 0
    }
    lastAction = signature

    // The login screen: nothing else can be done until the game is entered, so press
    // 開始 here rather than pressing 母港 on a screen that has no such button.
    if (step.action === 'login') {
      steps.push('点开始游戏')
      const started = await clickGameStart(10, 4000)
      if (!started.ok) {
        return { ok: false, screen: 'login', steps, reason: '登录页点击「開始」后没能进入游戏' }
      }
      lastAction = ''
      try {
        await waitForPort(20000)
      } catch (_) {
        /* the next iteration re-reads the screen anyway */
      }
      continue
    }

    // The quest screen: its 母港 button is in this screen's own corner, so the port's
    // coordinate does nothing and would stall the loop.
    if (step.action === 'questHome') {
      steps.push('任务页回母港')
      await bridge
        .clickGameDirect(100, 695, { source: '任务页「母港」', force: true })
        .catch(() => {})
      lastAction = ''
      await sleep(2000)
      try {
        await waitForPort(6000)
      } catch (_) {
        /* the next iteration re-reads the screen anyway */
      }
      continue
    }

    if (step.action === 'click') {
      // The API can report the port while a report toast is still covering it, and
      // 出撃 is not drawn under that toast.  Pressing anyway lands on the toast and
      // wastes the whole step, so the button is confirmed present first — a
      // screenshot alone is fine here, it is the *click* that must not be preceded
      // by a capture.
      if (step.anchor === REQUIRED.portSortie) {
        const present = await uiAnchors.verify(bridge, REQUIRED.portSortie, { local: true }).catch(() => ({ ok: false }))
        if (!present.ok) {
          // waiting is not a stalled step, so do not let the repeat detector count it
          lastAction = ''
          waitsForPortButton = (waitsForPortButton || 0) + 1
          if (waitsForPortButton > 8) {
            return { ok: false, screen: lastScreen, steps, reason: '出撃 按钮一直没有出现（可能被弹窗遮挡），已停止' }
          }
          log.debug(`出撃 按钮还没出现（匹配 ${present.score}），等画面稳定`)
          await pacing.pause(1200)
          continue
        }
        waitsForPortButton = 0
      }
      steps.push(step.label)
      const pressed = await pressOnce(step.anchor)
      if (pressed.guarded) continue
      // 出撃 opens a mouse-follow submenu that closes the moment the pointer leaves
      // it, so the cursor is moved onto the next target immediately and kept there.
      if (step.anchor === REQUIRED.portSortie) await holdOn(REQUIRED.expeditionEntry)
      // Give the screen time to change before reading it again.  Waiting for a
      // specific anchor is not possible here: 決定 only appears once an expedition
      // row is selected, which is a later step, so the loop just pauses and then
      // re-reads the screen.  The pause is generous because the client is briefly
      // unresponsive right after a fleet returns (the report toast plays first).
      await pacing.pause(2500)
      continue
    }

    // Unknown screen.  Before treating it as a real dead end, look again: screen
    // transitions have a frame or two where nothing matches, and acting on that
    // transient state fired 「母港」 in the middle of a successful navigation.
    if (state.screen === 'unknown') {
      let settled = state
      for (let retry = 0; retry < 3 && settled.screen === 'unknown'; retry += 1) {
        await pacing.pause(700)
        settled = await detectScreen()
      }
      if (settled.screen !== 'unknown') {
        lastScreen = settled.screen
        // re-run the loop with the corrected reading instead of clicking home
        continue
      }
    }

    // Recovery, in order of what is actually on screen:
    //   1. an unrecognised screen is usually the expedition-report overlay, which is
    //      dismissed by tapping it — but only tap when the overlay is *verified* to be
    //      up.  A blind tap on a loading frame lands on the port behind it and opens
    //      whatever is under the cursor, which is how the flow used to wander into
    //      random screens.
    //   2. only then reach for 「母港」, and only when the API has told us a real
    //      screen at some point (on a loading frame pressing anything makes it worse)
    steps.push('清掉弹窗')
    if (!recoveryTried) {
      recoveryTried = true
      let recovered = false
      for (let tap = 0; tap < 3 && !recovered; tap += 1) {
        // the overlay must actually be there; otherwise there is nothing to dismiss and
        // a tap would be a stray click on whatever happens to be underneath
        if (!(await reportOverlayUp())) break
        // eslint-disable-next-line no-await-in-loop
        const cleared = await tapPortBlank({ source: `清除报告弹窗 ${tap + 1}/3` })
        if (!cleared.tapped) break
        await pacing.pause(1200)
        const after = await detectScreen()
        if (after.screen !== 'unknown') {
          lastScreen = after.screen
          log.info(`清除报告弹窗 ${tap + 1} 次后画面恢复为「${after.screen}」`)
          recovered = true
        }
      }
      if (recovered) {
        // let the next iteration take the step that the recovered screen allows
        recoveryTried = false
        continue
      }
      continue
    }

    steps.push('回母港')
    if (!(await sidebarHomeShowing().catch(() => false))) {
      return {
        ok: false,
        screen: lastScreen,
        steps,
        reason: `当前画面无法识别（遠征 ${(state.scores || {})['expedition.entry'] || 0}），已停止`,
      }
    }
    await bridge.clickGameDirect(107, 386, { source: '远征导航回母港', force: true })
    const home = await waitForPort(8000)
    if (!home.ok) {
      return {
        ok: false,
        screen: lastScreen,
        steps,
        reason: '点击「母港」后没有回到母港（未收到 api_port/port），已停止',
      }
    }
  }

  return {
    ok: false,
    screen: lastScreen,
    steps,
    reason: `导航失败，当前画面：${lastScreen}`,
  }
}

/**
 * Move the cursor onto an anchor without clicking it.
 *
 * Needed because the sortie submenu is a mouse-follow menu: moving the pointer off
 * it closes it, so after opening the menu the cursor has to sit on the item that is
 * about to be pressed.
 */
async function holdOn(name) {
  const anchor = uiAnchors.anchorFor(name)
  if (!anchor) return
  try {
    const wc = bridge.getGameWebContents()
    if (!wc) return
    const view = await bridge.gameViewportSize(wc)
    wc.sendInputEvent({
      type: 'mouseMove',
      x: Math.round((anchor.gx / bridge.GAME_WIDTH) * view.width),
      y: Math.round((anchor.gy / bridge.GAME_HEIGHT) * view.height),
    })
    await sleep(80)
  } catch (_) {
    /* best effort */
  }
}

/**
 * Press an anchor, tolerating the repeat guard.
 *
 * The per-anchor guard exists to stop a *double* press.  Inside the navigation
 * loop the guard firing means the step was already performed moments ago, so the
 * correct response is to go back and re-read the screen rather than fail.
 */
async function pressOnce(name) {
  bridge.assertNotStopped()
  try {
    // No screenshot before the click.  `capturePage()` right before a synthetic
    // click makes the click land nowhere — measured directly: with a capture the
    // 出撃 menu never opens, without one it opens every time.  The state machine
    // already verifies the *result* of every press, so a pre-check adds nothing.
    await uiAnchors.click(bridge, name, { verify: false, guardMs: 0, coordFallback: true })
    return { pressed: true }
  } catch (err) {
    if (/拒绝重复点击/.test(err.message)) {
      log.warn(`${err.message} —— 重新检查画面`)
      return { pressed: false, guarded: true }
    }
    throw err
  }
}

/**
 * Press one button with verification, coordinate fallback and a readable log.
 *
 * Every press in the dispatch tail goes through here so that a stale patch cannot
 * silently skip a step and so that the log always says what was actually done.
 *
 * @param {string} name anchor name
 * @param {string} label human readable step name, for the log
 * @param {object} [options] `{ optional: true }` swallows a missing anchor
 * @returns {Promise<{pressed: boolean, score?: number}>}
 */
async function pressStep(name, label, options = {}) {
  if (!uiAnchors.ready(name)) {
    if (options.optional) return { pressed: false }
    throw new Error(`缺少校准锚点：${name}`)
  }
  try {
    // Skipping the pre-check on purpose: a `capturePage()` immediately before a
    // synthetic click swallows the click (verified: the same coordinate opens the
    // menu without a capture and does nothing with one).  The caller verifies the
    // outcome instead.
    const result = await uiAnchors.click(bridge, name, {
      verify: false,
      coordFallback: true,
      guardMs: options.guardMs === undefined ? 0 : options.guardMs,
    })
    log.info(`${label}：点击 (${result.clicked.gx}, ${result.clicked.gy})`)
    return { pressed: true }
  } catch (err) {
    if (options.optional) {
      log.debug(`${label}：跳过（${err.message}）`)
      return { pressed: false }
    }
    throw err
  }
}

async function clickExpeditionPoint(point, source) {
  await bridge.clickGameDirect(point.gx, point.gy, { source, jitter: 0 })
  await bridge.hoverAway().catch(() => {})
  await settle(700)
}

async function expeditionFrame() {
  return uiAnchors.grabFrame(bridge)
}

async function findMissionRow(spec) {
  let frame = await expeditionFrame()
  let rows = expeditionVision.scanList(frame)
  if (!rows) return null
  const current = expeditionVision.findRow(rows, spec.number)
  if (current) return current

  const sectors = expeditionVision.sectorX
  const preferred = sectors[spec.area]
  const order = preferred ? [preferred, ...Object.values(sectors).filter(x => x !== preferred), preferred]
    : Object.values(sectors)
  for (const x of order) {
    const area = `expedition.sector${x}`
    if (!expeditionVision.controlVisible(frame, area, 0.72)) continue
    await clickExpeditionPoint(expeditionVision.controls[area], '切换远征海域')
    frame = await expeditionFrame()
    rows = expeditionVision.scanList(frame)
    if (!rows) return null
    const pages = new Set()
    for (let page = 0; page < 4; page++) {
      const row = expeditionVision.findRow(rows, spec.number)
      if (row) return row
      const signature = rows.map(item => item.number + ':' + item.gy).join(',')
      if (page === 3 || pages.has(signature) || !expeditionVision.controlVisible(frame, 'expedition.next')) break
      pages.add(signature)
      await clickExpeditionPoint(expeditionVision.controls['expedition.next'], '远征列表下一页')
      frame = await expeditionFrame()
      rows = expeditionVision.scanList(frame)
      if (!rows) return null
    }
  }
  return null
}

/**
 * One flow at a time, enforced here rather than only in the engine.
 *
 * A dispatch takes ~20 seconds while the scheduler fires every 1.2s, and the panel
 * and console can call in too.  Without this, two dispatches clicked the same
 * buttons: one pressed 補給, the other's 遠征開始 landed during the supply animation
 * and did nothing, and both reported failure on a game that was fine.
 */
let flowInProgress = null
let flowStartedAt = 0
const FLOW_STALE_MS = 120000

function beginFlow(name) {
  if (flowInProgress && Date.now() - flowStartedAt < FLOW_STALE_MS) {
    return { ok: false, holder: flowInProgress }
  }
  flowInProgress = name
  flowStartedAt = Date.now()
  return { ok: true }
}

function endFlow(name) {
  if (flowInProgress === name) {
    flowInProgress = null
    flowStartedAt = 0
  }
}

/**
 * Is an expedition flow driving the client right now?
 *
 * The engine asks every flow this before it acts, so that two flows never press buttons at the same
 * time.  Expedition had the lock but did not expose it: the engine could dispatch, recall or collect a
 * report while a composition or a sparkling session was mid-press, and the loser of that race simply
 * did nothing — measured as a 補給 whose charge never arrived, or a 遠征開始 landing on a moving
 * screen.  A stale lock is not reported, so a flow that died cannot wedge the engine forever.
 *
 * @returns {boolean}
 */
function isBusy() {
  return Boolean(flowInProgress) && Date.now() - flowStartedAt < FLOW_STALE_MS
}

/**
 * Dispatch one expedition.
 *
 * @param {number} deckId deck to send (2..4)
 * @param {number} missionId expected expedition id
 * @returns {Promise<{ok: boolean, started?: object, reason?: string}>}
 */
async function dispatch(deckId, missionId, options = {}) {
  return withFlow('dispatch', async () => {
    const live = require('./settings').settings.get()
    if (!live.master) {
      return { ok: false, reason: '总开关已关闭，未执行' }
    }
    const ready = readiness(deckId, missionId)
    if (!ready.ok) {
      return { ok: false, reason: `自动派遣不可用：${ready.missing.join('、')}` }
    }

    // the game must agree that this deck is idle
    const deck = (poi.getFleets() || []).find(item => Number(item.api_id) === Number(deckId))
    if (!deck) return { ok: false, reason: `找不到第 ${deckId} 舰队` }
    if (Number(deck.api_mission && deck.api_mission[0]) !== 0) {
      return { ok: false, reason: `第 ${deckId} 舰队不在待机状态` }
    }

    const spec = expeditionVision.missionSpec(domain.missionMaster(missionId))
    if (!spec) return { ok: false, reason: `找不到可用的远征 #${missionId} 数据` }
    let result
    try {
      result = await dispatchInner(deckId, missionId, spec, options)
      return result
    } finally {
      if (result?.ok !== true || !options.stayInList) {
        // waitForDispatch resolves when poi's store flips, while the client is still fading out of
        // 遠征開始; the verified-only return below gives up on the first unrecognised frame
        await waitForReturnScreen().catch(() => false)
        await returnToPort(3, { verifiedOnly: true }).catch(() => {})
      }
    }
  })
}

/**
 * Wait for the screen after a flow to actually be drawn.
 *
 * `waitForDispatch` resolves the moment poi's fleet store shows the deck sailing — before the
 * client has finished its own transition out of 遠征開始.  A frame caught mid-fade matches neither
 * the sidebar 母港 nor the port's 出撃, and the verified-only `returnToPort` that follows gives up
 * on the first miss, so every dispatch stayed on the expedition list instead of going home.
 * Poll (bounded) until a screen the verified return can act on is on screen.
 *
 * @returns {Promise<boolean>} true once the sidebar 母港 or the port is visible
 */
async function waitForReturnScreen(timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    // eslint-disable-next-line no-await-in-loop
    if (await sidebarHomeShowing().catch(() => false)) return true
    // eslint-disable-next-line no-await-in-loop
    if (await portIsShowing().catch(() => false)) return true
    if (Date.now() >= deadline) return false
    // eslint-disable-next-line no-await-in-loop
    await sleep(400)
  }
}

/**
 * Send several fleets out in one run.
 *
 * One dispatch at a time is what the engine does, and it costs more than it looks: each one walks
 * 母港 → 出撃 → 遠征 → row → 決定 → 艦隊 → 遠征開始 and then returns to the port, and between two
 * of them another task can claim the next tick.  Measured: deck 2 left at 00:59:24 and the sortie took
 * the port at 00:59:25, so deck 4 never went out at all.
 *
 * Doing the whole batch inside one flow keeps the client on the expedition screens until they are
 * finished with, which is also where it has to be anyway.
 *
 * @param {{deckId: number, missionId: number}[]} batch
 * @returns {Promise<{ok: boolean, sent: object[], failed: object[]}>}
 */
async function dispatchAll(batch) {
  const sent = []
  const failed = []
  const list = Array.isArray(batch) ? batch : []
  for (let index = 0; index < list.length; index += 1) {
    const item = list[index]
    const deckId = Number(item && item.deckId)
    const missionId = Number(item && item.missionId)
    if (!deckId || !missionId) continue
    const isLast = index === list.length - 1
    // eslint-disable-next-line no-await-in-loop
    const result = await dispatch(deckId, missionId, { stayInList: !isLast }).catch(err => ({
      ok: false,
      reason: err && err.message ? err.message : String(err),
    }))
    if (result && result.ok) {
      sent.push({ deckId, missionId: result.mission || missionId })
    } else {
      failed.push({ deckId, missionId, reason: (result && result.reason) || '未知原因' })
    }
  }
  // however the batch ended, the caller is not staying on the expedition screens
  await returnToPort(3, { verifiedOnly: true }).catch(() => ({}))
  const reason = failed.map(item => `第 ${item.deckId} 舰队 #${item.missionId}：${item.reason}`).join('；')
  if (sent.length && reason) log.warn(reason)
  return { ok: sent.length > 0, sent, failed, reason: reason || undefined }
}

// 決定 slides the mission title left. A single capture can still show the
// detail panel or a moving title. Only observe while waiting, never re-click.
async function waitForFleetScreen(detail, deckId, stage, timeoutMs = WAIT_MS) {
  const deadline = Date.now() + timeoutMs
  let issue
  do {
    const frame = await expeditionFrame()
    if (!frame || !expeditionVision.controlVisible(frame, 'expedition.fleet-heading')) {
      issue = '未识别到舰队选择栏'
    } else if (!expeditionVision.confirmsFleetScreen(frame, detail)) {
      issue = '远征标题未匹配'
    } else {
      const selected = expeditionVision.selectedFleet(frame)
      if (!selected) issue = '无法识别当前舰队'
      else if (selected !== Number(deckId)) {
        if (stage === 'decide') return { ok: true, selected }
        issue = `当前为第 ${selected} 舰队，等待第 ${deckId} 舰队`
      } else if (stage !== 'resupply' && expeditionVision.controlVisible(frame, REQUIRED.resupply)) {
        return { ok: true, selected, resupply: true }
      } else if (expeditionVision.canStart(frame)) {
        return { ok: true, selected }
      } else issue = `第 ${deckId} 舰队的「遠征開始」按钮未启用`
    }
    if (Date.now() >= deadline) break
    await pacing.pause(350)
  } while (Date.now() < deadline)
  return { ok: false, reason: issue }
}

async function dispatchInner(deckId, missionId, spec, options) {
  // No server-call listener here: this client does not deliver a usable
  // `api_req_mission/start` to the plugin, so success is read from poi's fleet state
  // once 遠征開始 has been pressed (see `waitForDispatch`).

  // Walk to the expedition list with the state machine: read the screen, take the
  // single step it allows, repeat.  This replaced a click-then-hope sequence that
  // could press 出撃 twice (closing the submenu it had just opened) and then stall
  // on the port.
  const nav = await goToExpeditionList()
  if (!nav.ok) {
    return {
      ok: false,
      reason: `${nav.reason}（步骤：${nav.steps.join(' → ') || '无'}），已停止`,
    }
  }
  log.info(`已进入远征一览（${nav.steps.join(' → ') || '无需导航'}）`)

  const row = await findMissionRow(spec)
  if (!row) {
    return { ok: false, reason: `找不到远征 #${missionId}（可能尚未解锁，或编号识别不清）` }
  }
  await clickExpeditionPoint(row, `选择远征 ${spec.number} ${spec.name}`)
  let detail
  let issue
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await pacing.pause(350)
    detail = await expeditionFrame()
    issue = expeditionVision.selectionIssue(detail, row)
    if (issue === null) break
  }
  if (issue !== null) {
    return { ok: false, reason: `远征 ${spec.number} 的选中行与详情无法核对（${issue}），已停止` }
  }

  const controls = expeditionVision.controls
  await clickExpeditionPoint(controls[REQUIRED.decide], '远征「決定」')
  let fleet = await waitForFleetScreen(detail, deckId, 'decide')
  if (fleet.ok && fleet.selected !== Number(deckId)) {
    await clickExpeditionPoint(controls[fleetAnchor(deckId)], `选择第 ${deckId} 舰队`)
    fleet = await waitForFleetScreen(detail, deckId, 'switch')
  }
  if (fleet.ok && fleet.resupply) {
    await clickExpeditionPoint(controls[REQUIRED.resupply], '远征前补给')
    await pacing.pause(3500)
    fleet = await waitForFleetScreen(detail, deckId, 'resupply')
  }
  if (!fleet.ok) {
    return { ok: false, reason: `无法确认远征 ${spec.number} 的舰队选择页（${fleet.reason}），已停止` }
  }
  await clickExpeditionPoint(controls[REQUIRED.start], '遠征開始')

  // Success is judged by the fleet state alone: this client does not emit a usable
  // `api_req_mission/start`, so waiting for that event reported failure on
  // dispatches that had actually worked.  The store is the truth — the deck reports
  // `state === 1` and the expedition we asked for.
  const confirm = await waitForDispatch(deckId, missionId, 10000)

  // Usually finish on the port: leaving the expedition screens open means the next independent flow
  // starts from the wrong place — that is what made a second dispatch click into a stale screen.
  //
  // Inside a batch the opposite is true.  Going home and walking back costs about nine seconds per
  // fleet, all of it spent on screens that are about to be reopened, so the caller asks to stay.  The
  // screens are already where the next dispatch begins.
  if (options.stayInList) {
    // the fleet has just left; the list needs a moment before the next row can be pressed
    await pacing.pause(options.settleMs || 5000)
  }

  if (!confirm.ok) {
    return { ok: false, reason: confirm.reason }
  }
  if (confirm.mission && missionId && confirm.mission !== Number(missionId)) {
    log.error(`派出的是第 ${confirm.mission} 号远征，不是预期的 ${missionId}！请手动确认`)
    return { ok: false, reason: `派出了 #${confirm.mission}，预期 #${missionId}` }
  }
  log.info(`第 ${deckId} 舰队已派出远征 #${confirm.mission || missionId}`)
  return { ok: true, mission: confirm.mission || Number(missionId) }
}

/**
 * Wait until the port has finished arriving, then hand back.
 *
 * Two things gate a press here, and both are about timing rather than appearance:
 *
 *   1. the port has to be *there*.  `api_port/port` is the client's own announcement, measured at
 *      ~2.1 s after 母港 is pressed — but the API signal expires (it is a timestamped event, not a
 *      state), so a screen that has been idle for a few minutes reads as `unknown`.  The 出撃
 *      template is therefore accepted as equal proof: it scores 1.000 on the real port.
 *   2. the layout has to have stopped sliding.  The client keeps animating for a moment after its
 *      own fetch completes, and a press during that window is swallowed — which surfaces much later
 *      as "the supply produced no charge" or "the sortie never started".
 *
 * Frame comparison was tried first and does not work here: the port animates continuously (resource
 * counters, the ship in the dock), so consecutive frames never matched and every call ran to the
 * timeout.
 *
 * @param {{settleMs?: number, maxMs?: number}} [options]
 * @returns {Promise<{stable: boolean, waitedMs: number, screen: string, via: string}>}
 */
async function settleAtPort(options = {}) {
  const settleMs = Number(options.settleMs) || 1500
  const maxMs = Number(options.maxMs) || 8000
  const started = Date.now()

  /** The port counts as arrived if the client said so, or if its 出撃 button is drawn. */
  const atPort = async () => {
    if (apiScreen().screen === 'port') return 'api'
    // eslint-disable-next-line no-await-in-loop
    await bridge.hoverAway().catch(() => {})
    if (!uiAnchors.ready(REQUIRED.portSortie)) return null
    // eslint-disable-next-line no-await-in-loop
    const hit = await uiAnchors.verify(bridge, REQUIRED.portSortie, { local: true }).catch(() => ({ ok: false }))
    return hit.ok ? 'template' : null
  }

  let via = null
  while (Date.now() - started < maxMs) {
    // eslint-disable-next-line no-await-in-loop
    via = await atPort()
    if (via) break
    // eslint-disable-next-line no-await-in-loop
    await sleep(250)
  }

  // then let the layout finish moving
  await bridge.hoverAway().catch(() => {})
  await pacing.pause(settleMs)
  await bridge.hoverAway().catch(() => {})

  return { stable: Boolean(via), waitedMs: Date.now() - started, screen: apiScreen().screen, via: via || 'none' }
}

/**
 * Finish arriving at the 母港: let the layout settle, then clear anything that appeared on top of it.
 *
 * The order matters and so does the short grace period.  A returning expedition pops its report a
 * second or two *after* \`api_port/port\`, so a caller told "you are at the port" can still find a report
 * on screen a moment later.  Every flow then presses a port button — 補給, 出撃, 編成 — and the first
 * press dismisses the report instead of pressing the button, so the flow desynchronises from there.
 *
 * One helper rather than a call at each of \`returnToPort\`'s success points, because every one of them
 * has the same obligation.
 *
 * @param {{manual?: boolean, graceMs?: number}} [options]
 * @returns {Promise<{taps: number}>}
 */
async function finishAtPort(options = {}) {
  await settleAtPort()
  // a report does not arrive with the port, it arrives just after it
  const graceMs = Number(options.graceMs) || 900
  await pacing.pause(graceMs)
  const cleared = await clearPortOverlays({ manual: options.manual }).catch(() => ({ taps: 0 }))
  return { taps: cleared.taps || 0 }
}

// The sidebar 母港 overlaps 補給 on the port. The legacy port.home calibration
// can even contain a crop of 補給 itself. Match the vertical label independently.
let sidebarPatch
function hasSidebarHome(frame) {
  if (!sidebarPatch) {
    const file = path.join(__dirname, '..', 'assets', 'templates', 'sidebar-home.png')
    sidebarPatch = visionPng.decode(fs.readFileSync(file))
  }
  const region = visionPng.crop(frame, 76, 332, 68, 104)
  return visionMatch.match(region, sidebarPatch, { threshold: 0.86, maxResults: 1 }).length > 0
}

async function sidebarHomeShowing() {
  await bridge.hoverAway().catch(() => {})
  return hasSidebarHome(await uiAnchors.grabFrame(bridge))
}

async function waitForVisiblePort() {
  for (let i = 0; i < 5; i += 1) {
    await pacing.pause(i ? 500 : 1400)
    if (await portIsShowing().catch(() => false)) return true
  }
  return false
}

/**
 * Make sure the game is back on the port.
 *
 * Taps are only sent while an overlay is actually covering the port.  Tapping blind
 * landed on the bare port and opened whatever happened to be under the cursor, so the
 * flow started wandering into random screens after every returning fleet.
 *
 * @param {number} [maxSteps]
 * @param {{manual?: boolean, verifiedOnly?: boolean}} [options] `manual` reaches the press itself — see `uiAnchors.click`.
 * @returns {Promise<{ok: boolean, via?: string}>}
 */
async function returnToPort(maxSteps = 3, options = {}) {
  // Supply does not announce itself via API. Check its sidebar before trusting
  // the previous port/quest signal or attempting any report dismissal.
  if (await sidebarHomeShowing().catch(() => false)) {
    await bridge.clickGameDirect(107, 386, { source: '侧栏「母港」', force: true, manual: options.manual })
    await bridge.hoverAway().catch(() => {})
    const ok = await waitForVisiblePort()
    if (!ok) return { ok: false, via: 'sidebar', reason: '侧栏返回后未确认母港' }
    await finishAtPort()
    return { ok: true, via: 'sidebar' }
  }
  if (await portIsShowing()) {
    log.info('已在母港')
    await finishAtPort()
    return { ok: true, via: REQUIRED.portSortie }
  }

  // The login screen is not a place this can navigate out of — starting the game is the
  // `game-start` task's job.  Reporting failure here (instead of tapping around) keeps a
  // half-loaded client from being poked at.
  if (await gameNotStarted()) {
    log.warn('还在登录页，先不导航')
    return { ok: false, via: 'login', reason: '游戏尚未进入' }
  }

  // A reward page can outlive the fleet state and the last API announcement.
  // Recover it before acting on any stale quest or menu signal.
  if ((await resultScreenShowing().catch(() => null))?.ok) {
    const cleared = await dismissResultScreens({ ...options, verifiedOnly: true })
    if (!cleared.ok) return cleared
    await finishAtPort()
    return { ok: true, via: 'report' }
  }

  // The quest screen has its own 母港 button, in its own bottom-left corner.  The port's
  // coordinate does nothing there, so this is handled explicitly rather than falling
  // through to the generic 「母港」 press below.
  if (apiScreen().screen === 'quest') {
    await bridge.clickGameDirect(100, 695, { source: '任务页「母港」', force: true }).catch(() => {})
    if (await waitForVisiblePort()) {
      log.info('从任务页返回母港')
      await finishAtPort()
      return { ok: true, via: 'quest home' }
    }
  }

  if (options.verifiedOnly) {
    return { ok: false, reason: '未识别到母港或侧栏返回按钮' }
  }

  // 1) an overlay (the expedition report) — tap it away, but only while it is there
  for (let tap = 0; tap < 6; tap += 1) {
    if (!(await reportOverlayUp())) break
    // eslint-disable-next-line no-await-in-loop
    const cleared = await tapPortBlank({ source: `清除报告 ${tap + 1}/6` })
    if (!cleared.tapped) break
    await pacing.pause(1200)
    if (await portIsShowing()) {
      log.info(`清除报告 ${tap + 1} 次后回到母港`)
      await finishAtPort()
      return { ok: true, via: 'report taps' }
    }
  }
  if (await portIsShowing()) {
    log.info('已在母港')
    await finishAtPort()
    return { ok: true, via: REQUIRED.portSortie }
  }

  // 2) an ordinary sub-screen: the 「母港」 button works there
  for (let i = 0; i < maxSteps; i += 1) {
    if (!uiAnchors.ready('port.home')) break
    await uiAnchors.click(bridge, 'port.home', { verify: false, manual: options.manual }).catch(() => {})
    await pacing.pause(1400)
    // the 「母港」 click leaves the pointer sitting on the button, and the port
    // highlights whatever it rests on — a highlighted neighbour stopped the 出撃
    // template from matching and the next flow thought it was still away.
    await bridge.hoverAway().catch(() => {})
    if (await portIsShowing()) {
      log.info('已回到母港')
      await finishAtPort()
      return { ok: true, via: REQUIRED.portSortie }
    }
  }
  log.warn('没能确认回到母港')
  return { ok: false }
}

/**
 * Wait until poi's fleet data shows the deck sailing the expected expedition.
 *
 * Polling the store is more reliable than listening for the server call, which this
 * client does not always deliver to the plugin.
 *
 * @returns {Promise<{ok: boolean, mission?: number, reason?: string}>}
 */
async function waitForDispatch(deckId, missionId, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs
  let last = { state: 0, mission: 0 }
  while (Date.now() < deadline) {
    const deck = (poi.getFleets() || []).find(item => Number(item.api_id) === Number(deckId))
    const raw = deck && deck.api_mission
    last = { state: raw ? Number(raw[0]) : 0, mission: raw ? Number(raw[1]) : 0 }
    if (last.state === 1 && (!missionId || last.mission === Number(missionId))) {
      return { ok: true, mission: last.mission }
    }
    await sleep(400)
  }
  return {
    ok: false,
    mission: last.mission,
    reason: `点击遠征開始后舰队状态没有变化（state=${last.state}，远征=${last.mission}），派遣可能没生效`,
  }
}

/**
 * The game's own start button on the login screen.
 *
 * At 100% zoom the login panel is at a fixed place, and the button is the only
 * interactive thing on that screen, so a coordinate is enough.  It is kept as a
 * constant rather than an anchor because the screen cannot be calibrated in the
 * usual way: it only exists before the plugin's data is loaded.
 */
const LOGIN_START = { gx: 915, gy: 600 }

/**
 * Is the game sitting on its login screen?
 *
 * Decided by looking at the screen, not by guessing from API events or cached data.
 * The 開始 button is captured as the `login.start` anchor, so "that button is on
 * screen" *is* the definition of "not started yet".  Fleet data is useless here:
 * poi keeps the previous session's fleets, so a client parked on its login screen
 * still reports four decks — which is exactly how the flow ended up hammering the
 * port buttons on a screen that had none.
 *
 * One local template match per call, so it is cheap enough for every tick.
 */
async function gameNotStarted() {
  // Fleet data decides this on its own, in both directions.
  //
  // `api_port/port` — the packet that carries the fleets — is sent only after the game has been entered,
  // so four fleets in hand prove the game is up, and none prove it is not.  No template is involved.
  //
  // Both failures that made this necessary are measured:
  //
  //   - Before the game is entered, `login.start` may not match a login screen that is still painting.
  //     The answer came back "started", the engine let the quest task run, and it pressed 母港 into the
  //     login screen twice before giving up with "打开任务界面前没能确认在母港".
  //   - After it is entered, `login.start` matched the *port* screen's bottom-right area.  The answer came
  //     back "not started" with four fleets in hand, and every flow then refused to touch the client
  //     because it believed it was looking at the login screen.
  //
  // A template that answers wrongly in both directions is worse than no template at all, and the data
  // answers correctly in both.
  return !(poi.getFleets() || []).length
}

/**
 * Press the login screen's start button until the port loads.
 *
 * @returns {Promise<{ok: boolean, taps: number, reason?: string}>}
 */
async function clickGameStart(maxTaps = 10, intervalMs = 4000) {
  if (!(await gameNotStarted())) return { ok: true, taps: 0, alreadyStarted: true }

  // the first tap may only be needed to focus the window, so the sequence always
  // starts with a harmless move to the button
  for (let i = 0; i < maxTaps; i += 1) {
    // The switch can be turned off during the four seconds between taps.  Every press after that is
    // refused by the input gate, but the loop used to carry on for the full forty seconds and then
    // report "the 開始 button is still on screen" — a failure that reads like a login problem while the
    // real answer was "the player stopped it".  Check, and leave instead.
    if (!bridge.isEmergencyStopped() && !require('./settings').settings.get().master) {
      return { ok: false, taps: i, reason: '总开关已关闭，停止点击登录页' }
    }
    await bridge.clickGameDirect(LOGIN_START.gx, LOGIN_START.gy, {
      source: `登录页開始 ${i + 1}/${maxTaps}`,
      force: true,
    }).catch(() => {})
    log.info(`点击登录页「開始」(${LOGIN_START.gx}, ${LOGIN_START.gy})，等待进入游戏…`)
    await sleep(intervalMs)
    if (!(await gameNotStarted())) {
      log.info(`登录成功，已进入游戏（点击 ${i + 1} 次）`)
      return { ok: true, taps: i + 1 }
    }
  }
  return {
    ok: false,
    taps: maxTaps,
    reason: `点击登录页 ${maxTaps} 次后「開始」按钮仍在画面上`,
  }
}

/**
 * Make the client notice a finished expedition.
 *
 * When a timer reaches zero the game keeps showing the fleet as "sailing" until
 * something makes it refetch the port.  Opening 出撃 and coming straight back to
 * 母港 is that something: the port request goes out and `api_mission` flips to the
 * returned state.
 *
 * @returns {Promise<{ok: boolean, reason?: string}>}
 */
/**
 * Run one flow body under the shared lock.
 *
 * Every public entry point (`dispatch`, `recall`, `resupply`, `refresh`) goes
 * through here so two flows can never click the game at the same time, no matter who
 * calls them.
 */
async function withFlow(name, body) {
  const lock = beginFlow(name)
  if (!lock.ok) return { ok: false, reason: `已有流程在执行（${lock.holder}），跳过本次${name}` }
  try {
    return await body()
  } finally {
    endFlow(name)
  }
}

async function refreshExpeditionState(options) {
  return withFlow('refresh', () => refreshExpeditionStateInner(options))
}

async function refreshExpeditionStateInner(options = {}) {
  const decksBefore = (poi.getFleets() || []).map(f => ({
    id: Number(f.api_id),
    state: f.api_mission ? Number(f.api_mission[0]) : 0,
  }))
  // What counts as "the client noticed".
  //
  // This visit is shared with the repair flow, and the two are looking for different things: a
  // returning expedition changes a fleet's mission state, while a finished repair changes a dock slot
  // and leaves every fleet exactly as it was.  Judging both by the fleet made every repair refresh
  // report "进出撃后舰队状态没有刷新" and then fail with a sixty-second cooldown — measured six times in
  // six minutes at 13:52–13:58.
  const before = options.before ? options.before() : decksBefore.map(entry => `${entry.id}:${entry.state}`).join(',')
  const settled =
    typeof options.settled === 'function' ? options.settled : () => waitForDeckRefresh(decksBefore, 8000)

  // Order matters: refresh the port *first*, and only then tap the middle.
  //
  // Tapping first did nothing useful — the report is what the game shows *after* it
  // has noticed the fleet came home, and it had not noticed yet.  The 出撃 round trip
  // is what makes it notice, so that comes first; the taps clear the report that
  // appears in its wake.
  const nav = await goToExpeditionList({ maxSteps: 4 })
  if (!nav.ok) {
    // even a partial navigation already asked the game for fresh data; the fleet
    // state below decides whether it worked
    log.warn(`刷新远征状态：导航未完成（${nav.reason || ''}）`)
  }
  // Do NOT forget the screen state here: clearing it made the *next* flow believe
  // the game was still loading and stall on the port it was already sitting on.
  await returnToPort()

  // The proof is the data, not the response: whatever the caller asked to be re-read must have moved.
  const refreshed = await settled()
  if (!refreshed.ok && !(before !== undefined && options.before && options.before() !== before)) {
    log.warn('刷新远征状态：状态没有变化')
    return { ok: false, reason: refreshed.reason || '进出撃后状态没有刷新' }
  }
  log.info(`状态已刷新${refreshed.changed && refreshed.changed.length ? `（${refreshed.changed.join('、')}）` : ''}`)

  // Give the report a moment to appear before tapping: it is drawn a beat after the
  // state flips, and tapping an empty screen does nothing.
  await pacing.pause(1500)
  return dismissResultScreens(options)
}

/**
 * Wait until poi's fleet data stops reporting an expired expedition as sailing.
 *
 * @param {Array<{id: number, state: number}>} before snapshot taken before the visit
 */
async function waitForDeckRefresh(before, timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const changed = []
    for (const entry of before) {
      const deck = (poi.getFleets() || []).find(f => Number(f.api_id) === entry.id)
      const state = deck && deck.api_mission ? Number(deck.api_mission[0]) : 0
      if (state !== entry.state) changed.push(`第${entry.id}舰队 ${entry.state}→${state}`)
    }
    if (changed.length) return { ok: true, changed }
    await sleep(400)
  }
  return { ok: false, changed: [] }
}

/**
 * Dismiss the expedition-results screens.
 *
 * A returning fleet plays a report first, and that report is walked through with taps on
 * its own advance area.  Every tap is conditioned on the overlay being *verified* up:
 * tapping past it lands on the bare port and opens whatever is under the cursor, which
 * is how the flow used to wander into other screens after a fleet came home.
 */
async function dismissResultScreens(options = {}) {
  let taps = 0
  let misses = 0
  // The receipt and the reward page are separate. Animation can consume early
  // presses, and several fleets may return together. Never advance a bare 次.
  for (let poll = 0; poll < 20 && taps < 12; poll++) {
    const page = await resultScreenShowing().catch(() => null)
    if (page?.reward) {
      misses = 0
      if (!page.next) {
        await pacing.pause(450)
        continue
      }
      await bridge.clickGameDirect(1145, 665, {
        source: '远征奖励页「次」', manual: Boolean(options.manual), force: true, jitter: 0,
      })
      await bridge.hoverAway().catch(() => {})
    } else {
      const home = await portIsShowing().catch(() => false)
      if (home && (taps || options.verifiedOnly || !(poi.getFleets() || []).some(d => poi.fleetMission(d).state === 2))) {
        reportReceivedAt = 0
        return { ok: true, via: 'report taps', taps }
      }
      const freshReport = !options.verifiedOnly && taps < 4 && reportReceivedAt > 0 &&
        Date.now() - reportReceivedAt < 18000 && apiScreen().screen === 'port'
      if (!page?.ok && !home && !freshReport) {
        // During a transition wait for the next recognizable screen. A stale
        // port packet alone must never trigger presses on another menu.
        if (++misses >= 5) break
        await pacing.pause(500)
        continue
      }
      misses = 0
      const cleared = await tapPortBlank({ source: home ? '打开待领远征报告' : '翻过远征结果页', manual: options.manual })
      if (!cleared.tapped) break
    }
    taps++
    await pacing.pause(1600)
  }
  if (await portIsShowing().catch(() => false)) return { ok: true, via: 'report taps', taps }
  const reason = `远征报告翻页 ${taps} 次后仍未确认母港`
  log.warn(reason)
  return { ok: false, taps, reason, reportPending: true }
}

// In 1200x720 game coordinates the bonus and item panels have two separate
// white rules and teal headings. The left profile rule is a third independent
// landmark. Neither the portrait, rewards nor fleet text are stable.
function rewardPanel(frame) {
  if (frame?.width !== 1200 || frame.height !== 720 || !frame.data) return null
  const data = frame.data
  function rule(x, top, bottom) {
    for (let dx = -4; dx <= 4; dx++) {
      let light = 0
      for (let y = top; y < bottom; y += 2) {
        const i = (y * frame.width + x + dx) * 4
        if (data[i] > 175 && data[i + 1] > 175 && data[i + 2] > 175) light++
      }
      if (light > (bottom - top) * 0.4) return true
    }
    return false
  }
  function teal(x, y, w, h) {
    let count = 0
    for (let j = y; j < y + h; j++) {
      for (let i = (j * frame.width + x) * 4, end = i + w * 4; i < end; i += 4) {
        if (data[i + 1] > 100 && data[i + 2] > 100 && Math.min(data[i + 1], data[i + 2]) - data[i] > 45) count++
      }
    }
    return count
  }
  if (!rule(88, 118, 252) || !rule(592, 120, 445) || !rule(592, 508, 674) ||
      teal(606, 117, 178, 42) < 180 || teal(606, 506, 168, 42) < 180) return null
  const next = teal(1100, 620, 90, 90) > 1600 && teal(1120, 642, 50, 46) > 550
  return { ok: true, reward: true, next, score: 1 }
}

/**
 * Is the expedition result page on screen?
 *
 * Decided by template, because the page gives no other evidence: no API event marks it, and the fleet's
 * mission state has already become 0 by the time it is displayed.  Everything else in this module can
 * lean on data; this one cannot.
 *
 * A single local match at a fixed position, so it costs one capture and one correlation — cheap enough
 * to call between steps.
 *
 * @returns {Promise<{ok: boolean, score: number}>}
 */
async function resultScreenShowing() {
  let frame = null
  try {
    frame = await uiAnchors.grabFrame(bridge)
  } catch (err) {
    // a failed capture is not a "no": the caller treats a throw as unknown, not as absence
    throw err
  }
  if (!frame) return { ok: false, score: 0 }

  const reward = rewardPanel(frame)
  if (reward) return reward
  const patch = loadResultPanel()
  if (!patch) return { ok: false, score: 0 }

  // both sides go through toGray: the correlation indexes a single-channel buffer, and handing it RGBA
  // data reads every fourth byte — which scored a perfect match at 0.32 before this was fixed
  const gray = visionMatch.toGray(frame)
  const prepared = visionMatch.prepare(visionMatch.toGray(patch))
  const score = visionMatch.scoreAt(gray, prepared, RESULT_PANEL.gx, RESULT_PANEL.gy)
  return { ok: score >= RESULT_SCORE, score }
}

/** The result-panel template, decoded once. */
let resultPanelPatch = null
function loadResultPanel() {
  if (resultPanelPatch) return resultPanelPatch
  try {
    const file = path.join(__dirname, '..', 'assets', 'templates', 'expedition-result.png')
    resultPanelPatch = visionPng.decode(fs.readFileSync(file))
  } catch (err) {
    log.warn(`读取远征结果页模板失败：${err && err.message}`)
    resultPanelPatch = null
  }
  return resultPanelPatch
}

async function portIsShowing() {
  // The login screen first.  Its artwork resembles the port closely enough that the 出撃 template can
  // match on it, and `apiScreen()` may still hold "port" from before a client reload — measured, the flow
  // pressed 母港 six times into the login screen, reported "没能确认回到母港" twice, and then failed the
  // task with "打开任务界面前没能确认在母港" while the game had not even been entered.
  if (await gameNotStarted()) return false

  const screen = (apiScreen() || {}).screen

  // The client's word is not enough on its own.  `apiScreen()` still reports "port" while the expedition
  // result page covers the screen — the report has already been collected as far as the data is
  // concerned, but the artwork is still drawn over everything.  Measured: `portIsShowing()` returned true
  // there, and three presses of 任務 went into the result page without opening anything.
  //
  // So the 出撃 button has to be visible for the answer to be yes.  It is drawn only on the port, and a
  // covering overlay is exactly what hides it.
  if (!uiAnchors.ready(REQUIRED.portSortie)) {
    // no template captured: fall back to the client's word, the only other evidence there is
    return screen === 'port'
  }

  await bridge.hoverAway().catch(() => {})
  const hit = await uiAnchors
    .verify(bridge, REQUIRED.portSortie, { local: true })
    .catch(() => ({ ok: false }))
  if (hit.ok) return true

  // A just-drawn port may not have painted its bottom bar yet.  One retry covers that; beyond it the
  // button really is missing.
  await pacing.pause(500)
  const again = await uiAnchors
    .verify(bridge, REQUIRED.portSortie, { local: true })
    .catch(() => ({ ok: false }))
  return Boolean(again.ok)
}

/**
 * Is the full-screen report page covering the game?
 *
 * The report appears in two stages: first a small bubble in the port's corner — the
 * port's bottom bar is still fully drawn and usable — and then, after one tap, a
 * full-screen page with no bottom bar at all.
 *
 * So the discriminator is simply whether the 出撃 button is on screen: present means
 * "port (bubble stage or already back)", absent means "the full-screen page is up".
 * Tapping during the bubble stage is what used to throw the flow into random screens.
 */
/**
 * Is an expedition report overlay covering the port?
 *
 * The test is "the 出撃 button is not on screen", which is right for the two states that
 * matter — a full-screen report hides it, the port shows it.  But it is *not* evidence of
 * a report on its own.  The login screen, a loading frame and any other sub-screen also
 * fail to show 出撃, and tapping those does something else entirely — right after login
 * this produced six taps that opened the sortie submenu.
 *
 * So a report is only believed when the client has told us it is somewhere it could be:
 * the last API event must be the port (that is the state a returning fleet leaves behind),
 * the login screen is ruled out, and no other anchor matching strongly says "different
 * screen".  Anything else is "unknown", and the caller re-reads instead of tapping.
 */
async function reportOverlayUp() {
  if (!uiAnchors.ready(REQUIRED.portSortie)) return true

  // the login screen shows no 出撃 and is never a report
  if (await gameNotStarted()) return false

  // Screens that have their own API signature are never a report, even though none of
  // them draws 出撃.  The quest screen in particular looks exactly like a covered port by
  // the "no 出撃" test, and tapping it blindly cost three stray clicks per quest action.
  const announced = apiScreen().screen
  if (announced !== 'port') return false

  await bridge.hoverAway().catch(() => {})
  // Look more than once before concluding the port is covered.
  //
  // The 出撃 button is drawn a beat after the screen finishes switching, and the first capture after a
  // navigation can catch it half-painted.  A single look therefore turned "the screen is still
  // settling" into "a report is covering the port", and the recovery then tapped the middle of the
  // screen — measured as four blind taps that pressed whatever sat underneath.  A real report stays
  // missing for as long as it is up, so retrying costs nothing when the answer is yes.
  let hit = { ok: false, score: 0 }
  for (let attempt = 0; attempt < 3; attempt += 1) {
    // eslint-disable-next-line no-await-in-loop
    hit = await uiAnchors
      .verify(bridge, REQUIRED.portSortie, { local: true })
      .catch(() => ({ ok: false, score: 0 }))
    if (hit.ok) return false
    // eslint-disable-next-line no-await-in-loop
    await pacing.pause(700)
  }
  // a report that has already been dismissed leaves the port intact
  await bridge.hoverAway().catch(() => {})

  // A weak score means "some other screen", not "the port is covered by a report".
  // Only a port-shaped screen that is missing the button counts as a report.
  const other = await uiAnchors
    .verify(bridge, REQUIRED.expeditionEntry, { local: true })
    .catch(() => ({ ok: false, score: 0 }))
  // 遠征 matches weakly on several screens; a strong match means an expedition screen
  if (other.ok && Number(other.score || 0) >= 0.9) return false
  return true
}

/**
 * Dismiss anything covering the 母港, so its buttons can be pressed.
 *
 * A returning expedition shows its report a beat *after* \`api_port/port\` arrives, so a caller that has
 * just been told "you are at the port" can still find a report on screen.  Pressing a port button then
 * dismisses the report instead of the button, and the press is silently lost: measured at 03:23, 補給
 * was pressed onto a report and the charge never came, which surfaced much later as a supply failure.
 *
 * Lives here rather than in each caller so there is one place that taps to clear it.
 *
 * @param {{manual?: boolean, tries?: number, knownCovered?: boolean}} [options]
 *   `knownCovered` skips the "is anything there?" question entirely, for the caller that already knows
 *   a press was swallowed by something.
 * @returns {Promise<{taps: number, ok: boolean}>}
 */
async function clearPortOverlays(options = {}) {
  const tries = Number(options.tries) || 4
  // Two callers with different knowledge, so the question "is anything in the way?" is only asked when
  // there is no better evidence.
  //
  //   - `knownCovered` — the caller just watched a press go nowhere.  Something *is* in the way, and
  //     asking a template about it is worse than useless: `reportOverlayUp()` matches one expedition's
  //     artwork, so for any other expedition it answers "nothing there" while the report stands.
  //   - otherwise — press once and see.  With nothing over the port the press lands on the blank
  //     artwork beside the buttons, which the player confirmed is harmless.
  if (!options.knownCovered) {
    const home = await portIsShowing().catch(() => false)
    if (home) {
      const covering = await reportOverlayUp().catch(() => false)
      if (!covering) return { taps: 0, ok: true }
    } else {
      // Not the port — so there is no port overlay here to clear, and REPORT_TAP is not blank
      // artwork on any other screen: on 編成 (900,430) is the roster list, on the sortie menu it
      // is the map list, on 工廠 it is the build-dock column.  The old code read "the port's
      // buttons are not visible" as "a report is covering the port" and tapped four times per
      // call, measured while the 編成 screen was up: it ate the navigation, the 出撃 refresh
      // found nothing, and the cycle died on 「进出撃后状态没有刷新」 with a 60s cooldown.
      //
      // The question is delegated to `portBlankAllowed()` rather than asked of `apiScreen()` alone:
      // a stale announcement (`remodel`, from a ship3/unsetslot refresh that landed on the port)
      // used to skip the clear while the report page was up, and a template-confirmed port or result
      // page is exactly the case that has to be tapped.
      const allowed = await portBlankAllowed().catch(() => ({ ok: false }))
      if (!allowed.ok) return { taps: 0, ok: false, skipped: true, reason: 'not-port' }
    }
    // announced `port` but its buttons are hidden: that *is* a report covering the port.
  }
  let taps = 0
  for (let i = 0; i < tries; i += 1) {
    if ((await resultScreenShowing().catch(() => null))?.ok) {
      const result = await dismissResultScreens({ ...options, verifiedOnly: true })
      return { ...result, taps: taps + result.taps }
    }
    // Tapped without asking a template first, and without waiting for the screen to change.
    //
    // `reportOverlayUp()` matches one expedition's artwork, and the report of a different expedition
    // does not match it — so gating on it meant zero taps while the overlay sat there swallowing every
    // press aimed behind it.  Measured at 22:09 during a farming cycle: the report covered the port,
    // this cleared nothing, the 補給 press dismissed the report instead, the supply screen never opened
    // and the whole cycle failed.
    //
    // What is still asked, every time, is the one question that keeps the press off other screens:
    // is the port what is showing?  `knownCovered` says something is in the way, not that we are home.
    // eslint-disable-next-line no-await-in-loop
    const cleared = await tapPortBlank({
      source: taps === 0 ? '清除母港弹窗' : `清除母港弹窗 ${taps + 1}`,
      manual: Boolean(options.manual),
    })
    if (!cleared.tapped) return { taps, ok: false, skipped: true, reason: cleared.reason }
    taps += 1
    // eslint-disable-next-line no-await-in-loop
    await pacing.pause(1000)

    // Stop early once the port is plainly back: the buttons are the test, not a template of the report.
    // eslint-disable-next-line no-await-in-loop
    const home = await portIsShowing().catch(() => false)
    if (home) break
  }
  if (taps) log.info(`清除了 ${taps} 个母港弹窗`)
  return { taps, ok: true }
}

/**
 * Collect every expedition report that is waiting, before anything else touches the port.
 *
 * While a report is pending the port treats a tap *anywhere* as "collect it", so the next press —
 * whatever it was aimed at — is swallowed.  That is not specific to the quest screen: pressing 出撃,
 * 入渠, 補給 or 編成 has exactly the same problem, and it surfaces later as "the screen did not open"
 * rather than as anything to do with expeditions.
 *
 * Decided from data, not from a screenshot: a fleet whose `api_mission` state is 2 has come home and
 * has not been acknowledged.  The template-based check in `clearPortOverlays` stays as a second net
 * for a report whose data has already moved on, but the state is the reliable signal — a report bubble
 * is a few pixels in a corner, and a screenshot cannot tell "no report" from "report not drawn yet".
 *
 * @param {{manual?: boolean}} [options]
 * @returns {Promise<{ok: boolean, cleared: number}>}
 */
async function clearPendingReports(options = {}) {
  const waiting = (poi.getFleets() || []).filter(deck => {
    const mission = poi.fleetMission(deck)
    return mission && mission.state === 2
  })
  if (!waiting.length) return { ok: true, cleared: 0 }

  log.debug(`有 ${waiting.length} 个远征报告待领取，先收掉`)
  let cleared = 0
  for (const deck of waiting) {
    // eslint-disable-next-line no-await-in-loop
    const result = await recall(Number(deck.api_id), options).catch(() => ({ ok: false }))
    if (result && result.ok) cleared += 1
  }
  // the port redraws after the last report; give it a moment before the caller presses anything
  // eslint-disable-next-line no-await-in-loop
  await pacing.pause(600)
  if (options.portOnly) {
    const pending = (poi.getFleets() || []).some(deck => poi.fleetMission(deck).state === 2)
    return { ok: !pending && await portIsShowing(), cleared }
  }
  return { ok: cleared > 0, cleared }
}

/**
 * Collect a completed expedition.
 *
 * A fleet whose `api_mission` state is 2 has come home but the result has not been
 * acknowledged yet, and the rewards only arrive when the player opens the report.
 * The game's own `api_req_mission/result` is the proof that it worked, so the flow
 * waits for it instead of assuming the click landed.
 */
async function recall(deckId, options = {}) {
  return withFlow('recall', () => recallInner(deckId, options))
}

/**
 * Collect a returned expedition.
 *
 * Two cases, both decided from poi's fleet state — no template matching is needed to
 * know whether a report is waiting:
 *
 *   • state 2 — the fleet is home and its report has not been accepted.  A 報告 button
 *     sits in the port's top-right corner, but tapping *anywhere* accepts it, so one
 *     tap at (900,430) opens the report and a second closes it, two seconds apart.
 *   • state 1 with the timer expired — the client has not noticed yet.  Open 出撃 and
 *     come straight back to 母港 so it refetches the port.
 *
 * The expedition list is not involved in either case.  The old implementation went
 * 出撃 → 遠征 → fleet tab → 報告, which was wrong twice over: the list has no report
 * button, and pressing a fleet tab only reset it.
 */
async function recallInner(deckId, options = {}) {
  // A flow already visiting the port may clear a report, but must not take
  // a detour through sortie or expedition screens if the state changed.
  const entered = options.portOnly ? { ok: await portIsShowing() } : await returnToPort()
  if (!entered.ok) return { ok: false, reason: '回收前没能回到母港' }

  const deck = (poi.getFleets() || []).find(item => Number(item.api_id) === Number(deckId))
  const mission = deck ? poi.fleetMission(deck) : { state: 0, id: 0 }

  if (mission.state === 2) {
    // Three stages, and only the middle one hides the port:
    //
    //   1. port with a report bubble in the corner — 出撃 is visible here
    //   2. full-screen report page            — 出撃 is *not* visible here
    //   3. port again
    //
    // So the first tap opens the report, and two more taps walk it back to the port.
    // The fleet state is used as the final proof, because a screenshot cannot tell
    // stage 1 from stage 3 and the report may already have been accepted by the player.
    // Each tap is gated on what is actually on screen, and the loop stops as soon as the
    // fleet's state says the result was received — the old fixed three-tap sequence kept
    // clicking after the report was gone, and those clicks landed on the port.
    const result = poi.onceResponse(detail => detail.path.endsWith('api_req_mission/result'), 12000)
    result.catch(() => {})

    // Step through the report with the screen as the guide rather than a fixed count of taps.
    //
    // The three stages are: port with a report bubble (出撃 visible) → the report page itself (出撃
    // gone, and this is the page the template now recognises) → port again.  A blind three-tap loop
    // cannot tell which stage it is in, so it kept pressing after the report was gone and those presses
    // landed on whatever the port had underneath.
    let accepted = false
    for (let i = 0; i < 4 && !accepted; i += 1) {
      // finished when the fleet is no longer waiting for its report
      const now = (poi.getFleets() || []).find(item => Number(item.api_id) === Number(deckId))
      if (now && poi.fleetMission(now).state !== 2) {
        accepted = true
        break
      }
      // Press.  The only reason to stop is the fleet state above: while it is still 2 the report has not
      // been collected, and a press anywhere on the port is what collects it.
      //
      // This used to also stop on "on the port and not on the result page" — which is exactly the state
      // while a report is *waiting*: the port shows a bubble, the report page is not up yet, and the flow
      // concluded it was finished without pressing once.  All it did was wait for an API that could never
      // arrive, because nothing had been clicked.  Measured: "没有等到 api_req_mission/result" after
      // seventeen seconds of doing nothing.
      // eslint-disable-next-line no-await-in-loop
      const onResult = await resultScreenShowing().catch(() => ({ ok: false }))
      // The report page is drawn over the port, so `portBlankAllowed()` sees `port` from the API and
      // allows the press — which is exactly the state this loop needs.  On any other screen the press
      // is refused and the loop stops instead of poking a control that happens to sit at (900,430).
      // eslint-disable-next-line no-await-in-loop
      const pressed = await tapPortBlank({
        source: `远征报告 ${i + 1}/4${onResult.ok ? '（结果页）' : ''}`,
      })
      if (!pressed.tapped) break
      // long enough for the report page to arrive and for the state to move after the press; a short
      // pause made the loop press again before the first press had been acted on
      // eslint-disable-next-line no-await-in-loop
      await pacing.pause(2000)
    }

    let response = null
    try {
      response = await result
    } catch (err) {
      log.warn('没有等到 api_req_mission/result')
    }
    const body = (response && response.body) || {}

    // confirm from data first, then make sure the port is really showing
    const settled = await waitForStateChange(deckId, 2, 6000)
    if (settled.ok) {
      // The data says collected, but the result page may still be on screen — and it swallows every press
      // aimed at anything behind it.  `portIsShowing()` cannot tell the two apart: its 出撃 template
      // matches, and `apiScreen()` still says "port".  Measured: three presses of 任務 went into the
      // result page and the quest screen never opened.
      //
      // So the overlay is dismissed explicitly before reporting success.  Tapping the blank spot closes
      // the page and does nothing when it is already gone.
      await dismissResultScreens().catch(() => ({ ok: false }))
      if (await portIsShowing()) {
        log.info(`第 ${deckId} 舰队远征报告已领（${body.api_quest_name || '结果已返回'}）`)
        return { ok: true, via: 'report', result: body }
      }
    }
    if (options.portOnly) return { ok: false, reason: '远征报告尚未处理完毕' }
    const home = await returnToPort()
    if (!home.ok) {
      return {
        ok: false,
        reason: settled.ok ? '报告已领但没能回到母港' : `点击报告后第 ${deckId} 舰队仍是待回收状态`,
        result: body,
      }
    }
    log.info(`第 ${deckId} 舰队远征报告已领（${body.api_quest_name || '结果已返回'}）`)
    return { ok: true, via: 'report', result: body }
  }

  if (options.portOnly) return { ok: true, via: 'already-cleared' }
  // nothing to collect yet: make the client refetch the port
  log.info(`第 ${deckId} 舰队没有待领报告，进出撃刷新状态`)
  const refresh = await refreshExpeditionStateInner()
  return refresh.ok ? { ok: true, via: 'refresh' } : { ok: false, reason: refresh.reason }
}

/**
 * Wait until a deck leaves a given expedition state.
 *
 * Used instead of a screenshot check after accepting a report: the report is drawn on
 * top of a fully visible port, so "can I see the port" is true the whole time and says
 * nothing about whether the report was accepted.
 */
async function waitForStateChange(deckId, fromState, timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs
  let last = fromState
  while (Date.now() < deadline) {
    const deck = (poi.getFleets() || []).find(item => Number(item.api_id) === Number(deckId))
    last = deck ? poi.fleetMission(deck).state : 0
    if (last !== fromState) return { ok: true, state: last }
    await sleep(300)
  }
  return { ok: false, state: last }
}


/** Recall is not a server call: the fleet comes back by itself, so nothing to do. */
async function resupply(deckId) {
  return withFlow('resupply', () => resupplyInner(deckId))
}

async function resupplyInner(deckId) {
  if (!uiAnchors.ready('port.supply')) return { ok: false, reason: '缺少校准锚点：port.supply' }
  // 補給 lives on the port; if we are elsewhere, go home with the 「母港」 button
  // (Escape does not work in this client)
  for (let i = 0; i < 5; i += 1) {
    const state = await detectScreen()
    if (state.screen === 'port') break
    if (!uiAnchors.ready('port.home')) return { ok: false, reason: '不在母港，且没有校准「母港」按钮' }
    await uiAnchors.click(bridge, 'port.home', { verify: false }).catch(() => {})
    await pacing.pause(900)
  }
  const supply = await waitFor('port.supply')
  if (!supply.ok) return { ok: false, reason: '找不到「補給」按钮' }
  await uiAnchors.click(bridge, 'port.supply', { verify: false })
  await settle(800)
  return { ok: true }
}

module.exports = {
  waitForFleetScreen,
  dispatch,
  dispatchAll,
  resupply,
  recall,
  detectScreen,
  goToExpeditionList,
  actionFor,
  waitFor,
  waitForPort,
  dismissResultScreens,
  reportOverlayUp,
  clearPortOverlays,
  clearPendingReports,
  portIsShowing,
  resultScreenShowing,
  rewardPanel,
  returnToPort,
  hasSidebarHome,
  sidebarHomeShowing,
  waitForVisiblePort,
  isBusy,
  settleAtPort,
  finishAtPort,
  clickGameStart,
  gameNotStarted,
  LOGIN_START,
  refreshExpeditionState,
  sawPortRecently,
  forgetScreen,
  apiScreen,
  tapPortBlank,
  portBlankAllowed,
  blankTapDecision,
  REPORT_TAP,
  pressStep,
  WAIT_MS,
  readiness,
  REQUIRED,
  fleetAnchor,
  missionAnchor: uiAnchors.missionAnchor,
}

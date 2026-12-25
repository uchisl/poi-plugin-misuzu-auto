'use strict'

/**
 * Remote sorties.
 *
 * The shape of a run is fixed by the client: 母港 → 出撃 → 海域 → 決定 → 艦隊 → 出撃 → 陣型
 * → battle → 戦闘結果 → 進撃/撤退 → 母港.  What varies is how many taps each screen needs:
 * the battle-result sequence is longer when a ship drops, and a compass animation has to be
 * cleared before the next step.  So nothing here counts taps.  Each wait watches for the
 * thing it is actually waiting for:
 *
 *   - an API response (`api_req_map/start`, `api_req_sortie/battle`, …), which is the
 *     client's own announcement that a step happened;
 *   - or, where the client sends nothing, a change in what is on screen.
 *
 * The 大破 rule is enforced in `sortie-plan` before every advance, and this module refuses
 * to press 進撃 when it says retreat.  Resource farming is the one explicit exception: it may
 * opt into `allowTaihaAdvance`, and then the appearance of the formation screen after 進撃 is
 * treated as proof that the run went into a real battle and the client is reloaded at once.
 */

const poi = require('./poi')
const bridge = require('./bridge')
const uiAnchors = require('./ui-anchors')
const pacing = require('./pacing')
const domain = require('./domain')
const guard = require('./guard')
const { log } = require('./log')
const { sleep } = require('./util')
const sortieUi = require('./sortie-ui')
const sortiePlan = require('./sortie-plan')
const battleDamage = require('./battle-damage')
const { resultNextShowing, RESULT_NEXT_AT } = require('./result-next')
const choiceScreen = require('./choice-screen')
const { compassShowing, compassTap } = require('./compass-screen')
const branchPoint = require('./branch-point')
const { nodePopupShowing, nodePopupTap } = require('./node-popup')
const nightScreen = require('./night-screen')
const sortieScreen = require('./sortie-screen')
const sortieAreas = require('./data/sortie-areas')
const dropWatch = require('./drop-watch')
const bossWatch = require('./boss-watch')
const smokeScreen = require('./smoke-screen')
const fs = require('fs')
const path = require('path')
const png = require('./vision/png')
const { match } = require('./vision/match')

/**
 * How close the prompt has to match before the formation screen is believed to be up.
 *
 * Measured across 37 saved frames: the three formation screenshots score 1.000 at (414,604)
 * and every other frame scores 0.000.  Anything above a shallow threshold separates them, so
 * this is set high enough that a partially drawn prompt does not count — a half-faded prompt
 * means the screen is still animating, and pressing then loses the press.
 */
const FORMATION_PROMPT_SCORE = 0.8

const FORMATION_PROMPT_FILE = path.join(__dirname, '..', 'assets', 'templates', 'formation-prompt.png')

let formationPromptCache

/**
 * The prompt template, loaded once.
 *
 * Returns `null` when the file is missing, which makes the caller refuse to act rather than
 * fall back to a colour count that is known to misfire.
 */
function formationPrompt() {
  if (formationPromptCache !== undefined) return formationPromptCache
  try {
    if (!fs.existsSync(FORMATION_PROMPT_FILE)) {
      log.warn('阵型提示模板缺失：assets/templates/formation-prompt.png')
      formationPromptCache = null
      return null
    }
    formationPromptCache = png.decode(fs.readFileSync(FORMATION_PROMPT_FILE))
  } catch (err) {
    log.warn(`阵型提示模板读取失败：${err.message}`)
    formationPromptCache = null
  }
  return formationPromptCache
}


/** Guard so two sorties never overlap. */
let busy = false
let preparingAir = false
function isBusy() {
  return busy || preparingAir
}

/**
 * True while a run was started by hand.
 *
 * The master switch governs automatic behaviour; a button the player pressed is an
 * explicit instruction, so its clicks pass through the bridge's `manual` escape.
 */
let manualRun = false

/** Click a fixed game-space point. */
async function tap(point, label) {
  bridge.assertNotStopped()
  if (!point) throw new Error(`坐标未测量：${label}`)
  await bridge.clickGameDirect(point.gx, point.gy, { source: label, force: true, manual: manualRun })
  await bridge.hoverAway().catch(() => {})
  return point
}

/** Paths that mean "the sortie really started". */
const SORTIE_START_PATHS = ['api_req_map/start', 'api_req_map/next']
/** Paths that mean "the fight is over" — the client's own announcement, not the start. */
const RESULT_PATHS = ['api_req_sortie/battleresult', 'api_req_combined_battle/battleresult']
/**
 * Every response path that belongs to a fight.
 *
 * This is the one list; `guard.js` keeps its own copy for the damage check, and the two are
 * asserted to agree by a test, because a path missing from here is silently dropped by the
 * watchers — `battleresult` was missing until it was noticed that the result counter stayed at
 * zero for every battle.
 */
const BATTLE_PATHS = [
  'api_req_sortie/battle',
  'api_req_sortie/ld_airbattle',
  'api_req_sortie/airbattle',
  'api_req_battle_midnight/battle',
  'api_req_battle_midnight/sp_midnight',
  'api_req_combined_battle/battle',
  'api_req_combined_battle/battle_water',
  'api_req_combined_battle/ld_airbattle',
  'api_req_combined_battle/midnight_battle',
  'api_req_combined_battle/sp_midnight',
  'api_req_combined_battle/ec_battle',
  'api_req_combined_battle/ec_midnight_battle',
  'api_req_air_corps/airbattle',
  // The result packets are part of the fight too.  Leaving them out made the result counter
  // read zero for every battle and kept `rememberBattle` from ever being called, so the panel
  // kept showing poi's pre-battle HP.
  'api_req_sortie/battleresult',
  'api_req_combined_battle/battleresult',
]

/** Resolve when one of the given path suffixes arrives, or reject on timeout. */
function waitForResponse(suffixes, timeoutMs) {
  return poi.onceResponse(
    detail => {
      const path = String((detail && detail.path) || '')
      return suffixes.some(suffix => path.endsWith(suffix))
    },
    timeoutMs,
  )
}

/** Would this response be a battle (midnight included)? */
function isBattlePath(path) {
  const p = String(path || '')
  return BATTLE_PATHS.some(suffix => p.endsWith(suffix))
}

/**
 * The fleet's ships as the guard needs them.
 *
 * poi's `info.ships` is only refreshed when the client receives a full port snapshot, so
 * right after a battle it still holds the *pre-battle* HP.  Measured directly: during the
 * result screens it reported 有明 16/16 while the game showed 7/16; only once the fleet was
 * back at the 母港 did the store catch up.  Deciding to advance on that reading would let a
 * 大破 fleet keep going, which is the one mistake that sinks ships.
 *
 * So the battle response is used instead.  `api_fnowhps` carries our ships' HP *after* the
 * fight and `api_fdam` the damage dealt, both indexed in deck order — the same data the
 * 未卜先知 plugin shows while the battle is still playing.
 */
function fleetShips(deckId) {
  const roster = poi.getShips() || {}
  const ids = domain.deckShipIds(deckId)
  // the freshest battle numbers, if a battle has been seen for this fleet
  const latest = lastBattle && lastBattle.deckId === Number(deckId) ? lastBattle : null
  return ids.map((id, index) => {
    const ship = roster[id] || roster[String(id)] || {}
    const master = domain.getDeckShips(deckId).find(item => Number(item.api_id) === Number(id)) || {}
    const maxHp = Number(
      latest && latest.maxHps[index] ? latest.maxHps[index] : ship.api_maxhp || master.api_maxhp,
    ) || 0
    const hp = Number(
      latest && latest.nowHps[index] !== undefined ? latest.nowHps[index] : ship.api_nowhp || master.api_nowhp,
    ) || 0
    return {
      id: Number(id),
      name: master.name || ship.api_name || `#${id}`,
      hp,
      maxHp,
      fromBattle: Boolean(latest),
    }
  })
}

/**
 * The fleet's HP straight from poi's own snapshot, with no battle arithmetic applied.
 *
 * `fleetShips` prefers the numbers worked out from the battle packet, which is the only fresh
 * reading while the fight is animating — but that arithmetic is exactly what can be wrong.  This
 * reader is the independent second opinion: poi's store is the server's own answer, refreshed
 * whenever the client refetches the port.  The two are compared after 進撃 for that reason.
 *
 * @param {number} deckId
 * @returns {Array<{id: number, name: string, hp: number, maxHp: number}>}
 */
function poiFleetShips(deckId) {
  const roster = poi.getShips() || {}
  const ids = domain.deckShipIds(deckId)
  return ids.map(id => {
    const ship = roster[id] || roster[String(id)] || {}
    const master = domain.getDeckShips(deckId).find(item => Number(item.api_id) === Number(id)) || {}
    return {
      id: Number(id),
      name: master.name || ship.api_name || `#${id}`,
      hp: Number(ship.api_nowhp) || 0,
      maxHp: Number(ship.api_maxhp) || Number(master.api_maxhp) || 0,
    }
  })
}

/**
 * The last battle seen, per deck.
 *
 * `api_fnowhps` / `api_fmaxhps` / `api_fdam` are in deck slot order, so they can be zipped
 * with `deckShipIds`.  Only the first fleet of a normal sortie is reported this way; a
 * combined fleet uses the `_combined` variants, which are read when present.
 */
let lastBattle = null

/** Remember the HP a battle response reports. */
function rememberBattle(deckId, body) {
  if (!body) return
  // `api_f_nowhps` is the fleet as the *phase* began, so on its own it is already out of
  // date for a packet that reports shelling.  The damage each phase dealt has to be
  // subtracted; `battle-damage` does that, and it is the only reading available before poi's
  // store catches up (which only happens once the client refetches the port snapshot).
  const computed = battleDamage.fleetHpFromBattle(body)
  if (!computed.ok) return
  lastBattle = {
    deckId: Number(deckId),
    at: Date.now(),
    nowHps: computed.hp,
    maxHps: computed.maxHp,
    damage: computed.taken,
  }
}

/** Forget the remembered battle, so a new sortie starts from live data again. */
function forgetBattle() {
  lastBattle = null
}

/**
 * Which fleet is at sea right now, or `null` when none is.
 *
 * poi keeps no store for this, so it is tracked from the responses — and the response that
 * knows is the *battle* packet, not the map one.  Measured: `api_req_map/start` carries the
 * cell and area but no `api_deck_id`, while `api_req_sortie/battle` does, and its
 * `api_f_nowhps` matches that fleet's HP (a 3rd-fleet sortie reported exactly
 * `[31,18,46,30]`, the 3rd fleet's hulls).
 *
 * The deck id is therefore taken from any battle response, and `api_port/port` — the fleet
 * being home again — clears it.  Until a battle happens the fleet is unknown, which is
 * honest: guessing from the settings would be wrong exactly when a sortie was started by
 * hand with a different fleet.
 */
let sailingDeck = null

/** Start tracking, so the panel can tell a fleet at sea from one in port. */
function installSortieWatcher() {
  if (installSortieWatcher.installed) return
  installSortieWatcher.installed = true
  poi.onResponse(detail => {
    const path = String((detail && detail.path) || '')
    if (!path) return
    const body = (detail && detail.body) || {}
    // battle packets name the fleet that is fighting
    if (isBattlePath(path)) {
      let deck = Number(body.api_deck_id)
      if (!Number.isFinite(deck) || deck <= 0) {
        // No id in this packet: fall back to matching the hulls it reports against each
        // fleet's current HP.  A wrong answer here would show the wrong ships, so it is only
        // used when exactly one fleet matches.
        deck = deckFromHp(body.api_f_nowhps)
      }
      if (deck) {
        sailingDeck = deck
        // Record the HP this packet implies.  Doing it here rather than only inside
        // `settleBattle` means a sortie started by hand still gets accurate numbers: poi's
        // own store is not refreshed until the client refetches the port snapshot, so
        // without this the panel would show pre-battle HP for the whole fight.
        rememberBattle(deck, body)
      }
      return
    }
    // home again: whatever was sailing has returned
    if (path.endsWith('api_port/port')) {
      sailingDeck = null
      forgetBattle()
    }
  })
}

/**
 * Which fleet a battle packet's HP list belongs to.
 *
 * `api_f_nowhps` is per-ship HP in deck order, so it is a fingerprint of the fleet that
 * fought.  It is only trusted when a single fleet matches: two fleets with identical HP
 * would be indistinguishable, and picking one of them would be a guess about which ships
 * are in danger.
 *
 * @param {number[]} nowHps
 * @returns {number|null}
 */
function deckFromHp(nowHps) {
  if (!Array.isArray(nowHps) || !nowHps.length) return null
  const roster = poi.getShips() || {}
  const wanted = nowHps.map(Number).join(',')
  const matches = []
  for (const id of [1, 2, 3, 4]) {
    const hulls = domain
      .deckShipIds(id)
      .map(shipId => Number((roster[shipId] || roster[String(shipId)] || {}).api_nowhp) || 0)
      .join(',')
    if (hulls === wanted) matches.push(id)
  }
  return matches.length === 1 ? matches[0] : null
}

/**
 * The fleet the panel should show: the one at sea if a sortie is running, otherwise the
 * fleet the settings name.
 *
 * This matters because the numbers on screen must describe the ships that are actually in
 * danger — while a sortie is under way the 母港 fleet is not the one taking damage.
 *
 * @param {number} [fallback] which fleet to show when nothing is sailing
 */
function displayDeck(fallback) {
  if (sailingDeck) return sailingDeck
  return Number(fallback) || 1
}

/** The fleet currently at sea, or `null`. */
function currentSortieDeck() {
  return sailingDeck
}

/**
 * Tap a spot until the condition says the screen moved on.
 *
 * This is how the battle-result sequence and the compass are handled: the number of taps
 * genuinely varies (a drop adds one, a night battle adds more), so counting is wrong and
 * watching is right.
 *
 * @param {object} point where to tap
 * @param {Function} settled async predicate, true when the screen is where we want it
 * @param {{maxTaps?: number, intervalMs?: number, label?: string}} [options]
 */
async function tapUntil(point, settled, options = {}) {
  const maxTaps = options.maxTaps === undefined ? 12 : options.maxTaps
  const interval = options.intervalMs === undefined ? 1200 : options.intervalMs
  const label = options.label || '空白点击'
  for (let i = 0; i < maxTaps; i += 1) {
    if (await settled()) return { ok: true, taps: i }
    await tap(point, `${label} ${i + 1}/${maxTaps}`)
    await pacing.pause(interval)
  }
  return { ok: (await settled()) ? true : false, taps: maxTaps }
}

/**
 * Is the port showing?
 *
 * Delegated to the expedition flow, which owns the strict 出撃 template that distinguishes
 * the port from the many screens mistaken for it.
 */
async function portIsShowing() {
  const flow = require('./expedition-flow')
  return flow.portIsShowing()
}

/**
 * Start a sortie: 母港 → 海域 → 決定 → 艦隊 → 出撃, and wait for the client to confirm.
 *
 * @param {{mapIndex?: number, fleetId?: number}} options
 * @returns {Promise<{ok: boolean, reason?: string}>}
 */
async function beginSortie(options = {}) {
  const mapIndex = Number(options.mapIndex) || 0
  const fleetId = Number(options.fleetId) || 1

  // Get to the 母港 first.
  //
  // `beginSortie` assumes the client is showing the port, and every coordinate it presses —
  // 出撃, 海域, 決定, 艦隊 — is that screen's.  A caller may have just finished composing a fleet,
  // which leaves the 編成 screen up: pressing the port's 出撃 coordinate there lands on the fleet
  // list, the sortie never starts, and there is no `api_req_map/start` to say why.  So the screen is
  // checked rather than assumed, and navigated back from if needed.
  if (!(await portIsShowing())) {
    const back = await require('./expedition-flow').returnToPort()
    if (!back.ok) {
      return { ok: false, reason: `出击失败：无法回到母港（${back.reason || back.via}）` }
    }
  }

  // A returning expedition shows its report a moment after the port arrives, so being "at the port"
  // does not mean its buttons are reachable.  This is the last gate before a run of presses that would
  // otherwise all land on the report.
  await require('./expedition-flow').clearPortOverlays({ manual: manualRun }).catch(() => {})

  // Every step below confirms the screen it is about to press, instead of trusting a fixed pause.
  //
  // Measured failure this prevents: 出撃 → 海域 → 決定 → 第4艦隊 → 出撃 were all pressed on the
  // *area grid*, because the card had never actually been selected.  The grid looks unchanged when a
  // tap misses it, so nothing in the log noticed, and the run died with "no api_req_map/start".
  const confirm = async (wanted, what) => {
    const hit = await sortieScreen.waitForScreen(wanted, { timeoutMs: 10000 })
    if (!hit.ok) {
      log.warn(`出击中止：${what} 后没有出现「${sortieScreen.SORTIE_SCREENS[wanted].label}」`)
      return { ok: false, reason: hit.reason }
    }
    return { ok: true, at: hit.at }
  }

  // 1) 出撃 from the port, then the 出撃 button of the menu it opens
  await tap(sortieUi.SORTIE_UI.portSortie, '母港「出撃」')
  await pacing.pause(1500)
  await tap(sortieUi.SORTIE_UI.sortie, '出撃菜单「出撃」')

  // 2) the area grid: wait for it to be drawn before touching a card.  The menu itself is announced
  //    by `api_get_member/chart_additional_info`, but the grid is not announced at all beyond
  //    `mapinfo`, so the template is what decides.
  const grid = await confirm('map', '出撃菜单「出撃」')
  if (!grid.ok) return grid

  // 3) switch to the wanted world before touching a map card.
  //
  //    The 海域選択 screen has a row of seven world tabs along the bottom, and the map card grid
  //    below them shows whichever world is selected.  Picking a card without switching world selects
  //    a map of the world that happened to be showing — the run goes somewhere the player never asked
  //    for.  So the tab is pressed first, always, even for world 1: it is also what makes the run
  //    deterministic when the previous sortie left another world selected.
  const world = Number(options.world) || 1
  const tab = sortieAreas.worldTab(world)
  if (!tab) return { ok: false, reason: `没有第 ${world} 海域的切换标签` }
  await tap(tab, `切换到第 ${world} 海域`)
  // the grid repaints when the world changes; wait for it to settle rather than racing the animation
  await pacing.pause(1600)
  const worldReady = await confirm('map', `切换第 ${world} 海域`)
  if (!worldReady.ok) return worldReady

  const map = world + '-' + (mapIndex + 1)
  let orders
  if (options.lbas?.enabled) {
    orders = await require('./lbas-flow').prepare(map, options.lbas, tap, options.current, options.air)
  }

  // 4) map number inside the world.  Later pages exist only where the world has more than four maps,
  //    and world 7 has four and draws no page-turn arrow at all — pressing where it would be lands on
  //    whatever is underneath.
  const spot = sortieUi.mapPoint(mapIndex)
  if (!spot.point) return { ok: false, reason: `没有第 ${mapIndex + 1} 个海域的坐标` }
  if (spot.page > 1) {
    if (!sortieAreas.hasPageTurn(world)) {
      return { ok: false, reason: `第 ${world} 海域只有 ${sortieAreas.MAPS_FIRST_PAGE} 张图，没有第 ${mapIndex + 1} 张` }
    }
    if (sortieUi.SORTIE_UI.mapNextPage) {
      await tap(sortieUi.SORTIE_UI.mapNextPage, '海域翻页')
      await pacing.pause(1800)
    }
  }

  // 5) the area card, then 決定.  Selecting a card is what turns the grid into the 決定 screen; if
  //    the tap misses, the grid stays up and 決定 would be pressed onto nothing.
  await tap(spot.point, `第 ${world}-${mapIndex + 1} 图（第 ${spot.page} 页）`)
  const detail = await confirm('decide', `点选海域 ${world}-${mapIndex + 1}`)
  if (!detail.ok) return detail

  await tap(sortieUi.SORTIE_UI.mapDecide, '「決定」')

  // 5) fleet select, then the fleet tab and the red 出撃 button
  // With LBAS deployed, the normal red start button moves up to fit a status banner.
  if (orders) await require('./lbas-flow').fleetScreen(map)
  else {
    const fleetScreen = await confirm('fleet', '「決定」')
    if (!fleetScreen.ok) return fleetScreen
  }

  const fleet = sortieUi.fleetPoint(fleetId)
  if (!fleet) return { ok: false, reason: `没有第 ${fleetId} 舰队的坐标` }
  await tap(fleet, `第 ${fleetId} 舰队`)
  await pacing.pause(1200)
  const start = orders ? (await require('./lbas-flow').fleetScreen(map, fleetId)).start : sortieUi.SORTIE_UI.start

  // 6) the client answers `api_req_map/start`.  The listener is armed *here*, not at the top of the
  //    function: it used to start 30 s of waiting before the first press, so the whole navigation —
  //    出撃 menu, area grid, card, 決定, fleet tab — had to fit inside those 20 s.  Measured: a run
  //    that took 32 s to reach the red button timed out with "no api_req_map/start" while the sortie
  //    was about to start normally.
  if (options.current && !options.current()) return { ok: false, reason: '设置已变更，已取消出击' }
  const startProof = waitForResponse(SORTIE_START_PATHS, orders ? 90000 : 20000)
  startProof.catch(() => {})
  await tap(start, '「出撃」')
  if (orders) await require('./lbas-flow').dispatch(map, orders, tap)

  // 7) that response is the proof the fleet is at sea
  try {
    await startProof
    log.info(`已出击：${mapIndex + 1} 号海域，第 ${fleetId} 舰队`)
    return { ok: true }
  } catch (_) {
    return { ok: false, reason: '点击「出撃」后没有收到 api_req_map/start' }
  }
}

/**
 * Count near-white pixels in a patch — the signature of a button's text.
 *
 * The sortie screens are drawn on a blue sea where nothing is white, so this is a clean
 * test; it is what distinguishes 進撃 / 撤退 from the battle report drawn over the same
 * area just before it.
 */
function whitePixelsIn(image, cx, cy, half, channel) {
  let count = 0
  for (let dy = -half; dy <= half; dy += 1) {
    for (let dx = -half; dx <= half; dx += 1) {
      const x = cx + dx
      const y = cy + dy
      if (x < 0 || y < 0 || x >= image.width || y >= image.height) continue
      const i = (y * image.width + x) * 4
      if (image.data[i] >= channel && image.data[i + 1] >= channel && image.data[i + 2] >= channel) count += 1
    }
  }
  return count
}

/**
/**
 * Is the 進撃 / 撤退 choice on screen?
 *
 * Delegated to `choice-screen`, which matches both button templates.  Counting bright pixels
 * was tried first and could not tell this screen from the battle report above it, which draws
 * light content in the same rows — the flow then "found" the choice on a report page and
 * pressed 進撃 into a battle that was still finishing.
 *
 * @param {object} [frame] reuse a captured frame instead of taking a new one
 */
async function advanceScreenShowing(frame) {
  return choiceScreen.choiceShowing(frame)
}

/**
 * Is the formation screen showing?
 *
 * Counted from the buttons themselves: they are wide teal rectangles, and nothing else on
 * the sortie screens has that shape and colour.  A fixed wait cannot do this job — the
 * screen appears whenever the client finishes loading the map, and pressing a formation
 * before it exists leaves the run stuck, because that screen has no way back.
 *
 * @returns {Promise<{ok: boolean, white: number}>}
 */
async function formationScreenShowing(frame) {
  const image = frame || (await uiAnchors.grabFrame(bridge).catch(() => null))
  if (!image) return { ok: false, score: 0 }

  // Template match on the prompt that the screen prints.
  //
  // This replaced counting bright pixels, which could not tell the prompt from any other
  // bright area that happened to sit in the same rows: a battle result screen draws light
  // content in those columns, and during the transition into a node a momentary frame was
  // enough to fake it.  The flow then pressed the formation point four seconds after the
  // sortie began, before the screen could exist, and the press was silently lost.
  //
  // Measured over 37 saved screenshots: the three formation frames score 1.000 at (414,604)
  // and every other frame scores 0.000, so the threshold has a very wide margin.
  const template = formationPrompt()
  if (!template) return { ok: false, score: 0, reason: '缺少阵型提示模板' }
  const hits = match(image, template, { threshold: FORMATION_PROMPT_SCORE, maxResults: 1 })
  const score = hits.length ? hits[0].score : 0
  return {
    ok: hits.length > 0,
    score,
    at: hits.length ? { x: hits[0].x, y: hits[0].y } : null,
    // Hand the same frame on: callers that need another pixel reading on this screen (the
    // 拉烟 icon) can reuse it instead of taking a second, possibly mid-animation capture.
    frame: image,
  }
}

/**
 * Wait for the formation screen, then press a formation.
 *
 * The wait is the point: the screen appears a few seconds after 出撃, and pressing too early
 * is unrecoverable — the formation screen has no cancel, so a missed press strands the run.
 *
 * @param {number} formationId 1..5
 * @param {{timeoutMs?: number}} [options]
 */
async function chooseFormation(formationId, options = {}) {
  const point = sortieUi.formationPoint(formationId)
  if (!point) return { ok: false, reason: `没有阵型 ${formationId} 的坐标` }
  const timeoutMs = options.timeoutMs === undefined ? 15000 : options.timeoutMs

  // Wait for the prompt to match, then confirm it is still matching a moment later.
  //
  // A single positive reading is not enough: during the transition into a node a momentary
  // frame once satisfied the earlier colour detector and the flow pressed the formation
  // point four seconds after the sortie began, before the screen could exist — the press was
  // lost and the run looked like it had skipped a node.  Two matching readings with an
  // animation's worth of time between them separates "the screen is up" from "the screen was
  // passing by".
  const deadline = Date.now() + timeoutMs
  let seen = null
  let confirmed = false
  while (Date.now() < deadline && !confirmed) {
    // eslint-disable-next-line no-await-in-loop
    seen = await formationScreenShowing()
    if (seen.ok) {
      // eslint-disable-next-line no-await-in-loop
      await sleep(1200)
      // eslint-disable-next-line no-await-in-loop
      const again = await formationScreenShowing()
      seen = again
      confirmed = again.ok
      if (!confirmed) await sleep(600)
    } else {
      await sleep(600)
    }
  }
  if (!confirmed) {
    return {
      ok: false,
      reason: `没有等到阵型选择界面（提示文字匹配 ${
        seen ? seen.score.toFixed(2) : '0.00'
      }/${FORMATION_PROMPT_SCORE}），未点击`,
    }
  }

  // One more beat after the screen is confirmed stable, so the fade-in has finished.  The
  // confirmation above already waited 1.2s; this covers the rest of the animation.
  await pacing.pause(1500)

  // Press and verify.  The proof that it landed is the formation screen going away: that
  // screen has no other exit, so "still there" means "not pressed" and a retry is right.
  const name = sortieUi.FORMATIONS[formationId] || String(formationId)
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await tap(point, `阵型「${name}」${attempt ? ` 重试 ${attempt + 1}/3` : ''}`)
    await pacing.pause(1800)
    // eslint-disable-next-line no-await-in-loop
    const still = await formationScreenShowing()
    if (!still.ok) return { ok: true, attempts: attempt + 1, score: seen.score }
    // still up: give it another moment before the next press
    await pacing.pause(1200)
  }
  return { ok: false, reason: `点了 3 次「${name}」，阵型界面仍在` }
}

/**
 * Press 拉烟 on the formation screen, unless it is already lit.
 *
 * It has to happen before the formation is chosen: pressing a formation closes this screen, and the
 * button is only offered while it is up.  The click is deliberately a plain fixed coordinate — the
 * button does not move, and the player measured it at (645,520) in the 1200x720 game space.
 *
 * The click is also a toggle.  Pressing an already-lit icon turns smoke off, which is worse than
 * leaving it alone, so the icon's orange glow is read from a screenshot first.  If the frame cannot
 * be captured the old behaviour (click) is kept, because the alternative is to sail without smoke.
 *
 * @param {object} [frame] an already-captured game-space frame, when the caller has one
 */
async function useSmoke(frame) {
  const point = sortieUi.SORTIE_UI.smoke
  if (!point) return { ok: false, reason: '缺少拉烟坐标' }
  const view = frame || (await uiAnchors.grabFrame(bridge).catch(() => null))
  const state = smokeScreen.smokeActive(view, point)
  if (state.active) {
    log.info(`拉烟已经激活（橙黄像素 ${state.count}/${state.threshold}），跳过点击`)
    return { ok: true, action: 'already-active', count: state.count }
  }
  if (state.reason) log.warn(`拉烟状态读取失败（${state.reason}），按未激活处理`)
  await tap({ gx: point.gx, gy: point.gy }, '拉烟')
  // The smoke icon animates on.  A short beat keeps the following formation press from landing in the
  // middle of that animation.
  await pacing.pause(600)
  return { ok: true, action: 'tapped', count: state.count }
}

/**
 * Walk through the battle-result screens until 進撃/撤退 is offered.
 *
 * The result sequence is entered by tapping a harmless spot any number of times; what
 * matters is that the choice screen appears, which is detected by waiting for the client's
 * battle response and then for the screen to settle.
 *
 * @param {number} deckId the fleet that sortied, for the 大破 check
 * @param {{node?: number, policy?: string|object, nodes?: Array}} [options]
 *   `node` — which battle node this is; `policy` — the night-battle rule for it
 * @returns {Promise<{ok: boolean, taiha?: Array, reason?: string}>}
 */
async function settleBattle(deckId, options = {}) {
  // Count what the client actually sent.  Without this, "the flow finished a node" was only
  // ever the detector's opinion: the earlier version pressed 進撃 four seconds after a battle
  // started, the animation was still playing, and the run reported two completed nodes while
  // the fleet had not finished one fight.  Numbers can be checked against the log; opinions
  // cannot.
  const packets = { battle: 0, result: 0 }
  // The victory grade is announced in the result packet, not drawn on the screen.  Keep the last
  // one seen: a combined fleet can send more than one result for a single node, and the final
  // grade is the one the player judges the boss fight by.
  let rank = ''
  // Captured when the result arrives, while the map packet for this cell is still the latest one.
  // Reading it at the end of the result screens would risk seeing the *next* cell's packet.
  let boss = false

  // Watch the battle responses as they arrive, so the HP the guard sees is the HP after
  // *this* fight rather than whatever poi's port snapshot last said.
  const stopWatching = poi.onResponse(detail => {
    const path = String((detail && detail.path) || '')
    if (!isBattlePath(path)) return
    if (RESULT_PATHS.some(suffix => path.endsWith(suffix))) {
      packets.result += 1
      rank = bossWatch.readRank(detail.body) || rank
      boss = bossWatch.bossHere() || boss
    } else packets.battle += 1
    rememberBattle(deckId, detail.body)
  })

  // Wait for the fight to *finish*, not to start.
  //
  // `battleresult` is the client's own "the fight is over" message, so that is what is waited for —
  // not `battle`, which arrives when the fight *starts*, twenty to thirty seconds before the
  // animation ends.
  //
  // The 追撃しない / 夜戦突入 prompt lives in that gap: it is offered after `battle` and before
  // `battleresult`, once per battle node.  So the wait cannot be a plain sleep — the prompt has to
  // be noticed and answered while it is up, or the client sits there until it times out.  Measured:
  // a node that offered it hung for 58 seconds and was then reported as "no battle".
  //
  // Nothing is tapped blind.  The prompt is recognised by its two button templates (which score
  // 0.000 against 進撃/撤退, so the two screens cannot be confused), and the answer comes from
  // `decideNightFight`, which follows the per-node plan and an unset policy means no night battle.
  //
  // 大破 is recorded here for the log but does not decide anything: the night battle is part of the
  // engagement already under way, so it cannot sink a fleet that declining would have saved.  The
  // rule that 大破 must never *advance* is enforced in `decideAfterBattle`, and that one is absolute.
  //
  // The ceiling is generous on purpose: a battle in an event map can run for minutes, and timing
  // out early would abandon a fight that was still going.
  const NIGHT_WAIT_MS = 180000
  const nightDeadline = Date.now() + NIGHT_WAIT_MS
  let sawBattle = false
  let nightDecision = null
  while (Date.now() < nightDeadline) {
    if (packets.result > 0) {
      sawBattle = true
      break
    }
    // eslint-disable-next-line no-await-in-loop
    const nightSeen = await nightScreen.nightShowing()
    if (nightSeen.ok) {
      // Only ask about the night battle while the prompt is actually up, and only once: the game
      // offers it a single time per node.
      const hurt = guard.findTaiha(fleetShips(deckId)).taiha
      // eslint-disable-next-line no-await-in-loop
      const verdict = sortiePlan.decideNightFight({
        policy: options.policy,
        boss: bossWatch.bossHere(),
        // The per-node plan has to travel with the call.  `decideNightFight` reads
        // `policy.nodes || options.nodes`, and `policy` arrives as the string 'perNode', which
        // normalises to `{ mode: 'perNode' }` — no `nodes` on it.  Leaving `options.nodes` out
        // therefore left the plan empty, and every node was declined with "没有第 N 点的设置" no
        // matter what the player had ticked.
        nodes: options.nodes,
        node: Number(options.node) || 1,
        taiha: hurt.length > 0,
      })
      nightDecision = { ...verdict, taiha: hurt.map(ship => `${ship.name} ${ship.hp}/${ship.maxHp}`) }
      // The 大破 line is informational: it says why the fleet will retreat afterwards, not why the
      // night battle was taken or skipped.
      const hurtNote = hurt.length ? `（${hurt.length} 艘大破，夜战后必须撤退）` : ''
      if (verdict.action === 'night') {
        log.info(`夜战提示：${verdict.reason}，选「夜戦突入」${hurtNote}`)
        // eslint-disable-next-line no-await-in-loop
        await nightScreen.enterNightBattle()
      } else {
        log.info(`夜战提示：${verdict.reason}，选「追撃しない」${hurtNote}`)
        // eslint-disable-next-line no-await-in-loop
        await nightScreen.declineNightBattle()
      }
      // give the client a moment; the fight continues (or the report opens) from here
      // eslint-disable-next-line no-await-in-loop
      await pacing.pause(2000)
      continue
    }
    // eslint-disable-next-line no-await-in-loop
    await pacing.pause(1200)
  }
  if (!sawBattle && packets.result > 0) sawBattle = true
  // Nothing may be tapped until the client says the fight is over.
  //
  // `battleresult` is that announcement.  When it never arrives — the fleet was still on the
  // compass, or the node had no battle at all — paging the result screens is meaningless: the
  // earlier version spent fourteen taps on a report page while `packets.result` was 0, hiding
  // the fact that nothing had been fought.  Giving up and reporting it is the honest answer.
  if (!sawBattle) {
    stopWatching()
    return {
      ok: false,
      outcome: 'no-battle',
      packets,
      rank,
      boss,
      reason: `没有收到 battleresult（战斗包 ${packets.battle} 个），未点击结算页`,
      ships: fleetShips(deckId),
      taiha: guard.findTaiha(fleetShips(deckId)).taiha,
    }
  }

  // Walk the result screens until one of two things happens:
  //
  //   - 進撃 / 撤退 is offered, so the sortie continues and a decision is needed;
  //   - the 母港 comes back, which is what happens at a boss node or the end of the map —
  //     there is no choice there, a few taps simply return the fleet home.
  //
  // A drop, a night battle or a flagship cut-in each add a screen, so the number of taps is
  // not predictable; watching for the outcome is what makes it work.
  // Page through the result screens by watching for the advance marker, not by counting taps.
  // `battleresult` means the fight is over.  From there the client needs a few taps to walk
  // through its result screens — a drop adds one, a night battle adds more — so the flow taps
  // the screen and checks after every tap whether the 進撃/撤退 choice has appeared.  Nothing
  // is counted and nothing is assumed: the choice screen is recognised by its two button
  // templates, and the 母港 by its own template.
  let outcome = 'unknown'
  let taps = 0
  const maxTaps = 20
  while (taps <= maxTaps) {
    // `advanceScreenShowing` returns an object, and an object is always truthy. Testing it
    // directly made this loop report "choice" on its very first pass, without a single tap —
    // that is why the run claimed a finished node while the fleet was still on the report
    // screen. `.ok` is the field that says whether the buttons are actually there.
    // eslint-disable-next-line no-await-in-loop
    const choiceSeen = await advanceScreenShowing()
    if (choiceSeen.ok) {
      outcome = 'choice'
      break
    }
    // eslint-disable-next-line no-await-in-loop
    if (await portIsShowing()) {
      outcome = 'port'
      break
    }
    if (taps >= maxTaps) break
    // Tap somewhere harmless.  The result screens accept a tap anywhere; the count is not what
    // matters, because the outcome is read back from the screen after every tap.
    // eslint-disable-next-line no-await-in-loop
    await tap(sortieUi.SORTIE_UI.battleTap, `战斗结果 ${taps + 1}/${maxTaps}`)
    taps += 1
    // eslint-disable-next-line no-await-in-loop
    await pacing.pause(1500)
  }

  stopWatching()
  // `fleetShips` prefers the battle-derived HP, which is the only accurate figure at this
  // point: poi's store still holds the pre-battle numbers until the client refetches.
  const ships = fleetShips(deckId)
  const check = guard.findTaiha(ships)
  return {
    ok: sawBattle,
    outcome,
    packets,
    rank,
    boss,
    reachedChoice: outcome === 'choice',
    taiha: check.taiha,
    ships,
    fromBattle: Boolean(lastBattle && lastBattle.deckId === Number(deckId)),
  }
}
/**
 * Wait until the client is showing the formation screen, is already fighting, or has moved on.
 *
 * The sequence after 進撃 is not fixed, and every variation below was measured:
 *
 *   - the compass (羅針盤) can appear **before the first battle of a map**, not only between nodes.
 *     A run that only expected it after 進撃 sat on a fresh map doing nothing.
 *   - it can appear several times in a row, and the gap between two appearances can be **half a
 *     minute**.  Tapping on a short fixed pause and giving up after three tries reported "the compass
 *     will not advance" on a map that was simply still turning.
 *   - a fleet below a certain size skips the formation screen and drops straight into battle, so
 *     waiting only for the formation burned the whole timeout while the fight was running.
 *   - a node can also pass **without any battle** — a resource node or a mapless dead end — and go
 *     straight back to the compass or to the next decision.
 *
 * So this waits on the client's own signals rather than on a count of taps: a battle packet, the
 * formation screen, or a compass that is still turning.  The compass is tapped once per appearance
 * and then left alone until it disappears, because tapping a dial that is mid-animation does nothing
 * and a rapid retry only fills the log.
 *
 * The deadline is a safety net, not a schedule: two compasses half a minute apart have to fit inside
 * it comfortably.
 *
 * @param {{timeoutMs?: number, handles?: number}} [options]
 *   `handles` caps the number of *appearances* that may be tapped.  It is a runaway guard (a compass
 *   stuck in a loop), not an expectation — the default is high enough not to be hit in normal play.
 * @returns {Promise<{state: 'formation'|'battle'|'timeout', at: number, compassTaps?: number, reason?: string}>}
 */
async function waitForFormationOrBattle(options = {}) {
  const timeoutMs = options.timeoutMs === undefined ? 120000 : options.timeoutMs
  const maxCompassAppearances = options.handles === undefined ? 12 : options.handles
  const deadline = Date.now() + timeoutMs
  let battleStarted = false

  // The client's own announcement that a fight began.  Watching the response is exact, where
  // looking at the screen only guesses.
  const stopWatching = poi.onResponse(detail => {
    const path = String((detail && detail.path) || '')
    if (isBattlePath(path)) battleStarted = true
  })

  // 能動分岐 state for this wait: what was pressed, and whether the "no press configured" line
  // has already been said.  Both live here because a wait is one screen's worth of life.
  const branchHandled = []
  let branchSaidOnce = false
  const branchCfg = options.branch || (((require('./settings').settings.get() || {}).sortie || {}).branch) || {}
  // Continuous-quest plans carry the route brainoff simulated (`tactics.routeChoices`, e.g.
  // `{ A: 'D' }`).  Forward it together with the base map id so the branch point can press the
  // target node icon the plan asks for; manual `sortie.branch` points stay as the fallback.
  const branchMap = options.branchMap || (options.tactics && options.tactics.map) || ''
  const routeChoices = (options.tactics && options.tactics.routeChoices) || options.routeChoices || null
  const branchFcd = options.fcd || poi.getStore('fcd.map')

  let compassTaps = 0
  try {
    while (Date.now() < deadline) {
      if (battleStarted) return { state: 'battle', at: Date.now(), compassTaps }

      // The sortie is over.
      //
      // This badge appears when the run has finished — after 進撃, or after a resource node — and one tap
      // sends the fleet home.  There is no next battle behind it, so waiting for a formation or a compass
      // that will never arrive only burns the deadline and then sends the fleet home anyway.  Measured
      // from the player: "点击之后会回到母港，不会有下一次战斗".
      //
      // Checked before the compass on purpose: the popup covers the dial, so a compass reading taken
      // through it would be a reading of the wrong screen.
      // eslint-disable-next-line no-await-in-loop
      const popup = await nodePopupShowing().catch(() => ({ ok: false, score: 0 }))
      if (popup.ok) {
        log.info('出击已结束，点击弹窗返回母港')
        // eslint-disable-next-line no-await-in-loop
        await tap(nodePopupTap(), '出击结束弹窗')
        return { state: 'finished', at: Date.now(), compassTaps, popupScore: popup.score }
      }

      // eslint-disable-next-line no-await-in-loop
      const form = await formationScreenShowing()
      if (form.ok) return { state: 'formation', at: Date.now(), score: form.score, compassTaps }

      // 能動分岐: the client asked which way to go.
      //
      // Checked before the compass because the two are different screens that must not be
      // confused: a branch point shows direction buttons and is waiting for the player, while the
      // compass is an animation that resolves by being tapped.  Pressing the compass spot on a
      // branch point would agree to nothing and the run would sit there.
      //
      // The press comes from the plan's route (continuous quests: brainoff's routeChoices) or,
      // when the plan names none, from the manual per-cell coordinates in the settings: the
      // client says *that* there is a choice but never which way to take.
      // eslint-disable-next-line no-await-in-loop
      const branch = await branchPoint.chooseDirection({
        tap, cfg: branchCfg, bridge, map: branchMap, routeChoices, fcd: branchFcd,
      })
      if (branch.handled) {
        branchHandled.push({ cell: branch.cell, x: branch.x, y: branch.y })
        // Then wait, and go round again.  The player asked for ten seconds, and for the wait to end
        // on evidence rather than on a timer: the loop re-enters at the top, so it re-checks the
        // battle packet, the finished-node popup, the formation screen and the compass — and if the
        // press did not take, the client offers the branch again and this runs a second time.
        // eslint-disable-next-line no-await-in-loop
        await pacing.pause(branchPoint.RECHECK_MS)
        continue
      }
      // A branch point whose caption has not finished appearing is the normal state for a moment;
      // only a real problem — no press configured — is worth a line, and only once.
      if (branch.reason && !branch.waiting && !branchSaidOnce) {
        branchSaidOnce = true
        log.warn(branch.reason)
      }

      // eslint-disable-next-line no-await-in-loop
      const compass = await compassShowing()
      if (compass.ok) {
        if (compassTaps >= maxCompassAppearances) {
          return { state: 'timeout', at: Date.now(), reason: '罗盘反复出现，仍未推进', compassTaps }
        }
        compassTaps += 1
        // Tap where the ring was actually found, so the click lands on the dial rather than on a
        // remembered coordinate that a different layout may not share.
        const point = compass.at
          ? { gx: Math.round(compass.at.gx), gy: Math.round(compass.at.gy) }
          : compassTap()
        // eslint-disable-next-line no-await-in-loop
        await tap(point, `罗盘 ${compassTaps}`)

        // Wait for the dial to actually leave before looking again.  A fixed pause that is shorter
        // than the animation reads the same dial twice and taps it a second time for nothing; this
        // waits on the observation instead, with a ceiling so a stubborn dial cannot hang the run.
        const goneBy = Date.now() + 20000
        let cleared = false
        while (Date.now() < goneBy) {
          // eslint-disable-next-line no-await-in-loop
          await pacing.pause(700)
          // eslint-disable-next-line no-await-in-loop
          const still = await compassShowing()
          if (!still.ok) { cleared = true; break }
          // the battle may start while the dial spins
          if (battleStarted) break
        }
        if (!cleared && !battleStarted) {
          // A dial that survived 20 s of waiting is not the same appearance any more; loop and let
          // the next reading decide, rather than declaring failure here.
          log.debug(`罗盘 ${compassTaps} 仍未消失，继续观察`)
        }
        continue
      }

      // eslint-disable-next-line no-await-in-loop
      await sleep(600)
    }
    return { state: 'timeout', at: Date.now(), compassTaps }
  } finally {
    stopWatching()
  }
}
/**
 * Wait for one compass appearance.  Does not tap it.
 *
 * @param {number} timeoutMs
 * @param {{watchFormation?: boolean}} [options]
 *   `watchFormation` is the special-sortie guard: after 進撃 a resource run should only ever see
 *   the road to the resource node.  The formation screen means a real battle was entered instead,
 *   so it is reported as a separate terminal state and the caller reloads without touching it.
 * @returns {Promise<{ok: boolean, score?: number, at?: object, reason?: string, action?: string}>}
 */
async function waitForCompassAppearance(timeoutMs, options = {}) {
  const deadline = Date.now() + timeoutMs
  const watchFormation = options.watchFormation === true
  while (Date.now() < deadline) {
    // eslint-disable-next-line no-await-in-loop
    const dial = await compassShowing().catch(() => ({ ok: false, score: 0, at: null }))
    if (dial.ok) return { ok: true, score: dial.score, at: dial.at }
    if (watchFormation) {
      // eslint-disable-next-line no-await-in-loop
      const form = await formationScreenShowing().catch(() => ({ ok: false, score: 0 }))
      if (form.ok) {
        return {
          ok: false,
          action: 'formation',
          score: form.score,
          reason: '进击后出现阵型选择界面',
        }
      }
    }
    // eslint-disable-next-line no-await-in-loop
    await sleep(700)
  }
  return { ok: false, reason: '罗盘没有出现' }
}

/**
 * Turn `tapsBeforeReload` compasses of a farming run, then watch for the next one without turning it.
 *
 * The order matters and the player described it precisely.  On 2-1, 進撃 leads through one compass
 * *before* the resource node and a second one *after* it.  On 2-4 there are two dials on the way and
 * the third one is the signal to reload.  The loot is banked by the time that last dial appears —
 * that is the moment to reload, and turning it instead would start the battle the whole exercise
 * exists to avoid.
 *
 * So: turn the first N dials (they are just the road to the node), leave dial N+1 standing.
 *
 * @param {number} [tapsBeforeReload] how many dials to press before the reload dial; default 1 (2-1)
 * @param {number} [timeoutMs] how long each appearance may take
 * @param {{watchFormation?: boolean}} [options]
 *   `watchFormation` adds the special-sortie escape hatch: if the formation screen shows up before
 *   the reload dial, the run has walked into a real battle and the caller must reload instead.
 * @returns {Promise<{ok: boolean, action?: string, score?: number, reason?: string, dials?: number, tapped?: number}>}
 */
async function waitForFarmCompass(tapsBeforeReload = 1, timeoutMs = 45000, options = {}) {
  const total = Math.max(1, Math.min(9, Number(tapsBeforeReload) || 1))
  const watchFormation = options.watchFormation === true
  const formationFound = (seen, dials, tapped) => ({
    ok: true,
    action: 'formation',
    reason: '进击后出现阵型选择界面',
    score: seen.score,
    dials,
    tapped,
  })
  const formationSeen = async () => {
    if (!watchFormation) return null
    // eslint-disable-next-line no-await-in-loop
    const form = await formationScreenShowing().catch(() => ({ ok: false, score: 0 }))
    return form.ok ? form : null
  }

  for (let i = 1; i <= total; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    const dial = await waitForCompassAppearance(timeoutMs, { watchFormation })
    if (dial.action === 'formation') return formationFound(dial, i - 1, i - 1)
    if (!dial.ok) return { ok: false, reason: `第 ${i} 个罗盘没有出现` }
    const point = dial.at
      ? { gx: Math.round(dial.at.gx), gy: Math.round(dial.at.gy) }
      : compassTap()
    // eslint-disable-next-line no-await-in-loop
    await tap(point, `罗盘 ${i}（资源点之前）`)

    // Wait for the dial to actually leave before looking for the next one, or the same dial is read
    // twice and taken for the next appearance.
    const goneBy = Date.now() + 20000
    while (Date.now() < goneBy) {
      // eslint-disable-next-line no-await-in-loop
      await sleep(700)
      // eslint-disable-next-line no-await-in-loop
      const form = await formationSeen()
      if (form) return formationFound(form, i, i)
      // eslint-disable-next-line no-await-in-loop
      const still = await compassShowing().catch(() => ({ ok: false }))
      if (!still.ok) break
    }

    // A beat before looking for the next dial.  The client animates the move to the next node, and a
    // reading taken in the middle of it finds nothing — the flow would then wait out the whole timeout
    // for a dial that was there a moment later.  Five seconds is longer than the animation, and the
    // loop keeps checking for the formation screen during that beat.
    const settledBy = Date.now() + 5000
    while (Date.now() < settledBy) {
      // eslint-disable-next-line no-await-in-loop
      const form = await formationSeen()
      if (form) return formationFound(form, i, i)
      // eslint-disable-next-line no-await-in-loop
      await sleep(700)
    }
  }

  const reloadDial = await waitForCompassAppearance(timeoutMs, { watchFormation })
  if (reloadDial.action === 'formation') return formationFound(reloadDial, total, total)
  if (!reloadDial.ok) return { ok: false, reason: `第 ${total + 1} 个罗盘没有出现` }
  return { ok: true, score: reloadDial.score, dials: total + 1, tapped: total }
}

/** Backwards-compatible name: 2-1 turns one dial and reloads on the second. */
async function waitForSecondCompass(timeoutMs = 45000) {
  return waitForFarmCompass(1, timeoutMs)
}

/**
 * Play one node to its decision point.
 *
 * The caller has already pressed 進撃 (or the fleet has just sortied).  From here the sequence
 * is: formation if the client asks for one → the fight → the result screens → the 進撃/撤退
 * choice, or the 母港 when the map ends.
 *
 * @param {number} deckId
 * @param {{timeoutMs?: number}} [options]
 * @returns {Promise<object>}
 */
async function playNode(deckId, options = {}) {
  const next = await waitForFormationOrBattle(options)

  // The run ended on a finished-node popup.  There is no battle to settle and no choice to make — the
  // tap has already been sent and the client is on its way home — so this returns right away instead of
  // waiting for a battle result that will never arrive.
  //
  // Shaped like `settleBattle`'s answer, because that is what the caller reads: `outcome`, `packets` and
  // `ships`.  Anything less would throw a few lines later at `battle.packets.battle`.
  if (next.state === 'finished') {
    return {
      outcome: 'port',
      entry: 'finished',
      packets: { battle: 0, result: 0 },
      ships: [],
      at: next.at,
      via: 'finished-node',
    }
  }

  // Resolve after the compass and resource cells, including fleets too small to
  // show a formation prompt. Keep this battle's choice through the night prompt.
  if (options.tactics) {
    const point = branchPoint.position()
    options = require('./quest-tactics').forBattle(
      options, point?.cell, bossWatch.bossHere(), poi.getStore('fcd.map'),
    )
    const rule = options.nodes[(Number(options.node) || 1) - 1]
    const label = rule.letter || '未识别节点 #' + (point?.cell || '?') + '（使用默认策略）'
    log.info('[brainoff] ' + options.tactics.map + ' ' + label + ' · ' +
      sortieUi.FORMATIONS[rule.formation] + (rule.night ? ' · 进夜战' : ' · 不进夜战'))
  }

  if (next.state === 'formation') {
    // Let the fade finish, then confirm it is still there before pressing — a single reading
    // once put the press four seconds after the sortie began, while the screen was still
    // appearing, and it was lost.
    // eslint-disable-next-line no-await-in-loop
    await pacing.pause(1500)
    const again = await formationScreenShowing()
    if (again.ok) {
      // The formation is chosen per node: the first node of a map is usually cleared with 単縦,
      // while a boss node may want something else, so reading it from the plan is what lets one
      // run use different formations at different points.
      const nodeNumber = Number(options.node) || 1
      const formationId = sortiePlan.formationForNode(options, nodeNumber)
      const spot = sortieUi.SORTIE_UI.formations[formationId] || sortieUi.SORTIE_UI.formations[1]
      const name = sortieUi.FORMATIONS[formationId] || `阵型 ${formationId}`
      // 拉烟 is only offered on this screen, so it has to be pressed before the formation closes it.
      if (sortiePlan.smokeForNode(options, nodeNumber)) {
        // eslint-disable-next-line no-await-in-loop
        const smoke = await useSmoke(again.frame)
        if (!smoke.ok) log.warn(`第 ${nodeNumber} 点拉烟失败：${smoke.reason || '未知原因'}，继续选择阵型`)
      }
      // eslint-disable-next-line no-await-in-loop
      await tap({ gx: spot.gx, gy: spot.gy }, `阵型「${name}」`)
      // eslint-disable-next-line no-await-in-loop
      await pacing.pause(2000)
    }
  }

  // From here the client is fighting (or about to).  `settleBattle` waits for `battleresult`,
  // answering the night-battle prompt on the way, and then pages the result screens until the
  // choice or the 母港 appears.
  // eslint-disable-next-line no-await-in-loop
  const settled = await settleBattle(deckId, options)
  return { ...settled, entry: next.state }
}

function sortieLbas(options, map, sortie) {
  // Continuous quests already planned their own map, so their LBAS config travels with the
  // quest's sortie options rather than the sortie page's selected map.  Resource farming
  // never uses LBAS.
  if (options.questChain) return options.lbas?.enabled ? options.lbas : undefined
  return options.farmStop ? undefined : sortie.lbas?.[map]
}

/**
 * Run a sortie from 母港 to its end, node by node.
 *
 * A 1-1 run is not one battle: it is 出撃 → 陣型 → battle → 進撃 → (compass) → 陣型 → battle
 * → … until the fleet either reaches the end of the map (the client returns it to the 母港,
 * with no 進撃/撤退 offered) or the 大破 guard sends it home.  Each hop is a fresh decision,
 * because the fleet changes with every fight.
 *
 * The loop stops on the first of:
 *   - `port`            the client took the fleet home: end of the map or a boss node
 *   - `retreat`         the player asked for a retreat
 *   - `taiha`           a 大破 was seen — always retreats, never advances (except resource farming)
 *   - `nodeBudget`      a safety cap, so a map that never ends cannot run forever
 *
 * @param {object} options
 *   `{mapIndex, fleetId, formationId, runsWanted, runsDone, nodeBudget, manual,
 *    allowTaihaAdvance, ignoreMorale, smoke, forceFormation, farmStop}`
 * @returns {Promise<object>} what happened, and the fleet's HP at the end
 */
async function runSortie(options = {}) {
  if (isBusy()) return { ok: false, reason: '出击流程已在执行' }
  const sortie = options.sortiePreset || require('./settings').settings.get().sortie || {}
  const world = Number(options.world) || Number(sortie.world) || 1
  const mapIndex = Number(options.mapIndex ?? sortie.mapIndex) || 0
  const map = world + '-' + (mapIndex + 1)
  const lbas = sortieLbas(options, map, sortie)
  const run = { ...options, world, mapIndex, lbas }
  if (!lbas?.enabled) return runPreparedSortie(run)
  if (options.questChain) {
    // The quest chain has already resolved its fleet, equipment and LBAS aircraft, so
    // lbas-auto must not re-plan here; just keep the LBAS snapshot fresh until dispatch.
    const current = require('./lbas-auto').guardQuest(map, lbas, options)
    if (!current()) return { ok: true, action: 'stopped', nodes: 0 }
    run.current = current
    return runPreparedSortie(run)
  }
  if (options.manual && require('./engine').engine.flowBusy) return { ok: false, reason: '已有操作在执行中' }
  preparingAir = true
  try {
    const current = require('./lbas-auto').guard(map, lbas, options)
    if (!current()) return { ok: true, action: 'stopped', nodes: 0 }
    run.current = current
    return lbas.auto
      ? await require('./lbas-auto').run(map, lbas, run, runPreparedSortie)
      : await runPreparedSortie(run)
  } catch (err) {
    return { ok: false, reason: err.message, nodes: 0 }
  } finally {
    preparingAir = false
  }
}

async function runPreparedSortie(options) {
  const cfg = require('./settings').settings.get()
  const live = options.sortiePreset ? { ...cfg, sortie: options.sortiePreset } : cfg
  if (!live.master && !options.manual) return { ok: false, reason: '总开关已关闭，未执行' }
  if (!sortieUi.ready()) {
    return { ok: false, reason: `出击坐标未测量完：缺少 ${sortieUi.missing().join('、')}` }
  }

  // `let`, because fleet rotation may move to another deck before the run begins.
  let deckId = Number(options.fleetId) || 1
  const guardOn = options.questChain || options.lbas?.enabled || (live.safety || {}).guardTaiha !== false
  // Resource farming is the only caller allowed to say this.  It still sails the first node of the
  // map; what it skips is the ordinary "大破 means retreat at the 進撃/撤退 prompt" rule, because the
  // reward is on the road after that prompt rather than in the next battle.
  const allowTaihaAdvance = options.allowTaihaAdvance === true

  // Read the run plan from the settings when a caller does not supply it.
  //
  // The night policy in particular has to survive every path into this function.  It was silently lost
  // on the engine's path, and the symptom was "未设置夜战策略" on a run whose nodes were all ticked —
  // the setting existed and worked, it just never arrived.  Defaulting here means a caller that forgets
  // gets the player's configuration rather than a silent "no".
  const sortieCfg = live.sortie || {}
  const { world, mapIndex, lbas } = options
  // The morale floor is the player's setting, and a caller that does not carry it must not
  // silently lose it: rotation used to pass `options.condFloor` straight through, so a flow that
  // never supplied one judged every fleet as fit to sail.  The one deliberate exception is the
  // resource farming flow, which may sail at any morale and says so with `ignoreMorale`.
  const ignoreMorale = options.ignoreMorale === true
  const condFloor = ignoreMorale
    ? 0
    : options.condFloor === undefined
      ? Number(sortieCfg.moraleMin) || 0
      : Number(options.condFloor) || 0
  const runNodes = options.nodes || sortieCfg.nodes
  const runPolicy = options.policy || 'perNode'

  // Arm the drop watcher before the first click.  The names come from the settings so the panel's
  // input is the only place to configure them, and a run started by the engine picks them up too.
  // Called every run rather than once at load, so editing the field takes effect on the next run
  // without a restart.
  const wantedNames = options.dropTargets !== undefined ? options.dropTargets : (live.sortie || {}).dropTargets
  dropWatch.install()
  dropWatch.setTargets(wantedNames || '')
  dropWatch.clearHit()

  // Listen for the map packets that say which cell is the boss, and start this run with no cell
  // remembered — a stale flag from the previous run would make a 道中 fight count as a boss.
  bossWatch.install()
  bossWatch.resetPosition()

  // Arm the Boss stop rule for this run.  The setting is re-read every time so editing it in the
  // panel takes effect on the next sortie without a reload; a caller may override it explicitly.
  // Progress lives in `boss-watch`, so several runs can add up towards the player's target.
  const bossState = bossWatch.configure(
    options.bossStop !== undefined ? options.bossStop : sortieCfg.bossStop,
  )
  if (bossState.rank !== 'off') {
    log.info(`Boss 停止条件：${bossState.label} × ${bossState.count}（已达成 ${bossState.hits}）`)
  }

  // A map is at most a handful of nodes; the cap exists so a mis-detected screen cannot make
  // the loop click forever.
  const nodeBudget = Number(options.nodeBudget) || sortiePlan.MAX_BATTLE_NODES

  // 1) Pick the fleet that will sail.
  //
  //    With rotation on, this is a search: each fleet in the player's order is rebuilt from its preset,
  //    repaired (buckets included) and then judged for morale — in that order, because repairing is what
  //    makes a fleet legal, and the player was explicit that a bucket should be spent before a fleet is
  //    ruled out.  The first fleet that passes is the one that goes.
  //
  //    With rotation off this is the one fleet the settings name, checked exactly as it always was.  The
  //    old order is kept there too: roster room and repairs come *first*, before the "may this fleet
  //    sail" test.  Getting that backwards once meant a fleet with a ship in 大破 was refused outright
  //    and the repairs that would have fixed it were never reached.
  const rotation = require('./fleet-rotation')
  // A single entry still counts when it carries a preset: that entry is what rebuilds the
  // fleet, so it has to go through the rotation path rather than the plain one-fleet path.
  const rotationEntries = rotation.rotationEntries(sortieCfg)
  const readBucketPolicy = options.manual || options.farmStop ? undefined : require('./preflight').readBucketPolicy
  const rotationOn = !options.questChain && !options.air && (rotationEntries.length > 1 || (rotationEntries.length === 1 && Boolean(rotationEntries[0].preset)))
  if (rotationOn) {
    const picked = await rotation.pickFleet(sortieCfg, {
      readBucketPolicy,
      manual: Boolean(options.manual),
      repair: options.repair !== false,
      thresholdPercent:
        options.repairBelow === undefined ? Number(sortieCfg.repairBelow) : Number(options.repairBelow),
      useBucket:
        options.useBucket === undefined ? sortieCfg.useBucket !== false : options.useBucket !== false,
      bucketRepairMinutes:
        options.bucketRepairMinutes === undefined
          ? Number(sortieCfg.bucketRepairMinutes) || 0
          : Number(options.bucketRepairMinutes) || 0,
      minFreeSlots:
        options.minFreeSlots === undefined ? Number(sortieCfg.minFreeSlots) : Number(options.minFreeSlots),
      condFloor,
      runsDone: options.runsDone,
      runsWanted: options.runsWanted,
    })
    if (!picked.ok) {
      log.info(`不出击：${picked.reason}`)
      return { ok: true, action: 'skip', reason: picked.reason, nodes: 0, tried: picked.tried }
    }
    deckId = picked.deckId
  } else {
    const preflight = require('./preflight')
    const ready = await preflight.beforeSortie(deckId, {
      readBucketPolicy,
      manual: Boolean(options.manual),
      repair: options.repair !== false,
      // a percentage from the settings; `preflight` converts it to the fraction its threshold uses
      thresholdPercent:
        options.repairBelow === undefined ? Number(sortieCfg.repairBelow) : Number(options.repairBelow),
      // per-ship thresholds (percent by ship id) from the settings; override the fleet value above
      repairPerShip: options.repairPerShip === undefined ? sortieCfg.repairPerShip : options.repairPerShip,
      // instant repair or wait: the player's call, because buckets are a finite resource
      useBucket: options.useBucket === undefined ? sortieCfg.useBucket !== false : options.useBucket !== false,
      // optional time bar: long repairs get a bucket, short ones wait (省桶). 0/absent = old behaviour.
      bucketRepairMinutes:
        options.bucketRepairMinutes === undefined
          ? Number(sortieCfg.bucketRepairMinutes) || 0
          : Number(options.bucketRepairMinutes) || 0,
      // 0 from the settings means "do not refuse for a full roster"
      minFree: options.minFreeSlots === undefined ? Number(sortieCfg.minFreeSlots) : Number(options.minFreeSlots),
    })
    if (!ready.ok) {
      return { ok: false, action: ready.action, reason: ready.reason, nodes: 0 }
    }

    if (options.afterRepair) {
      const equipped = await options.afterRepair()
      if (!equipped.ok || equipped.home?.ok === false) {
        return { ok: false, action: 'equip-failed', reason: equipped.reason || '换装后未确认回港', nodes: 0 }
      }
    }

    // 2) never leave port with a hurt fleet — re-read after the repairs above
    //
    // Two different numbers, and they used to be confused: `minCond` is the fleet's *worst morale right
    // now*, and `condFloor` is the limit the player set.  Passing the setting in as `minCond` made the
    // check compare 40 against 49 and refuse every fleet; reading morale only from `fleetShips` was no
    // better, because that function is built for the battle-damage check and does not carry morale at all.
    // So the reading comes from the one fleet reader that does carry it.
    const moraleShips = require('./sparkle-flow').fleetShips(deckId)
    const currentMinCond = moraleShips.length
      ? Math.min(...moraleShips.map(ship => Number(ship.cond) || 0))
      : 0

    // A ship in a dock is mid-repair: poi's snapshot still holds its pre-repair HP, which reads as 大破.
    // Judging on that number declined a fleet that was already being mended, and did it every few seconds
    // for the whole length of the repair.  The 大破 rule itself is untouched — a ship that is *not* in a
    // dock and is still at 大破 HP still stops the sortie.
    const dockedNow = new Set(
      (require('./poi').getDockStatus() || []).map(dock => Number(dock.shipId)).filter(Boolean),
    )
    const before = sortiePlan.decideBeforeSortie({
      // read again after the repair above, minus the ships the docks are already mending
      ships: fleetShips(deckId).filter(ship => !dockedNow.has(Number(ship.id))),
      minCond: currentMinCond,
      condFloor,
      runsDone: options.runsDone,
      runsWanted: options.runsWanted,
    })
    if (before.action !== 'sortie') {
      log.info(`不出击：${before.reason}`)
      return { ok: true, action: before.action, reason: before.reason, nodes: 0 }
    }
  }

  busy = true
  manualRun = Boolean(options.manual)
  forgetBattle()
  const trail = []
  try {
    // Top the fleet up before it leaves.  Anything below full counts: a ship one percent short
    // sails with one percent less fuel, and that drift over a session is what turns into an
    // unexplained retreat.  Read from the client, so this is a real check rather than a guess - and
    // when the fleet is already full it costs nothing.
    //
    // Required lazily on purpose: `resupply-flow` uses this module for `portIsShowing`, so a
    // top-of-file require in both directions would leave one of them holding a half-built export.
    const autoResupply = (live.sortie || {}).autoResupply !== false
    const supplied = autoResupply
      ? await require('./resupply-flow').ensureSupplied(deckId, { manual: Boolean(options.manual) })
      : { ok: true, action: 'skipped' }
    if (!supplied.ok) {
      return { ok: false, reason: `补给失败：${supplied.reason}`, nodes: 0 }
    }

    // Watch the map packets from here on, so a branch point is known from the moment the fleet
    // arrives rather than only after a prompt has been missed.  `reset` first: the previous run's
    // cell must not be mistaken for this one's.
    branchPoint.subscribe()
    branchPoint.reset()
    // Base map id ("4-5") for 能動分岐 coordinates, also when the tactics map carries a phase
    // suffix ("5-6-2").
    const branchMap = options.branchMap || (Number.isFinite(Number(world)) && Number.isFinite(Number(mapIndex))
      ? world + '-' + (Number(mapIndex) + 1) : '')

    if (options.current && !options.current()) return { ok: true, action: 'stopped', nodes: 0 }
    const begun = await beginSortie({
      mapIndex, world, lbas, air: options.air, current: options.current,
      fleetId: deckId,
    })
    if (!begun.ok) return { ok: false, reason: begun.reason, nodes: 0 }

    for (let node = 1; node <= nodeBudget; node += 1) {
      // 2) the node itself: formation if the client asks for one, the fight, the result
      //    screens, then wherever we end up.  `playNode` watches for the formation screen and
      //    for a battle packet at the same time — a small fleet skips the formation screen
      //    entirely, so waiting only for it wasted the timeout and then pressed buttons into a
      //    fight that was already running.
      // The node number matters: the formation and the night-battle answer are both chosen per
      // node, so the loop hands its position in, along with the plan it was given.
      const battle = await playNode(deckId, {
        // Long enough for the compass to appear, be turned, disappear, and appear again: two
        // appearances can be half a minute apart on the maps where the dial keeps coming back.
        timeoutMs: 120000,
        node,
        nodes: runNodes,
        policy: runPolicy,
        tactics: options.tactics,
        branch: options.branch,
        branchMap,
        routeChoices: options.routeChoices,
        // 2-4 forces smoke and both resource maps force 単縦陣 from their own settings; without
        // forwarding these overrides the ordinary per-node plan would quietly win again.
        smoke: options.smoke,
        formation: options.formation,
        forceFormation: options.forceFormation,
      })
      trail.push({
        node,
        entry: battle.entry,
        boss: battle.boss,
        rank: battle.rank,
        outcome: battle.outcome,
        battlePackets: battle.packets.battle,
        resultPackets: battle.packets.result,
        ships: (battle.ships || []).map(s => `${s.name} ${s.hp}/${s.maxHp}`),
      })
      log.info(
        `第 ${node} 点：进入方式 ${battle.entry} · 战斗包 ${battle.packets.battle} 个 · 结算包 ${battle.packets.result} 个 · 结果 ${battle.outcome}`,
      )

      // Boss result.  The client marks the boss cell in the map packet with `api_event_id: 5`;
      // `battle.boss` carries that flag through from the response watcher.  Counting here instead
      // of at 回港 matters: some maps end on an ordinary cell, and a 道中 retreat would otherwise
      // turn the last ordinary fight into a false "boss result".
      let bossResult = null
      if (battle.boss && (battle.packets.result > 0)) {
        bossResult = bossWatch.record({ rank: battle.rank, boss: true })
        if (bossState.rank !== 'off') {
          log.info(
            `Boss 判定：第 ${node} 点 · ${bossResult.rank || '未知评级'}${bossResult.counted ? '' : '（不计入）'} · ` +
              `${bossResult.label} ${bossResult.hits}/${bossResult.count}`,
          )
        }
      }
      if (bossResult && bossResult.satisfied) {
        const reason = `${bossResult.label}达成 ${bossResult.hits}/${bossResult.count} 次`
        log.info(`Boss ${reason}，已停止出击`)
        // A boss fight normally ends the map and the client is already heading home.  If it still
        // offers a choice, retreat properly instead of pressing 進撃 into another node.
        if (battle.outcome === 'choice') {
          await tap(sortieUi.SORTIE_UI.retreat, '「撤退」')
          await pacing.pause(1500)
          await tapUntil(sortieUi.SORTIE_UI.battleTap, portIsShowing, { maxTaps: 10, label: '返回母港' })
        }
        return {
          ok: true,
          action: 'bossStop',
          reason,
          boss: bossResult,
          nodes: node,
          trail,
          ships: battle.ships,
        }
      }

      if (battle.outcome === 'port') {
        log.info(`第 ${node} 点后回到母港，本次出击结束`)
        // Let the port finish appearing before this returns.  The battle report sequence is still
        // animating at the moment the outcome is read, and whatever runs next — the engine's tick, a
        // refresh, a resupply — presses port buttons.  Measured: the refresh pressed 出撃 in the same
        // second as this log line and landed on the still-moving screen.
        await require('./expedition-flow').settleAtPort().catch(() => {})
        return { ok: true, action: 'port', nodes: node, trail, ships: battle.ships }
      }
      if (battle.outcome !== 'choice') {
        return {
          ok: false,
          reason: `第 ${node} 点后既没到选择页也没回母港（${battle.reason || battle.outcome}），已停止`,
          nodes: node,
          trail,
        }
      }

      // 4) the decision — the 大破 guard wins over everything, then a wanted drop ends the run
      //
      // The drop check sits above the ordinary decision but below nothing: a 大破 fleet must retreat
      // anyway, and "stop because the ship we wanted arrived" is the same press with a better reason.
      // Retreating immediately (rather than advancing one more node) is what the player asked for:
      // the target is in the dock, and another node can only cost supplies and repair time.
      const drop = dropWatch.dropHit()
      if (drop) {
        log.info(`第 ${node} 点后撤退：已捞到「${drop.name}」`)
        await tap(sortieUi.SORTIE_UI.retreat, '「撤退」')
        await pacing.pause(1500)
        await tapUntil(sortieUi.SORTIE_UI.battleTap, portIsShowing, { maxTaps: 10, label: '返回母港' })
        dropWatch.clearHit()
        return {
          ok: true,
          action: 'drop',
          reason: `捞到「${drop.name}」`,
          drop,
          nodes: node,
          trail,
          ships: battle.ships,
        }
      }

      // 打完指定场次就撤退.  Checked after the drop (a wanted ship is the better reason to stop)
      // and before the ordinary decision, because this is the player asking for exactly N fights:
      // pressing 進撃 here would spend one more node than they allowed.
      const retreatAfter = options.questChain && !options.sortiePreset ? 0 : Number(sortieCfg.retreatAfterNode) || 0
      if (retreatAfter > 0 && node >= retreatAfter) {
        log.info(`第 ${node} 点后撤退：已打完设定的 ${retreatAfter} 场`)
        await tap(sortieUi.SORTIE_UI.retreat, '「撤退」')
        await pacing.pause(1500)
        await tapUntil(sortieUi.SORTIE_UI.battleTap, portIsShowing, { maxTaps: 10, label: '返回母港' })
        return {
          ok: true,
          action: 'retreat',
          reason: `已打完设定的 ${retreatAfter} 场`,
          nodes: node,
          trail,
          ships: battle.ships,
        }
      }

      const decision = sortiePlan.decideAfterBattle({
        ships: battle.ships || fleetShips(deckId),
        fought: true,
        runsLeft: Infinity,
        // Ordinary sorties keep the absolute rule.  Only the two resource runs opt out, and they
        // pay for it with the formation-screen reload below.
        guardTaiha: guardOn && !allowTaihaAdvance,
      })

      if (decision.action === 'retreat') {
        log.warn(`第 ${node} 点撤退：${decision.reason}`)
        await tap(sortieUi.SORTIE_UI.retreat, '「撤退」')
        await pacing.pause(1500)
        await tapUntil(sortieUi.SORTIE_UI.battleTap, portIsShowing, { maxTaps: 10, label: '返回母港' })
        return { ok: true, action: 'retreat', reason: decision.reason, nodes: node, trail, ships: battle.ships }
      }

      // 5) advance to the next node
      await tap(sortieUi.SORTIE_UI.advance, '「進撃」')
      await pacing.pause(1500)

      // Second line of defence, and the reason it can only ever be a reload.
      //
      // 進撃 has already been pressed: the fleet is on the next node and there is no 撤退 button
      // left to press.  Whatever the next screen is — a compass, a branch, a formation — tapping
      // a retreat coordinate at it does nothing, and a tap that follows could land on 進撃
      // instead, which is the single way a 大破 ship sinks.  The only route home from here that
      // does not involve touching the client is to reload it.
      //
      // So: two readings, either one saying 大破, and the game is reloaded without pressing
      // anything.  The readings are independent on purpose — `fleetShips` is the battle
      // arithmetic, which has already been wrong once (a measured packet left 足柄改 at 15/55
      // when the fleet was at 4/55), and `poiFleetShips` is the server's own snapshot.
      // If the next screen is already the formation screen, that is the same danger made visible:
      // report it explicitly rather than pressing a formation into a 大破 fleet.
      //
      // Resource farming skips this HP check by design — it is the one caller allowed to advance
      // with 大破.  Its own equivalent is the formation watch inside `waitForFarmCompass` below.
      if (guardOn && !allowTaihaAdvance) {
        const computed = fleetShips(deckId)
        const truth = poiFleetShips(deckId)
        const computedCheck = guard.findTaiha(
          computed.map(s => ({ name: s.name, hp: s.hp, maxHp: s.maxHp })),
        )
        const truthCheck = guard.findTaiha(
          truth.map(s => ({ name: s.name, hp: s.hp, maxHp: s.maxHp })),
        )

        if (!computedCheck.ok || (!truthCheck.ok && truth.length)) {
          const found = !computedCheck.ok ? computedCheck : truthCheck
          const names = guard.describe(found.taiha)
          const source = !computedCheck.ok ? '战斗数据' : 'poi'
          // eslint-disable-next-line no-await-in-loop
          const form = await formationScreenShowing().catch(() => ({ ok: false, score: 0 }))
          const where = form.ok ? '进击后检测到阵型选择界面' : '进击后发现大破'
          log.error(
            `${where}（${source}：${names}）—— 已在下一个点无法撤退，不点任何界面，直接重新载入游戏`,
          )
          return {
            ok: true,
            action: 'reload',
            reason: `${where}（${names}），已重新载入游戏收掉本次出击`,
            taiha: found.taiha,
            nodes: node,
            trail,
            ships: !computedCheck.ok ? computed : truth,
            formationScore: form.ok ? form.score : undefined,
          }
        }
      }

      // 進撃 turns the compass.  It is not tapped here: `waitForFormationOrBattle` at the top of
      // the next iteration recognises the dial by its ring template and taps it, which keeps the
      // "did it advance?" decision in one place instead of assuming a fixed pause was enough.
      //
      // The exception is the special-sortie resource flow.  進撃 leads through one compass before the
      // resource node on 2-1 and two on 2-4; the next dial after that is the reload signal.  By then the
      // node's reward is credited, so reloading there keeps the loot and skips the next battle.  The
      // road dials are turned, the last one is left standing, and the run reports `reload` so the caller
      // can restart the client.
      //
      // The player's special rule lives here too: after 進撃 a resource run should never be asked
      // for a formation.  If that screen appears it means the big-damage advance walked into a real
      // battle, so the waiting loop reports it and this reloads at once without touching a button.
      if (options.farmStop) {
        const dial = await waitForFarmCompass(options.farmCompassTaps, options.farmCompassTimeoutMs, {
          watchFormation: true,
        })
        if (dial.action === 'formation') {
          log.error(
            `${options.farmLabel || '特殊出击'}进击后检测到阵型选择界面（匹配 ${dial.score}），` +
              '说明走到了战斗点 —— 不点阵型，直接重新载入游戏',
          )
          return {
            ok: true,
            action: 'reload',
            reason: `${options.farmLabel || '特殊出击'}：进击后检测到阵型选择界面，重新载入游戏`,
            nodes: node,
            trail,
            ships: battle.ships,
            formationScore: dial.score,
          }
        }
        if (dial.ok) {
          log.info(`已过资源点，第 ${dial.dials} 个罗盘出现 —— 不点它，改用重新载入游戏收掉本次出击`)
          return {
            ok: true,
            action: 'reload',
            reason: `${options.farmLabel || '特殊出击'}：资源点后的罗盘出现，重新载入游戏`,
            nodes: node,
            trail,
            ships: battle.ships,
            compassScore: dial.score,
            compassDials: dial.dials,
          }
        }
        // A long wait with no dial means the run is off the expected road — the client is parked on a
        // screen this flow cannot read, or it walked into a fight.  Continuing the ordinary sortie from
        // here used to tap 進撃 / 撤退 at whatever was underneath, which is exactly the state a reload
        // is meant to escape.  The reward may not have been banked, but reloading still takes the fleet
        // home safely and the next cycle starts clean.
        log.warn(`${options.farmLabel || '特殊出击'}等待罗盘超时（${dial.reason || '超时'}），直接重新载入游戏`)
        return {
          ok: true,
          action: 'reload',
          reason: `${options.farmLabel || '特殊出击'}：${dial.reason || '长时间没有检测到罗盘'}，重新载入游戏`,
          nodes: node,
          trail,
          ships: battle.ships,
          compassTimeout: true,
        }
      }
    }

    // Out of budget: the map did not end, so turn the fleet around rather than strand it.
    log.warn(`已走 ${nodeBudget} 个点仍未结束，主动撤退`)
    await tap(sortieUi.SORTIE_UI.retreat, '「撤退」')
    await pacing.pause(1500)
    await tapUntil(sortieUi.SORTIE_UI.battleTap, portIsShowing, { maxTaps: 10, label: '返回母港' })
    return { ok: true, action: 'retreat', reason: `达到 ${nodeBudget} 点上限`, nodes: nodeBudget, trail }
  } finally {
    busy = false
    manualRun = false
  }
}

module.exports = {
  SORTIE_UI: sortieUi.SORTIE_UI,
  FORMATIONS: sortieUi.FORMATIONS,
  isBusy,
  isBattlePath,
  sortieLbas,
  fleetShips,
  poiFleetShips,
  rememberBattle,
  forgetBattle,
  installSortieWatcher,
  currentSortieDeck,
  displayDeck,
  deckFromHp,
  advanceScreenShowing,
  lastBattle: () => lastBattle,
  portIsShowing,
  tapUntil,
  beginSortie,
  formationScreenShowing,
  formationPrompt,
  FORMATION_PROMPT_SCORE,
  chooseFormation,
  useSmoke,
  settleBattle,
  playNode,
  waitForFormationOrBattle,
  waitForCompassAppearance,
  waitForFarmCompass,
  waitForSecondCompass,
  runSortie,
  runOnce: runSortie,
}

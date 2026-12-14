'use strict'

/**
 * Driving the quest screen.
 *
 * The split is deliberate:
 *
 *   - **What to do** comes from data. `api_get_member/questlist` reports every quest with
 *     its number, category, type and state, and `api_req_quest/start` /
 *     `api_req_quest/clearitemget` report the results.  None of that has to be read off
 *     the screen.
 *   - **Where to press** comes from the fixed layout.  A quest row is itself the button,
 *     so pressing row *n* of page *p* acts on whichever quest the client put there.
 *
 * The two are joined by the list order: `api_get_member/questlist` returns the quests in
 * the same order they are drawn, so the *n*-th quest in a tab's list is the *n*-th row.
 * That ordering is verified after the fact — every press is followed by an API call whose
 * body says which quest it applied to, and a mismatch is reported instead of being
 * assumed good.
 */

const poi = require('./poi')
const bridge = require('./bridge')
const uiAnchors = require('./ui-anchors')
const pacing = require('./pacing')
const { log } = require('./log')
const { sleep } = require('./util')
const questData = require('./quest-data')
const questPlan = require('./quest-plan')
const questUi = require('./quest-ui')

/**
 * Guard so quest flows never overlap.
 *
 * Paired with a timestamp, because a bare flag wedges the whole engine when a run stops without
 * reaching its `finally` — a hover that never returns, a promise that never settles.  Measured: the flag
 * stayed set, the engine was refused on every tick with "任务流程已在执行", and nothing happened at all
 * until the plugin was reloaded.  Expedition flows already had this guard (`FLOW_STALE_MS`); this one had
 * only the flag.
 */
let busyUntil = 0
const BUSY_STALE_MS = 180000

function isBusy() {
  return Date.now() < busyUntil
}

function takeLock() {
  busyUntil = Date.now() + BUSY_STALE_MS
}

function releaseLock() {
  busyUntil = 0
}

/** Click a fixed game-space point. */
async function tap(point, label) {
  bridge.assertNotStopped()
  await bridge.clickGameDirect(point.gx, point.gy, { source: label, force: true })
  // Park the cursor: a button left under the pointer animates, and the next screen's
  // template match reads that animation as 'not the screen I expected'.
  await bridge.hoverAway().catch(() => {})
  return point
}

/** The last quest-list response seen, cached so a tab read is not paid twice. */
let lastList = null

/** When the screen was last left, so `screenOpen()` can tell "listed" from "still listed". */
let leftAt = 0

// A questlist update changes the rows, but does not reopen the entry artwork.
let artworkDismissed = false
let selectedTab = null
function resetVisit() {
  artworkDismissed = false
  selectedTab = null
}

/**
 * Is the 任務 screen up right now, with a list we can act on?
 *
 * The list packet is the proof (nothing else announces the screen), and a leave since then
 * invalidates it.  Callers use this to *reuse* an open screen instead of navigating out to the port
 * and back in — the player's complaint: 「为什么一直进任务界面 不能一次性做完再去么」.
 *
 * Deliberately conservative: a screen another flow opened and left reports closed, and the caller
 * pays for a normal visit.
 *
 * @returns {boolean}
 */
async function screenOpen() {
  if (!lastList || !lastList.quests.length || lastList.at <= leftAt) return false
  const flow = require('./expedition-flow')
  if (flow.apiScreen().screen !== 'quest') return false
  if (await flow.sidebarHomeShowing().catch(() => true)) return false
  if (await flow.portIsShowing().catch(() => true)) return false
  return flow.apiScreen().screen === 'quest'
}

/**
 * Remember every quest list the client reports.
 *
 * Installed once, at plugin load.
 *
 * Measured: the client sends the *whole* board in a single packet — 124 quests across all five
 * categories, not one tab at a time — and it only does so when the quest screen is opened.  Installing
 * this at load rather than on the first automation run matters for exactly that reason: the player
 * usually opens the screen long before the engine gets there, and a listener added afterwards misses
 * the packet entirely.  That is what left the plugin holding two quests and announcing that the
 * dailies were all finished.
 *
 * `api_list` is where the row-to-quest mapping comes from: pressing row *n* acts on whatever the
 * client put there, so the list has to be current.
 */
function installQuestWatcher() {
  if (installQuestWatcher.done) return
  installQuestWatcher.done = true
  poi.onResponse(detail => {
    if (!detail || !detail.path) return
    if (detail.path.endsWith('api_port/port')) {
      resetVisit()
      lastList = null
      return
    }
    if (!detail.path.endsWith('api_get_member/questlist')) return
    const body = detail.body || {}
    const list = Array.isArray(body.api_list) ? body.api_list : []
    lastList = {
      at: Date.now(),
      tabId: Number(body.api_tab_id) || 0,
      quests: list.map(item => questData.normalise(item)),
      activeNum: Number(body.api_count) || 0,
    }
    // feed the shared cache too, so the engine's task and the panel see the same list
    questData.remember(list)
  })
}

/**
 * Enter the quest screen and clear the artwork that covers it.
 *
 * The illustration down the right-hand side is drawn on top and eats every click aimed at
 * the list, so nothing works until it is dismissed.  A tap anywhere closes it, over about
 * two seconds; this waits out the animation before returning, so the caller can press a
 * tab or a row straight away.
 *
 * @returns {Promise<{ok: boolean, listed: boolean, reason?: string}>}
 */
async function openQuestScreen() {
  installQuestWatcher()

  // Confirm the port is up before pressing anything.  Measured: a click went out one second after the
  // game finished loading, the port had not drawn, and pressing 任務 did nothing.
  //
  // Retried rather than treated as fatal.  Another flow may hold the client for a moment — measured, the
  // expedition dispatcher was mid-dispatch when the quest task tried to start, and a single
  // `returnToPort` that did not land ended the whole attempt with "没能确认在母港".  A few seconds of
  // waiting gets the port back; failing immediately just burns the task's cooldown.
  let atPort = await require('./sortie-flow').portIsShowing().catch(() => false)
  for (let attempt = 0; attempt < 3 && !atPort; attempt += 1) {
    // eslint-disable-next-line no-await-in-loop
    await require('./expedition-flow').returnToPort(1, { verifiedOnly: true }).catch(() => ({ ok: false }))
    // eslint-disable-next-line no-await-in-loop
    await pacing.pause(1200 + attempt * 800)
    // eslint-disable-next-line no-await-in-loop
    atPort = await require('./sortie-flow').portIsShowing().catch(() => false)
  }
  if (!atPort) return { ok: false, reason: '打开任务界面前没能确认在母港' }

  // Clear any expedition report *before* pressing 任務.
  //
  // This is the whole reason the press used to fail.  While a report is pending the port treats a tap
  // anywhere as "collect it", so pressing 任務 is consumed by the report and the quest screen never
  // opens — no list arrives, and the log said "没有收到任务列表" while the press had in fact been
  // swallowed.  The pending state is knowable from data (a fleet whose mission state is 2), so it is
  // cleared first rather than discovered afterwards.
  const expedition = require('./expedition-flow')
  const pending = (poi.getFleets() || []).filter(deck => poi.fleetMission(deck).state === 2)
  if (pending.length) {
    log.debug(`有 ${pending.length} 个远征报告待领取，先收掉再打开任务界面`)
    for (const deck of pending) {
      // eslint-disable-next-line no-await-in-loop
      await expedition.recall(Number(deck.api_id), { portOnly: true }).catch(() => ({}))
    }
    // eslint-disable-next-line no-await-in-loop
    await pacing.pause(600)
  }

  beginQuestVisit()
  let pressedAt = 0
  for (let attempt = 0; attempt < 3; attempt += 1) {
    // Before pressing again, check whether the previous press in fact worked.  A retry is aimed at the
    // port's 任務 button; with the quest screen already up, that coordinate is the middle of the list.
    if (attempt > 0 && lastList && lastList.at >= pressedAt) {
      if (!(await screenOpen())) return { ok: false, reason: '任务页已切换' }
      await dismissArtworkIfCovering()
      return { ok: true, listed: true }
    }

    const before = Date.now()
    pressedAt = before
    // eslint-disable-next-line no-await-in-loop
    await pacing.pause(attempt === 0 ? 400 : 1200)
    // eslint-disable-next-line no-await-in-loop
    if (lastList && lastList.at >= before) {
      if (!(await screenOpen())) return { ok: false, reason: '任务页已切换' }
      await dismissArtworkIfCovering()
      return { ok: true, listed: true }
    }
    if (!(await expedition.portIsShowing().catch(() => false))) return { ok: false, reason: '母港已切换，未点任务入口' }
    await tap(questUi.QUEST_ENTRY, `母港「任務」 ${attempt + 1}/3`)

    // Wait for the screen to announce itself.  The packet is the proof: a press that was swallowed
    // produces no list, and the difference between "swallowed" and "slow" is what the wait detects.
    // eslint-disable-next-line no-await-in-loop
    const deadline = Date.now() + 5000
    let listed = false
    while (Date.now() < deadline) {
      if (lastList && lastList.at >= before) { listed = true; break }
      // eslint-disable-next-line no-await-in-loop
      await sleep(200)
    }

    if (listed) {
      // The packet proves the screen opened, but not that it has finished drawing.  Measured: a press
      // sent the moment the list arrived was swallowed, because the artwork was still animating in and
      // the tab strip was not yet hit-testable — the category never changed and no further list came.
      //
      // So the order is: list arrives → wait for the screen to settle → dismiss the artwork → wait for
      // that animation → hand back.  Each pause is a fixed one, because this screen reports nothing
      // further that could be waited on: switching tabs sends no packet at all.
      // eslint-disable-next-line no-await-in-loop
      await pacing.pause(questUi.QUEST_SETTLE_MS)
      if (!(await screenOpen())) return { ok: false, reason: '任务页已切换' }
      await dismissArtworkIfCovering()
      return { ok: true, listed: true }
    }

    // No list.  Two possibilities, and they need different answers:
    //   - still at the port, because another report came back during the wait → collect and retry
    //   - on the quest screen but the client stayed quiet → retry the press
    // eslint-disable-next-line no-await-in-loop
    const stillPort = await require('./sortie-flow').portIsShowing().catch(() => false)
    const late = (poi.getFleets() || []).filter(deck => poi.fleetMission(deck).state === 2)
    if (!stillPort) continue
    if (stillPort && late.length) {
      log.debug(`点「任務」被远征报告截走（第 ${attempt + 1} 次），先收报告`)
      for (const deck of late) {
        // eslint-disable-next-line no-await-in-loop
        await expedition.recall(Number(deck.api_id), { portOnly: true }).catch(() => ({}))
      }
    } else {
      // A result page that is still up swallows the press.  Its *data* says the report was collected, so
      // the `late` check above cannot see it — and the screenshot template only recognises the layout it
      // was cut from, which a different expedition's rewards do not match.  Measured: deck 4's report was
      // collected at 08:33:09, the port reported itself as showing, and three presses of 任務 went into
      // the result page without opening anything.
      //
      // Tapping the port's blank spot closes whatever overlay is up and does nothing when there is
      // none — but only *on the port*.  This used to press (900,430) unconditionally, and the caller
      // here is the factory chain: when 任務 did not answer from a 工廠 page, that press landed on
      // the build-dock column instead.  `tapPortBlank` refuses on any screen that is not the port.
      log.debug(`任务界面没有响应（第 ${attempt + 1} 次），先清掉可能挡住的结果页`)
      // eslint-disable-next-line no-await-in-loop
      const cleared = await expedition.tapPortBlank({ source: `清除结果页 ${attempt + 1}/3` })
      if (!cleared.tapped) {
        log.debug(`跳过清除结果页：${cleared.reason}`)
        break
      }
      // eslint-disable-next-line no-await-in-loop
      await pacing.pause(1500)
    }
  }

  return {
    ok: true,
    listed: false,
  }
}

async function refreshQuestList(timeoutMs = 6000) {
  const opened = await openQuestScreen()
  if (!opened.ok) return { ok: false, reason: opened.reason }
  if (opened.listed) {
    return { ok: true, quests: (lastList && lastList.quests) || [], tabId: lastList && lastList.tabId }
  }

  // `openQuestScreen` already waited for the response and retried the dismissal three times, so this
  // branch means the client really did not answer.  Waiting another six seconds here would only delay
  // the same conclusion — and the caller has nothing usable to act on, because the row-to-quest
  // mapping must be current before any row is pressed.
  //
  // An older `lastList` is deliberately not reused: pressing rows against a stale list is how the
  // wrong quest gets accepted, which is worse than stopping.
  void timeoutMs
  return { ok: false, reason: '没有收到任务列表（api_get_member/questlist），可能没点在立绘上或界面没打开' }
}

// Both the port and the factory can open 任務. Neither can reuse an older visit.
function beginQuestVisit() {
  installQuestWatcher()
  resetVisit()
  lastList = null
}

// Return the whole current board without switching categories or resetting the pager.
async function currentBoard(since = 0) {
  if (!(await screenOpen()) || !lastList || lastList.at < since) return null
  return { ok: true, quests: lastList.quests, tabId: lastList.tabId }
}

async function dismissArtworkIfCovering() {
  if (artworkDismissed) return
  await tap(questUi.QUEST_DISMISS_TAP, '关闭任务页立绘')
  await sleep(questUi.QUEST_DISMISS_MS)
  await pacing.pause(questUi.QUEST_SETTLE_MS)
  artworkDismissed = true
}

// A manual tab switch has no API notification. Reuse the tab only while its
// button still looks like it did just after selection, with the cursor parked.
async function tabPatch(entry) {
  const frame = await uiAnchors.grabFrame(bridge).catch(() => null)
  if (!frame) return null
  return require('./vision/png').crop(frame, entry.gx - 52, entry.gy - 15, 104, 30).data
}

function sameButton(before, after) {
  if (!before || !after || before.length !== after.length) return false
  let changed = 0
  for (let i = 0; i < before.length; i += 4) {
    if (Math.abs(before[i] - after[i]) + Math.abs(before[i + 1] - after[i + 1]) +
        Math.abs(before[i + 2] - after[i + 2]) > 75) changed += 1
  }
  return changed < before.length / 4 * 0.06
}

async function readTab(key) {
  const entry = questUi.tab(key)
  if (!entry) return { ok: false, quests: [], reason: `没有「${key}」这个分类` }
  installQuestWatcher()

  if (!(await screenOpen())) return { ok: false, quests: [], reason: '任务页已切换，停止点击' }
  await dismissArtworkIfCovering()
  if (!selectedTab || selectedTab.key !== key || !sameButton(selectedTab.patch, await tabPatch(entry))) {
    if (!(await screenOpen())) return { ok: false, quests: [], reason: '任务页已切换，停止点击' }
    selectedTab = null
    await tap({ gx: entry.gx, gy: entry.gy }, `任务分类「${entry.label}」`)
    await pacing.pause(questUi.QUEST_SETTLE_MS)
    if (!(await screenOpen())) return { ok: false, quests: [], reason: '切换分类时离开了任务页' }
    selectedTab = { key, patch: await tabPatch(entry) }
  }

  /**
   * The tab's own quests, in the order the screen lays them out.
   *
   * The client sends the *whole* board — measured at 124 quests across all five categories — not just
   * the tab that was clicked.  Returning that list whole was the bug behind accepting the wrong quest:
   * a row index taken from 124 entries was pressed against a tab showing six, so the press landed on
   * whatever happened to sit at that offset.  Three of the six daily quests are in the first column of
   * the board and three are at completely different offsets, so the wrong row was less an edge case
   * than the usual outcome.
   *
   * The order within a type is the order the client lists them, which is what the tab shows.
   */
  // `all` and `inProgress` are not type filters: their entry carries no type, and they show whatever the
  // client lists.  Filtering those by `null` returned an empty list and made the tab look empty.
  const local = () => {
    const all = (lastList && lastList.quests) || []
    if (entry.type === null || entry.type === undefined) return all
    return all.filter(quest => Number(quest.type) === Number(entry.type))
  }

  // Tab switches are local. Read the latest board, including any refresh
  // received during the animation, without waiting for a nonexistent packet.
  return { ok: true, quests: local() }
}

/**
 * Open a page of the current tab and press one row.
 *
 * The page is reached through the pager, the same one the ship picker uses.  The row index
 * is *within the page*, because that is what the screen shows.
 *
 * @param {number} index 0-based index into the tab's list
 * @param {string} source label for the click log
 */
async function pressRow(index, source) {
  const board = lastList
  if (!(await screenOpen())) return { ok: false, reason: '任务页已切换，不翻页' }
  const page = questUi.pageOf(index)
  const entry = selectedTab && questUi.tab(selectedTab.key)
  const singlePage = entry && entry.type && page === 1 &&
    board.quests.filter(q => Number(q.type) === Number(entry.type)).length <= questUi.ROWS_PER_PAGE
  const paged = singlePage ? { ok: true } : await goToPage(page)
  if (!paged.ok) return { ok: false, reason: paged.reason }
  if (!(await screenOpen())) return { ok: false, reason: '任务页已切换，不点击任务行' }
  if (lastList !== board) return { ok: false, reason: '任务列表已刷新，请重新定位' }
  await tap(questUi.rowPoint(index), `${source}（第 ${page} 页第 ${(index % questUi.ROWS_PER_PAGE) + 1} 行）`)
  return { ok: true }
}

/**
 * Turn the quest pager to a page, verifying from the numbers rather than trusting the tap.
 *
 * The bar is read the same way as the ship picker's; only the geometry differs.
 *
 * @param {number} page 1-based
 */
async function goToPage(page) {
  const pager = require('./formation-pager')
  const attempted = new Set()
  for (let guard = 0; guard < 5; guard += 1) {
    const frame = await uiAnchors.grabFrame(bridge).catch(() => null)
    if (!frame) return { ok: false, reason: '抓不到画面' }
    const bar = pager.readPager(frame, questUi.QUEST_PAGER)
    if (!bar || !bar.leftPage) {
      // a freshly opened tab always starts on page 1, so page 1 needs no pager
      if (page === 1) return { ok: true, assumed: 'page1' }
      await sleep(600)
      continue
    }
    if (bar.currentPage === page) return { ok: true }
    // No highlight means we do not know which direction to turn. If the
    // last click has not changed the pager yet, wait for the animation.
    const position = [bar.leftPage, bar.currentPage].join('/')
    if (!bar.currentPage || attempted.has(position)) {
      await sleep(600)
      continue
    }
    attempted.add(position)
    const slot = pager.slotForPage(bar, page, questUi.QUEST_PAGER)
    if (slot < 0) {
      const forward = page > bar.currentPage
      const step = forward ? questUi.QUEST_PAGER.xs.length - 1 : 0
      await tap({ gx: questUi.QUEST_PAGER.xs[step], gy: questUi.QUEST_PAGER.y }, `任务翻页 → 第 ${bar.leftPage + step} 页`)
      await pacing.pause(900)
      continue
    }
    await tap({ gx: questUi.QUEST_PAGER.xs[slot], gy: questUi.QUEST_PAGER.y }, `任务页码 → 第 ${page} 页`)
    await pacing.pause(900)
  }
  return { ok: false, reason: `没能翻到第 ${page} 页` }
}

/**
 * Collect one finished quest's reward.
 *
 * `api_req_quest/clearitemget` is the request and carries no quest number, so — exactly as
 * for accepting — the proof is the quest's own state afterwards: a collected quest leaves
 * the list entirely.
 *
 * @param {object} quest normalised quest
 * @param {number} index its 0-based position in the tab it is shown under
 */
/**
 * Dismiss the confirmation dialog that collecting a reward leaves over the list.
 *
 * Only a collect raises one — accepting a quest is a single press with nothing to confirm (measured).
 * The dialog has to go before the next row is pressed, or that press lands on it instead of the list
 * and the next quest silently does not get collected.
 *
 * Most quests raise one dialog, some raise two. The second press is therefore *conditional*: it is sent
 * only if the dialog is still on screen after the first. Pressing twice regardless was wrong for the
 * reason the player gave — with the dialog already gone, the second press lands on the quest list below
 * and can accept whatever row sits under the cursor ("所有的都改会误接任务").
 *
 * Nothing is verified afterwards: the quest's own state is what decides success, and a dialog is not
 * something the client reports.
 */
async function dismissConfirm() {
  // wait for the dialog to finish animating in first: a press against it too early lands on the list
  // underneath, and the quest stays marked COMPLETED with the reward unclaimed
  await sleep(questUi.QUEST_CONFIRM_DELAY_MS)
  let visible = false
  for (let i = 0; i < 6; i += 1) {
    const first = await require('./quest-confirm').confirmShowing().catch(() => ({ ok: false }))
    if (first.ok) { visible = true; break }
    await sleep(450)
  }
  if (!visible) {
    log.warn('未识别到领奖确认按钮，跳过点击并核对任务状态')
    return
  }
  await tap(questUi.QUEST_CONFIRM_TAP, '关闭任务确认框 1/2')
  await sleep(questUi.QUEST_CONFIRM_DELAY_MS)

  // The button is what says "still there": the reward above it differs from quest to quest, so it is
  // the only stable part of the dialog. A reading that fails (no template, no frame) counts as gone —
  // not pressing is the safe direction here, since a stray press can accept a quest.
  const still = await require('./quest-confirm').confirmShowing().catch(() => ({ ok: false, score: 0 }))
  if (still.ok) {
    log.debug(`第二个确认框仍在（${still.score.toFixed(2)}），再点一次`)
    await tap(questUi.QUEST_CONFIRM_TAP, '关闭任务确认框 2/2')
    await sleep(questUi.QUEST_CONFIRM_DELAY_MS)
  } else {
    log.debug(`没有再出现确认框（${still.score.toFixed(2)}）`)
  }
}

async function claimReward(quest, index) {
  const beforeList = lastList
  const response = poi.onceResponse(
    detail => detail && detail.path && detail.path.endsWith('api_req_quest/clearitemget'),
    12000,
  )
  response.catch(() => {})
  const beforeSnapshot = snapshotStates()
  const pressed = await pressRow(index, `领取 ${questData.label(quest)}`)
  if (!pressed.ok) return { ok: false, reason: pressed.reason }

  // The press raises a confirmation dialog, and the reward is only handed over once that is dismissed.
  // So the second tap is part of collecting, not a tidy-up afterwards — without it the quest sits on the
  // board marked COMPLETED and nothing is granted.
  //
  // Measured: the press took #402 to state 3 and it stayed there; waiting for it to leave the list timed
  // out after eight seconds, and the dismissal code below was never reached.
  await dismissConfirm()

  let responded = false
  try {
    await response
    responded = true
  } catch (_) {
    /* the state check below is what actually decides */
  }

  // After the dialog is dismissed the quest leaves the board.  Either outcome means the reward was
  // granted: gone from the list, or still there flagged COMPLETED.  Waiting only for "gone" was what
  // turned a successful collect into an eight-second timeout that reported "状态没有变成 null（当前 3）".
  const settled = await waitForQuestState(quest.no, null, 8000, beforeList)
  const collected = settled.ok || (settled.state === questData.STATE.COMPLETED && responded)
  if (collected) {
    // if a different quest left the board, the press went to the wrong row and the log would otherwise
    // credit the intended one
    const wrong = diffStates(beforeSnapshot).filter(no => Number(no) !== Number(quest.no))
    if (wrong.length) {
      log.warn(`领取时行号可能不对：想领 ${questData.label(quest)}，但 #${wrong[0]} 也从列表里消失了`)
    }
    log.info(`任务奖励已领取：${questData.label(quest)}`)
    return { ok: true, questNo: quest.no, state: settled.state }
  }
  return {
    ok: false,
    reason: responded
      ? `请求已被受理，但${settled.reason}`
      : `点击「${questData.label(quest)}」后既没有收到领奖响应，状态也没有变化`,
  }
}

/**
 * Confirm that a quest really changed state, by re-reading the list.
 *
 * Neither `api_req_quest/start` nor `api_req_quest/clearitemget` says *which* quest it
 * applied to — their bodies carry only `api_result` and `api_result_msg`.  An earlier
 * version of this file filled the missing number in from the quest it meant to act on,
 * which meant the check always passed and reported success even when nothing had happened.
 *
 * The only trustworthy proof is the quest's own `api_state` afterwards:
 *
 *   accept  → the quest must move from 1 (未接取) to 2 (進行中)
 *   collect → the quest must leave the list, or at least drop out of state 3
 *
 * @param {number} no quest number
 * @param {number} expected the state it must reach
 * @param {number} [timeoutMs]
 * @returns {Promise<{ok: boolean, state?: number, reason?: string}>}
 */
/**
 * Every quest's state, by number.
 *
 * Used to answer "which quest changed?" after a press.  The client's own responses to
 * `api_req_quest/start` and `api_req_quest/clearitemget` carry no quest number, so this comparison is
 * the only way to find out whether the press landed on the row it was aimed at.
 *
 * @returns {Map<number, number>}
 */
function snapshotStates() {
  const out = new Map()
  for (const quest of questData.known()) out.set(Number(quest.no), quest.state)
  return out
}

/**
 * The quest numbers whose state differs from a snapshot, or that have disappeared.
 *
 * @param {Map<number, number>} before
 * @returns {number[]}
 */
function diffStates(before) {
  const changed = []
  for (const quest of questData.known()) {
    const was = before.get(Number(quest.no))
    if (was === undefined) continue
    if (was !== quest.state) changed.push(Number(quest.no))
  }
  // a collected quest leaves the board entirely, so "gone" is a change too
  const now = new Set(questData.known().map(quest => Number(quest.no)))
  for (const no of before.keys()) if (!now.has(no)) changed.push(no)
  return changed
}

async function waitForQuestState(no, expected, timeoutMs = 8000, beforeList = null) {
  const deadline = Date.now() + timeoutMs
  let last = null
  while (Date.now() < deadline) {
    // The historical quest cache retains claimed quests. A newer full board
    // can confirm removal immediately, even while the old state remains cached.
    if (expected === null && beforeList && lastList && lastList !== beforeList &&
        lastList.quests.some(q => q.no) && !lastList.quests.some(q => Number(q.no) === Number(no))) {
      return { ok: true, state: null }
    }
    const found = questData.known().find(item => Number(item.no) === Number(no))
    last = found ? found.state : null
    if (expected === null) {
      // collected quests disappear; treat "gone" as the success case
      if (!found) return { ok: true, state: null }
    } else if (last === expected) {
      return { ok: true, state: last }
    }
    await sleep(400)
  }
  return { ok: false, state: last, reason: `#${no} 状态没有变成 ${expected}（当前 ${last === null ? '已消失' : last}）` }
}

/**
 * Accept one quest.
 *
 * `api_req_quest/start` is the request; the quest's own state is the proof.
 *
 * @param {object} quest normalised quest
 * @param {number} index its 0-based position in the tab it is shown under
 */
/**
 * Undo a mis-press and work out where the wanted row really is.
 *
 * A quest is accepted and cancelled by the same press in the same place — there is no confirmation
 * either way — so cancelling is safe: pressing the wrong row twice leaves the board as it was.
 *
 * The offset is the useful part.  Because the quest that was actually accepted is known by number, and
 * its row in the current tab can be found from the list the client sent, the difference between that
 * row and the one that was pressed says how far off the press was.  One correction is then enough
 * rather than a search.
 *
 * @param {object} wanted the quest that should have been accepted
 * @param {number} pressedIndex the row that was actually pressed
 * @param {number} acceptedNo the quest the client says it accepted
 * @returns {Promise<{ok: boolean, index?: number, reason?: string}>}
 */
async function undoAndRelocate(wanted, pressedIndex, acceptedNo) {
  const accepted = questData.known().find(item => Number(item.no) === Number(acceptedNo))
  if (!accepted) {
    return { ok: false, reason: `接取了 #${acceptedNo}，但列表里找不到它，无法取消` }
  }

  // Where did that quest sit in the tab that was being read?  That is the row the press landed on.
  const tab = questUi.tabForType(accepted.type)
  const inTab = questData
    .known()
    .filter(item => Number(item.type) === Number(accepted.type))
    .findIndex(item => Number(item.no) === Number(acceptedNo))
  if (inTab < 0) {
    return { ok: false, reason: `接取了 #${acceptedNo}，但在「${tab ? tab.label : accepted.type}」里算不出它的行号` }
  }

  // It is now in progress, so it has to be cancelled from the 進行中 tab, not from the one it came from.
  const inProgress = await readTab('inProgress')
  if (!inProgress.ok) return { ok: false, reason: `取消时读不到進行中列表：${inProgress.reason}` }

  const row = inProgress.quests.findIndex(item => Number(item.no) === Number(acceptedNo))
  if (row < 0) {
    // not listed as in progress: it may have been cancelled already, or it completed instantly
    log.warn(`#${acceptedNo} 不在進行中列表里，跳过取消`)
  } else {
    // press twice in the same place: the first accepts nothing, the second cancels
    const cancelled = await pressRow(row, `取消 #${acceptedNo}（进行中第 ${row + 1} 行）`)
    if (!cancelled.ok) return { ok: false, reason: `取消 #${acceptedNo} 失败：${cancelled.reason}` }
    const settled = await waitForQuestState(acceptedNo, questData.STATE.UNSELECTED, 8000)
    if (!settled.ok) {
      log.warn(`#${acceptedNo} 取消后状态没有回到未接取：${settled.reason}`)
    }
  }

  // Back to the tab that holds the wanted quest, and find its row afresh — the board has changed.
  const wantedTab = questUi.tabForType(wanted.type)
  const again = await readTab(wantedTab ? wantedTab.key : 'all')
  if (!again.ok) return { ok: false, reason: `重新定位时读不到列表：${again.reason}` }
  const target = again.quests.findIndex(item => Number(item.no) === Number(wanted.no))
  if (target < 0) {
    return { ok: false, reason: `取消后列表里找不到 ${questData.label(wanted)}` }
  }

  // the measured offset is worth recording: a systematic error should show up as the same number
  const offset = inTab - pressedIndex
  log.info(
    `已取消误接的 #${acceptedNo}（它在这个页签是第 ${inTab + 1} 行，按的是第 ${pressedIndex + 1} 行，偏移 ${offset}）；` +
      `${questData.label(wanted)} 现在在第 ${target + 1} 行`,
  )
  return { ok: true, index: target, offset }
}

async function acceptQuest(quest, index, options = {}) {
  const response = poi.onceResponse(detail => detail && detail.path && detail.path.endsWith('api_req_quest/start'), 12000)
  response.catch(() => {})
  // taken before the press: afterwards there is nothing left to compare against
  const beforeSnapshot = snapshotStates()
  const pressed = await pressRow(index, `接取 ${questData.label(quest)}`)
  if (!pressed.ok) return { ok: false, reason: pressed.reason }

  let responded = null
  try {
    responded = await response
  } catch (_) {
    /* fall through: the state check below is what actually decides */
  }

  // Which quest actually changed?
  //
  // The response cannot say: `api_req_quest/start` carries only `api_result` and `api_result_msg` —
  // no quest number, as the comment on `waitForQuestState` records.  An earlier version looked for a
  // quest-number field in the body; it does not exist, so that check never fired once.
  //
  // Comparing the board before and after the press is the evidence there is, and it is decisive:
  // exactly one quest changes state when one row is pressed.  The comparison has to wait for the
  // client to catch up first, hence `waitForQuestState` ahead of it.
  const settled = await waitForQuestState(quest.no, questData.STATE.IN_PROGRESS, 8000)
  const changed = diffStates(beforeSnapshot).filter(no => Number(no) !== Number(quest.no))

  if (changed.length) {
    const acceptedNo = changed[0]
    const other = questData.known().find(item => Number(item.no) === acceptedNo)
    const label = other ? questData.label(other) : `#${acceptedNo}`

    // If the wanted quest also settled, the press was fine and something else changed for its own
    // reasons — a quest completing on the board, say.  Only a wanted quest that did *not* change, while
    // another did, means the press landed on the wrong row.
    if (settled.ok) {
      log.debug(`接取 ${questData.label(quest)} 时 #${acceptedNo} 也变了，但目标已就位，忽略`)
    } else {
      log.warn(`点错了行：想接 ${questData.label(quest)}，实际接取了 ${label}`)

      // Every mis-press leaves the board one quest worse off, so it is undone rather than reported and
      // abandoned — otherwise a row still in progress occupies a slot for a whole period.  Cancelling is
      // the same press in the same place, with no confirmation on either side, so this is safe.
      if (options.retry === false) {
        return { ok: false, reason: `点错了行：实际接取了 ${label}`, acceptedNo }
      }
      const fixed = await undoAndRelocate(quest, index, acceptedNo)
      if (!fixed.ok) return { ok: false, reason: `点错了行，且没能纠正：${fixed.reason}`, acceptedNo }
      // one corrected attempt only: if the row is still wrong the layout is not something this code
      // understands, and pressing again would keep taking quests off the board
      const second = await acceptQuest(quest, fixed.index, { retry: false })
      if (!second.ok) return { ok: false, reason: `纠正后仍然失败：${second.reason}`, acceptedNo }
      return { ok: true, questNo: quest.no, corrected: true }
    }
  }


  if (settled.ok) {
    // No dialog here: accepting is a single press with nothing to confirm.  Only a *collect* raises
    // one.  Tapping the confirm spot after an accept would put a click into the list for no reason.
    log.info(`已接取任务：${questData.label(quest)}`)
    return { ok: true, questNo: quest.no }
  }
  return {
    ok: false,
    reason: responded
      ? `请求已被受理，但${settled.reason}`
      : `点击「${questData.label(quest)}」后既没有收到接取响应，状态也没有变化`,
  }
}

/**
 * Leave the quest screen and go back to the port.
 *
 * The quest screen has its own 母港 button in its bottom-left corner; the port's 母港
 * coordinate does nothing here.  Every quest action ends with this, because leaving the
 * client on the quest screen stops every other flow from finding the port.
 *
 * @returns {Promise<{ok: boolean}>}
 */
async function leaveQuestScreen() {
  try {
    const flow = require('./expedition-flow')
    resetVisit()
    leftAt = Date.now()
    if (flow.apiScreen().screen !== 'quest' || await flow.sidebarHomeShowing()) {
      return flow.returnToPort(1, { verifiedOnly: true })
    }
    if (await flow.portIsShowing()) return { ok: true }
    await tap(questUi.QUEST_HOME, '任务页「母港」')
    const ok = await flow.waitForVisiblePort()
    return ok ? { ok } : { ok, reason: '离开任务页后未确认母港' }
  } catch (err) {
    log.warn(`离开任务页失败：${err && err.message}`)
    return { ok: false }
  }
}

/**
 * Locate a quest in the tab that shows it.
 *
 * @returns {{tab: string, index: number}|null} the tab key and 0-based index within it
 */
function locate(quests, target) {
  const found = quests.find(item => Number(item.no) === Number(target.no))
  if (!found) return null
  // The tab is chosen by type; 単発 covers the one-off quests.
  const entry = questUi.tabForType(target.type)
  const tab = entry ? entry.key : 'all'
  // The index must be the position *within that tab*: the stored list holds the whole board, so a
  // position taken from it would be pressed against a tab showing a fraction of those rows.
  const sameTab = quests.filter(item => Number(item.type) === Number(found.type))
  const index = sameTab.findIndex(item => Number(item.no) === Number(target.no))
  return { tab, index: index < 0 ? 0 : index }
}

/**
 * Do one thing: collect a finished quest, or accept a new one.
 *
 * Called by the engine once per tick, so it does exactly one action and returns.  The
 * decision of *which* action is `quest-plan`, which is pure and separately tested.
 *
 * @param {{maxAccept?: number}} [options]
 * @returns {Promise<{ok: boolean, action?: string, quest?: object, reason?: string}>}
 */
async function runOne(options = {}) {
  if (isBusy()) return { ok: false, reason: '任务流程已在执行' }
  const live = require('./settings').settings.get()
  if (!live.master && !options.manual) return { ok: false, reason: '总开关已关闭，未执行' }
  takeLock()
  try {
    // The list has to be current: a quest accepted or collected since the last read would make the row
    // mapping wrong, and the whole design rests on that mapping.
    const fresh = await refreshQuestList()
    if (!fresh.ok) return { ok: false, reason: fresh.reason }

    // The same filter the task applies, so a manual run and an automatic one agree on what may be
    // accepted; the two reading different lists is how a manual run could take a one-shot quest.  The
    // player-stated conditions are included for the same reason — manual and automatic must not
    // disagree about whether a quest is finishable.
    const conditions = require('./quest-conditions')
    const conditionTable = require('./quest-requirements').merge(
      conditions.parse(live.quest && live.quest.conditions),
    )
    const planOptions = {
      freeSlots: questData.freeSlots(),
      maxAccept: options.maxAccept || 1,
      types: questData.ACCEPT_TYPES,
      categories: questData.USABLE_CATEGORIES,
      preferCategories: questData.preferredCategories(live),
      skip: questData.acceptanceSkips(live.quest && live.quest.skipQuests),
      meets: no => conditions.allowQuest(no, conditionTable, live),
      // the same judgement the task makes, so a manual run and an automatic one pick the same quest
      meetsCollect: quest => questData.readyToCollect(quest.no),
    }

    // One pass handles as many quests as the run allows, because every opening of this screen costs a
    // full navigation round trip — measured, accepting one quest per opening meant five openings and
    // five six-second cooldowns to take five dailies, and the expedition flow kept slipping in between.
    //
    // The board is tracked locally between actions instead of being re-read each time: the screen is
    // already open, the client sends nothing new for an accept, and the rows that follow a departed
    // quest simply move up by one — which the local board reproduces exactly by dropping the entry.
    //
    // The board is still re-read for the *first* action of the pass, and the tab is re-read before the
    // first press of each tab, so a stale cache cannot produce a wrong row.
    let board = fresh.quests.slice()
    let done = 0
    const results = []
    let currentTab = null
    let retried = false

    for (let step = 0; step < 8; step += 1) {
      const decision = questPlan.nextAction(board, planOptions)
      if (!decision) break

      const spot = locate(board, decision.quest)
      if (!spot) {
        log.warn(`列表里找不到 ${questData.label(decision.quest)}`)
        break
      }

      // Re-read when the tab changes: the row index must come from the list that tab actually shows.
      if (spot.tab !== currentTab) {
        const tabRead = await readTab(spot.tab)
        if (!tabRead.ok) {
          log.warn(tabRead.reason)
          break
        }
        currentTab = spot.tab
        const others = board.filter(item => Number(item.type) !== Number(decision.quest.type))
        board = others.concat(tabRead.quests)
      }
      const local = board
        .filter(item => Number(item.type) === Number(decision.quest.type))
        .findIndex(item => Number(item.no) === Number(decision.quest.no))
      if (local < 0) {
        log.warn(`重新定位后找不到 ${questData.label(decision.quest)}`)
        break
      }

      const result =
        decision.action === 'claim'
          ? await claimReward(decision.quest, local)
          : await acceptQuest(decision.quest, local)

      if (!result.ok) {
        log.warn(`任务操作失败：${result.reason}`)
        results.push({ ok: false, action: decision.action, quest: decision.quest, reason: result.reason })
        // A failure usually means the rows no longer mean what the local board thinks.  One more
        // attempt is worth it with a freshly read board; a second failure ends the pass so the client
        // is not left on the quest screen being pressed at random.
        if (retried) break
        retried = true
        const relearn = await refreshQuestList()
        if (!relearn.ok) break
        board = relearn.quests.slice()
        currentTab = null
        continue
      }

      done += 1
      results.push({ ok: true, action: decision.action, quest: decision.quest })
      if (decision.action === 'accept') planOptions.freeSlots = Math.max(0, planOptions.freeSlots - 1)

      // Accepting does *not* remove the quest from the tab — it stays on its row and only changes state,
      // so the rows below it keep their positions and the next row index is unchanged.  Removing it from
      // the local board would shift every later index up by one and press the wrong row, which is the
      // same class of mistake as reading an index off the whole board.
      //
      // Collecting is the other case: a collected quest disappears from the tab entirely.
      if (decision.action === 'claim') {
        board = board.filter(item => Number(item.no) !== Number(decision.quest.no))
      } else {
        board = board.map(item =>
          Number(item.no) === Number(decision.quest.no)
            ? { ...item, state: questData.STATE.IN_PROGRESS }
            : item,
        )
      }

      if (done >= (Number(options.maxActions) || 8)) break
    }

    await leaveQuestScreen()
    if (!done) {
      log.info('没有需要处理的任务')
      return { ok: true, action: 'none', count: 0 }
    }
    log.info(`本次处理了 ${done} 个任务`)
    return { ok: true, action: 'batch', count: done, results }
  } finally {
    releaseLock()
  }
}

// Only use the freshly returned board. A cached row may now point at another quest.
async function syncTarget(no, { accept, choice, skip, current }) {
  if (isBusy()) return { ok: false, reason: '任务流程已在执行' }
  takeLock()
  let opened = false
  try {
    const fresh = await refreshQuestList()
    if (!fresh.ok) return fresh
    opened = true
    if (!fresh.quests.some(q => q.no)) return { ok: false, reason: '任务列表为空' }
    const target = fresh.quests.find(q => q.no === no)
    if (!target) return { ok: true, action: 'absent' }
    const { IN_PROGRESS, UNSELECTED, COMPLETED } = questData.STATE
    if (target.state === IN_PROGRESS) return { ok: true, action: 'active' }
    if (target.state === UNSELECTED) {
      if (skip) return { ok: true, action: 'excluded' }
      if (!accept) return { ok: true, action: 'available' }
      if (!questData.freeSlots()) return { ok: false, reason: '任务栏已满，请腾出一个位置' }
    } else if (target.state !== COMPLETED) return { ok: false, reason: '任务状态未知' }
    if (choice && target.state === COMPLETED) return { ok: true, action: 'manual' }
    const spot = locate(fresh.quests, target)
    const tab = await readTab(spot.tab)
    if (!tab.ok) return tab
    const index = tab.quests.findIndex(q => q.no === no && q.state === target.state)
    if (index < 0) return { ok: false, reason: '任务位置或状态已变化' }
    if (!current()) return { ok: false, reason: '队列已暂停' }
    const claim = target.state === COMPLETED
    const result = claim ? await claimReward(target, index) : await acceptQuest(target, index)
    return { ...result, action: claim ? 'claimed' : 'active' }
  } finally {
    try {
      if (opened && !(await leaveQuestScreen()).ok) throw new Error('任务操作后未确认返回母港')
    } finally {
      releaseLock()
    }
  }
}

module.exports = {
  syncTarget,
  QUEST_ENTRY: questUi.QUEST_ENTRY,
  QUEST_DISMISS_TAP: questUi.QUEST_DISMISS_TAP,
  QUEST_TABS: questUi.QUEST_TABS,
  QUEST_ROWS: questUi.QUEST_ROWS,
  ROWS_PER_PAGE: questUi.ROWS_PER_PAGE,
  QUEST_PAGER: questUi.QUEST_PAGER,
  isBusy,
  installQuestWatcher,
  openQuestScreen,
  refreshQuestList,
  beginQuestVisit,
  currentBoard,
  readTab,
  goToPage,
  claimReward,
  acceptQuest,
  waitForQuestState,
  locate,
  leaveQuestScreen,
  screenOpen,
  runOne,
}

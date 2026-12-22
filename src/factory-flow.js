'use strict'

/**
 * Daily 開發 / 建造 / 解体 chain (quests Fd1–Fd5).
 *
 * The whole chain is a fixed list of steps.  A completed factory action can submit its reward in the same tick. The chain
 * advances only on success, so a construction that takes minutes simply leaves the step
 * in place (it reports `waiting`) instead of blocking the engine.
 *
 * All coordinates are measured from the live client at 1200x720; the 工廠 hub is reached
 * from the port's 表示 → 工廠 buttons.
 */

const fs = require('fs')
const path = require('path')
const png = require('./vision/png')
const visionMatch = require('./vision/match')
const bridge = require('./bridge')
const poi = require('./poi')
const pacing = require('./pacing')
const uiAnchors = require('./ui-anchors')
const { log } = require('./log')
const { sleep } = require('./util')

/** Measured coordinates. */
const UI = {
  portShow: { gx: 600, gy: 650 },
  portFactory: { gx: 394, gy: 509 },
  hub: {
    construct: { gx: 311, gy: 249 },
    scrapShips: { gx: 333, gy: 369 },
    develop: { gx: 311, gy: 488 },
    scrapEquips: { gx: 311, gy: 607 },
  },
  /** 選択 on the first two build docks (the other two are not purchased). */
  docks: [
    { gx: 933, gy: 257 },
    { gx: 933, gy: 374 },
  ],
  /** 高速建造 sits to the right of 選択 and is greyed until a dock is actually building. */
  speedups: [
    { gx: 1106, gy: 266 },
    { gx: 1106, gy: 385 },
  ],
  /** 「はい」 on the 高速建造 confirmation dialog (使用する 高速建造材 N→N-1). */
  speedupConfirm: { gx: 719, gy: 583 },
  /** Ship / GET tag on a finished dock (完了！), pressed to 受け取る and free the dock. */
  receive: [
    { gx: 935, gy: 265 },
    { gx: 935, gy: 384 },
  ],
  /** Factory popups (dev/build result, ship-acquisition) are dismissed here. */
  dismissPopup: { gx: 300, gy: 180 },
  /** 「戻る」 at the bottom-left of the 任務 screen, which returns to the port. */
  questReturn: { gx: 84, gy: 685 },
  /** 開発開始 / 建造開始, bottom-right of both screens. */
  start: { gx: 1044, gy: 650 },
  /**
   * Where the 集中開発 switch is looked for.
   *
   * It is deliberately a *band*, not a point.  The old constant was (689,577), which sits one
   * pixel above the capsule's top edge — measured on the live client, the capsule spans
   * x 622–758, y 578–610 — so a press landed in the gap between the resource panel and the
   * switch and did nothing.  The develop step then waited 20 s for an
   * `api_req_kousyou/createitem` that could never arrive and the quest chain stalled there.
   *
   * The band is tight on purpose: the 開発資材 panel above ends at y≈546, and its dark bottom
   * edge is wider than the capsule, so a looser band made the detector pick the panel instead
   * of the switch.
   */
  concentrateBand: { x0: 500, x1: 900, y0: 566, y1: 620 },
  scrap: {
    /** sort header (▽Lv / 艦種 / NEW), cycles on each press. */
    sort: { gx: 870, gy: 154 },
    /**
     * The checkbox in the list header — 「このページを全選択」.  One press selects all ten rows.
     *
     * It sits at almost the same spot as the first row's checkbox, which is how FD5 (「解体 2 艘」)
     * scrapped a whole page at 01:19: the old `rowYs[0]` was 163, four pixels above the first row
     * (209) and right on this one.  `scrapNewest` now refuses to run if any row point is near it.
     */
    selectAll: { gx: 274, gy: 167 },
    rowX: 278,
    /** Row checkboxes measured on the live 解体 screen: 44.4 px apart, the first row at 209. */
    rowYs: [209, 253, 298, 342, 387, 431, 476, 520, 564, 609],
    confirm: { gx: 1044, gy: 645 },
    dialogTap: { gx: 600, gy: 600 },
  },
}

const BUSY_STALE_MS = 300000
let busyUntil = 0
let manualRun = false

function isBusy() {
  return Date.now() < busyUntil
}
function takeLock() {
  busyUntil = Date.now() + BUSY_STALE_MS
}
function releaseLock() {
  busyUntil = 0
}

async function tap(point, label) {
  bridge.assertNotStopped()
  if (!point || !Number.isFinite(point.gx) || !Number.isFinite(point.gy)) {
    throw new Error(`工廠坐标缺失：${label}`)
  }
  await bridge.clickGameDirect(point.gx, point.gy, { source: label, force: true, manual: manualRun })
  await bridge.hoverAway().catch(() => {})
  return point
}

function kdock() {
  const list = poi.getStore('info.constructions')
  return Array.isArray(list) ? list : []
}

/**
 * Build-dock state.
 *
 * Verified against the live client on 2026-12-08 (kdock api_state):
 *   - `empty`:    未登録 — `api_state` -1/0, no completion time
 *   - `building`: 開発中 — `api_state` 2, `api_complete_time` in the future
 *   - `complete`: 建造完了 — `api_state` 3, waiting to be received
 *
 * The old code read `api_state === 2` as complete.  That is backwards: 2 is the
 * in-progress state, so `anyBuilding()` returned false and the FD4 speedup step
 * skipped every dock without making a single click ("没有使用高速建造").
 */
function dockStates() {
  return kdock().map(dock => {
    const state = Number(dock.api_state)
    const completeAt = Number(dock.api_complete_time) || 0
    if (state === 3) return 'complete'
    // Natural completion does not itself update poi's cached kdock response.
    // This only schedules a visit. collectOne still requires the visual 完了 badge.
    if (state === 2) return completeAt > 0 && completeAt <= Date.now() ? 'complete' : 'building'
    if (state === 0) return 'empty'
    if (completeAt > 0) return 'building'
    return 'empty'
  })
}

/**
 * First free dock the plugin can actually press.
 *
 * Only the docks in `UI.docks` have measured 選択 points.  The client still reports the
 * unpurchased docks as 未登録 (api_state -1), i.e. `empty`, so an unsliced search returned index 2
 * for a player who owns two docks — and `construct()` then refused with 「没有空闲建造渠」 while
 * two finished ships sat waiting in the real docks.
 */
function freeDockIndex() {
  return dockStates().slice(0, UI.docks.length).findIndex(state => state === 'empty')
}

function anyBuilding() {
  return dockStates().some(state => state === 'building')
}

// Only the hub shows the 解体 label here. Check absolute colour too, so a
// dimmed hub behind a modal cannot authorize pressing a dock.
let hubPatch
async function factoryHubShowing(frame) {
  if (!hubPatch) {
    hubPatch = png.decode(fs.readFileSync(path.join(__dirname, '..', 'assets', 'templates', 'factory-hub.png')))
  }
  if (!frame) frame = await uiAnchors.grabFrame(bridge)
  const { width, height, data } = hubPatch
  const actual = png.crop(frame, 306, 324, width, height).data
  let error = 0
  for (let i = 0; i < actual.length; i += 4) {
    error += Math.abs(data[i] - actual[i]) + Math.abs(data[i + 1] - actual[i + 1]) +
      Math.abs(data[i + 2] - actual[i + 2])
  }
  return error < width * height * 3 * 14
}

async function waitForFactoryHub() {
  await bridge.hoverAway().catch(() => {})
  for (let i = 0; i < 4; i += 1) {
    if (await factoryHubShowing().catch(() => false)) return true
    await pacing.pause(450)
  }
  return false
}

/** Enter the 工廠 screen from the port. */
async function goToFactory({ pickup = false } = {}) {
  const expeditionFlow = require('./expedition-flow')
  const fd4 = chainRunning && CHAIN[stepIndex].key.startsWith('fd4-')
  if (fd4) {
    if (await factoryHubShowing().catch(() => false)) return { ok: true, via: 'factory' }
    if (expeditionFlow.apiScreen(1800000).screen === 'factory') {
      if (CHAIN[stepIndex].key === 'fd4-receive') return waitForReceiveHub()
      if (await waitForFactoryHub()) return { ok: true, via: 'factory' }
      return { ok: false, reason: '工廠主界面尚未就绪，暂停点击建造渠' }
    }
  }
  const home = await recoverPort()
  if (!home.ok) return home
  if (chainRunning || pickup) {
    const reports = await expeditionFlow.clearPendingReports({ portOnly: true })
    if (!reports.ok) return { ok: false, reason: '母港远征报告尚未清除，暂不进入工厂' }
  }
  // The port menu is hidden behind 表示; pressing it when already shown lands on empty space.
  await tap(UI.portShow, '母港「表示」')
  await pacing.pause(700)
  const before = Date.now()
  await tap(UI.portFactory, '「工廠」')
  await pacing.pause(1800)
  for (let i = 0; i < 8; i += 1) {
    const current = expeditionFlow.apiScreen()
    if (current.screen === 'factory' && current.at >= before) {
      if (fd4 && !(await waitForFactoryHub())) return { ok: false, reason: '没有识别到工廠主界面' }
      return { ok: true }
    }
    await sleep(350)
  }
  return { ok: false, reason: '没有收到新的工廠页面响应，停止操作' }
}

// On resume the open page can be 任務, 補給 or a previous factory result.
async function recoverPort() {
  const flow = require('./expedition-flow')
  if (await flow.portIsShowing().catch(() => false)) return { ok: true }
  const home = await flow.returnToPort(1, { verifiedOnly: true, manual: manualRun })
  if (home.ok || home.via === 'sidebar' || flow.apiScreen().screen !== 'factory') return home
  return leaveFactory()
}

async function leaveFactory({ keepQuest = false } = {}) {
  const expeditionFlow = require('./expedition-flow')
  const questUi = require('./quest-ui')
  if (keepQuest && expeditionFlow.apiScreen().screen === 'quest') {
    if (await require('./quest-flow').currentBoard()) return { ok: true, via: 'quest' }
  }
  if (expeditionFlow.apiScreen().screen !== 'factory') {
    return expeditionFlow.returnToPort(1, { verifiedOnly: true, manual: manualRun })
  }
  if (await expeditionFlow.portIsShowing().catch(() => false)) return { ok: true, via: 'already-port' }
  // Every popup on the 工廠 screens — 開発/建造 result, material confirmation — is dismissed at
  // (300,180); these screens have no battle-report overlay, so the generic report taps must not
  // be used here (they aim at empty ground and can select a build dock).
  //
  // The 開発 result is a *full-screen page* (「装備の開発に失敗しました……」 / the item on success)
  // with a 「帰」 button in its bottom-right corner.  (300,180) closes it — measured on a live
  // 開発, after which the client was back on the 工廠 hub — because the whole page is one hit
  // area, so the 「帰」 button never has to be aimed at.  That matters: on the 工廠 hub that same
  // corner is inside the dock column.
  if (!(await factoryHubShowing().catch(() => false))) {
    await tap(UI.dismissPopup, '关闭工廠弹窗').catch(() => {})
    await pacing.pause(800)
  }
  if (!keepQuest && await expeditionFlow.sidebarHomeShowing().catch(() => false)) {
    return expeditionFlow.returnToPort(1, { verifiedOnly: true, manual: manualRun })
  }
  if (expeditionFlow.apiScreen().screen !== 'factory') return { ok: false, reason: '已离开工廠，停止点击' }
  if (keepQuest) require('./quest-flow').beginQuestVisit()
  const since = Date.now()
  await tap({ gx: 835, gy: 70 }, '顶部「任務」').catch(() => {})
  if (!(await waitForQuestScreen(since))) {
    if (expeditionFlow.apiScreen().screen !== 'factory') return { ok: false, reason: '未确认工廠页面' }
    // The press went nowhere, which means something was still covering the screen — a result page
    // that had not finished animating in when the first tap landed.  Repeating (300,180) is the
    // safe retry: it is blank artwork on every 工廠 screen, while the 「帰」 corner is not.
    await tap(UI.dismissPopup, '关闭工廠弹窗（重试）').catch(() => {})
    await pacing.pause(900)
    if (expeditionFlow.apiScreen().screen === 'factory') {
      await tap({ gx: 835, gy: 70 }, '顶部「任務」重试').catch(() => {})
    }
    if (!(await waitForQuestScreen(since))) return { ok: false, reason: '没有收到新的任务列表，停止点击' }
  }
  // The 任務 screen paints a full-screen 立絵 over everything the moment its list arrives, and
  // that artwork eats the next press wherever it lands.  Measured twice: 戻る at (60,685) did
  // nothing, and the *same* point worked a moment later — because the failed press had dismissed
  // the artwork.  So the artwork is dismissed on purpose here, and only then is 戻る pressed.
  await pacing.pause(questUi.QUEST_SETTLE_MS)
  if (expeditionFlow.apiScreen().screen !== 'quest') return { ok: false, reason: '任务页已切换' }
  // The claim owns artwork dismissal, tab selection and the eventual exit.
  if (keepQuest) {
    const board = await require('./quest-flow').currentBoard(since)
    return board ? { ok: true, via: 'quest' } : { ok: false, reason: '任务列表尚未就绪' }
  }
  await tap(questUi.QUEST_DISMISS_TAP, '关闭任务页立绘').catch(() => {})
  await pacing.pause(questUi.QUEST_DISMISS_MS)
  // The 任務 screen returns to port via the bottom-left 「戻る」 button.  Measured box: x 2–165,
  // y 652–717, so (84,685) is its centre.  The old (100,695) and (60,685) both sat inside it —
  // the misses blamed on the coordinate were the artwork above.
  if (expeditionFlow.apiScreen().screen !== 'quest') return { ok: false, reason: '任务页已切换' }
  await tap(UI.questReturn, '任务页「戻る」').catch(() => {})
  const atPort = await expeditionFlow.waitForVisiblePort()
  return atPort ? { ok: true, via: 'quest home' } : { ok: false, reason: '没能确认回到母港' }
}

/**
 * Did the 任務 screen actually open?
 *
 * The quest list is the proof: pressing 任務 sends `api_get_member/questlist`, and `apiScreen()`
 * records it.  Asking costs nothing and catches the case where the press was swallowed.
 */
async function waitForQuestScreen(since, timeoutMs = 5000) {
  const expeditionFlow = require('./expedition-flow')
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const current = expeditionFlow.apiScreen()
    if (current.screen === 'quest' && current.at >= since) return true
    // eslint-disable-next-line no-await-in-loop
    await sleep(250)
  }
  return false
}

/**
 * The 集中開発 switch, read off the pixels.
 *
 * The switch has two completely different appearances, so neither a fixed coordinate nor a single
 * template can serve it:
 *
 *   使用しない (off) — dark grey capsule, grey label, cyan knob at the right end
 *   集中開発  (on) — teal capsule, white label, light knob at the left end
 *
 * Both are found the same way: the capsule is the one wide band of flat, strongly-coloured pixels
 * in the 開発 screen's bottom row, and its colour tells the state (teal = on).  That also answers
 * "is it already on?", which the old code never asked — it pressed (689,577) blindly, and that
 * point sits one pixel *above* the capsule, so roughly half the presses hit the gap between the
 * resource panel and the switch.  `開発開始` then fired in 通常開発 mode, no `createitem` for three
 * items came back, the step waited out its 20 s timeout and the quest chain stalled.
 *
 * @param {object} frame decoded 1200×720 frame from `uiAnchors.grabFrame`
 * @returns {{ok: boolean, on?: boolean, gx?: number, gy?: number, left?: number, right?: number,
 *            top?: number, bottom?: number, teal?: number, grey?: number, reason?: string}}
 */
function findConcentrateSwitch(frame) {
  if (!frame || !frame.width || !frame.height) return { ok: false, reason: '没有画面' }
  const band = UI.concentrateBand
  const left = Math.max(0, band.x0)
  const right = Math.min(frame.width - 1, band.x1)
  const top = Math.max(0, band.y0)
  const bottom = Math.min(frame.height - 1, band.y1)
  const width = right - left + 1

  const pixel = (x, y) => {
    const o = (y * frame.width + x) * 4
    return [frame.data[o], frame.data[o + 1], frame.data[o + 2]]
  }

  // 1. Which rows hold the capsule?  Both appearances are flat and saturated enough to separate
  //    from the paper background (229,211,195) and from the panel's dark frame.
  //
  //    A row is a candidate when the capsule-coloured pixels in it *span* a capsule's width.  Counting
  //    them instead would fail on rows crossed by the label: 「使用しない」 can cover half the capsule,
  //    which is exactly what a solid block of text does, and the row would drop out of the group.
  //    The bottom edge of the resource panel above is a long dark line and qualifies too, which is why
  //    candidates are grouped and the *tallest* group wins rather than the strongest row.
  const MIN_SPAN = 90
  const rows = []
  for (let y = top; y <= bottom; y += 1) {
    let first = -1
    let last = -1
    for (let x = left; x <= right; x += 1) {
      const [r, g, b] = pixel(x, y)
      if (isCapsuleTeal(r, g, b) || isCapsuleGrey(r, g, b)) {
        if (first < 0) first = x
        last = x
      }
    }
    if (first >= 0 && last - first + 1 >= MIN_SPAN) rows.push(y)
  }
  if (!rows.length) return { ok: false, reason: '画面上没有「集中開発」开关' }
  let group = []
  let bestGroup = []
  let previous = null
  for (const y of rows) {
    // one-pixel gaps are the label's antialiasing, not a different object
    if (previous !== null && y - previous > 2) {
      if (group.length > bestGroup.length) bestGroup = group
      group = []
    }
    group.push(y)
    previous = y
  }
  if (group.length > bestGroup.length) bestGroup = group
  if (bestGroup.length < 16) return { ok: false, reason: '「集中開発」开关太矮，可能不是开关' }
  const capTop = bestGroup[0]
  const capBottom = bestGroup[bestGroup.length - 1]
  const capHeight = capBottom - capTop + 1

  // 2. Which columns?  Inside the capsule's own rows, every column from the left rim to the right rim
  //    holds capsule-coloured pixels, and outside them there are none: the label to the left is darker
  //    than the capsule body, the 開発資材 panel to the right is lighter.  So "any capsule pixels at
  //    all" is the right test.
  //
  //    A "mostly capsule-coloured" test is not: the white label covers more than half of a column's
  //    height, so 「集中開発」 cut the run into four pieces and the switch was reported as missing.
  const COLUMN_FLOOR = 2
  // A two-column gap is the rounded rim's antialiasing, not the end of the capsule.
  const MAX_GAP = 2
  const columnHits = new Array(width).fill(0)
  const columnTeal = new Array(width).fill(0)
  for (let y = capTop; y <= capBottom; y += 1) {
    for (let x = left; x <= right; x += 1) {
      const [r, g, b] = pixel(x, y)
      const teal = isCapsuleTeal(r, g, b)
      if (teal || isCapsuleGrey(r, g, b)) {
        columnHits[x - left] += 1
        if (teal) columnTeal[x - left] += 1
      }
    }
  }
  let bestStart = -1
  let bestLen = 0
  let start = -1
  let lastSolid = -1
  const close = () => {
    if (start >= 0 && lastSolid - start + 1 > bestLen) {
      bestLen = lastSolid - start + 1
      bestStart = start
    }
    start = -1
  }
  for (let i = 0; i < width; i += 1) {
    if (columnHits[i] >= COLUMN_FLOOR) {
      if (start < 0) start = i
      lastSolid = i
    } else if (start >= 0 && i - lastSolid > MAX_GAP) {
      close()
    }
  }
  close()
  if (bestStart < 0 || bestLen < 90) return { ok: false, reason: '「集中開発」开关形状不像预期' }
  const capLeft = left + bestStart
  const capRight = left + bestStart + bestLen - 1

  // 2b. Does the box actually look like the switch?
  //
  //     Colour alone is not enough: measured on the 母港, a grey stretch of the port artwork in the
  //     same band matched "flat dark grey" and produced a box 177 wide and 55 tall.  The switch is
  //     137×31 (measured 621–757 × 579–609), so anything much taller than a capsule is another
  //     control — and clicking it would be a stray press, which is the whole reason this function
  //     exists.  Width is checked both ways for the same reason: a narrow grey line is a panel
  //     edge, a wide one is a bar.
  if (capHeight < 20 || capHeight > 42) {
    return { ok: false, reason: `「集中開発」开关高度不对（${capHeight}px）` }
  }
  if (bestLen < 100 || bestLen > 180) {
    return { ok: false, reason: `「集中開発」开关宽度不对（${bestLen}px）` }
  }

  // 3. State = capsule colour.  The teal body is unmistakable next to the grey one, and the knob
  //    (bright cyan either way) is a small part of the capsule, so counting cannot be fooled by it.
  let tealCount = 0
  let greyCount = 0
  for (let i = bestStart; i < bestStart + bestLen; i += 1) {
    tealCount += columnTeal[i]
    greyCount += columnHits[i] - columnTeal[i]
  }
  if (tealCount + greyCount < 200) return { ok: false, reason: '「集中開発」开关看不清' }
  const on = tealCount > greyCount

  return {
    ok: true,
    on,
    teal: tealCount,
    grey: greyCount,
    left: capLeft,
    right: capRight,
    top: capTop,
    bottom: capBottom,
    // press the capsule's centre: the whole switch is one hit area, and the centre is never the
    // rounded end that tapers into the background
    gx: Math.round((capLeft + capRight) / 2),
    gy: Math.round((capTop + capBottom) / 2),
  }
}

/** The off state: a flat dark grey capsule. */
function isCapsuleGrey(r, g, b) {
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  return max - min <= 14 && r >= 45 && r <= 105
}

/** The on state: a saturated teal capsule. */
function isCapsuleTeal(r, g, b) {
  return g >= 110 && b >= 100 && r <= 105 && g - r >= 40
}

/**
 * Make sure the switch is in the wanted state before 開発開始 is pressed.
 *
 * Verified from the frame on both sides of the press, so a press that misses is retried instead of
 * being assumed to have worked — and a switch that is already on is left alone rather than toggled
 * back off (which is what a retry of the old blind press would have done).
 *
 * @param {boolean} want true = 集中開発, false = 通常開発
 * @returns {Promise<{ok: boolean, on?: boolean, switched?: boolean, reason?: string}>}
 */
async function setConcentrate(want, options = {}) {
  const tries = Number(options.tries) || 3
  let read = null
  // KanColle lights up whatever the cursor rests on, and a hovered capsule is a different colour
  // from the one being looked for.  Park the cursor before reading.
  await bridge.hoverAway().catch(() => {})
  for (let i = 0; i < tries; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    read = await uiAnchors
      .grabFrame(bridge)
      .then(frame => findConcentrateSwitch(frame))
      .catch(err => ({ ok: false, reason: String((err && err.message) || err) }))
    if (!read.ok) {
      // the screen may still be painting; one more look before giving up
      // eslint-disable-next-line no-await-in-loop
      await pacing.pause(800)
      continue
    }
    if (read.on === want) {
      if (i > 0) log.info(`「集中開発」已确认为${want ? '开启' : '关闭'}（${read.gx},${read.gy}）`)
      return { ok: true, on: read.on, switched: false }
    }
    // eslint-disable-next-line no-await-in-loop
    await tap({ gx: read.gx, gy: read.gy }, want ? '开启「集中開発」' : '关闭「集中開発」')
    // eslint-disable-next-line no-await-in-loop
    await pacing.pause(900)
  }
  if (!read || !read.ok) return { ok: false, reason: read ? read.reason : '没有画面' }
  // one last look: the press may have landed without the frame changing yet
  const final = await uiAnchors
    .grabFrame(bridge)
    .then(frame => findConcentrateSwitch(frame))
    .catch(() => ({ ok: false }))
  if (final.ok && final.on === want) {
    log.info(`「集中開発」已${want ? '开启' : '关闭'}`)
    return { ok: true, on: final.on, switched: true }
  }
  return {
    ok: false,
    on: final && final.ok ? final.on : null,
    reason: `开关没有切到${want ? '开启' : '关闭'}（识别为 ${final && final.ok ? (final.on ? '开启' : '关闭') : '未知'}）`,
  }
}

// Commit the factory operation before navigating to its claim. Navigation
// failures must never be caught as a failed construction/development request.
async function finishFactoryAction() {
  const next = CHAIN[stepIndex + 1]
  if (chainRunning && next && next.key.endsWith('-claim')) return { ok: true, openClaim: true }
  if (chainRunning && next && ['fd4-speedup', 'fd4-build3'].includes(next.key)) {
    // Both builds lead straight to another dock operation. Clear a delayed
    // result only while the factory is still the active screen.
    if (!(await waitForFactoryHub()) && require('./expedition-flow').apiScreen().screen === 'factory') {
      await tap(UI.dismissPopup, '关闭建造结果').catch(() => {})
      await pacing.pause(800)
    }
    return { ok: true }
  }
  return { ok: true, home: await leaveFactory() }
}

/** 開発 once (or three at once with 集中開発). */
async function develop(options = {}) {
  const fd3 = chainRunning && CHAIN[stepIndex].key === 'fd3-develop3'
  const concentrated = options.concentrated === true && !(fd3 && fd3Single)
  const timeoutMs = Number(options.timeoutMs) || 20000
  const entered = await goToFactory()
  if (!entered.ok) return entered
  await tap(UI.hub.develop, '「開発」')
  await pacing.pause(1500)
  // Set the mode explicitly, both ways.  The switch keeps whatever the player left it in, so
  // "concentrated: false" has to *close* it — a leftover 集中開発 would otherwise spend three times
  // the materials on a one-item quest.
  let mode = await setConcentrate(concentrated)
  if (fd3 && concentrated && !mode.ok && mode.on === false) {
    // The toggle stayed off. Verify normal mode again in case the last tap
    // was delayed. Never start on an unidentified screen.
    fd3Single = true
    log.warn('FD3 集中开发未开启，改为逐次普通开发')
    mode = await setConcentrate(false)
  }
  if (!mode.ok) {
    log.warn(`集中開発 开关识别/切换失败：${mode.reason}`)
    await leaveFactory().catch(() => {})
    return { ok: false, reason: mode.reason }
  }
  const response = poi.onceResponse(
    detail => detail && detail.path && detail.path.endsWith('api_req_kousyou/createitem'),
    timeoutMs,
  )
  response.catch(() => {})
  await tap(UI.start, '「開発開始」')
  let detail
  try {
    detail = await response
  } catch (_) {
    if (!fd3) return { ok: false, reason: '没有收到開発响应（api_req_kousyou/createitem）' }
    // The server may have accepted the request. Check the quest before
    // spending again instead of repeating a batch on the next tick.
    log.warn('FD3 开发响应超时，先核对任务状态')
  }
  // Each attempt has a row, including failed rolls with item id -1.
  const items = detail?.body?.api_get_items
  const count = Array.isArray(items) ? items.length : 0
  if (fd3) {
    fd3Single = true
    fd3Attempts += count
    fd3Unconfirmed = count ? 0 : fd3Unconfirmed + 1
    if (mode.on && count === 1) log.warn('FD3 实际仅开发 1 次，剩余次数改为普通开发')
  }
  log.info(count ? `开发回包确认 ${count} 次` : '开发次数未确认，按任务状态核对')
  return finishFactoryAction()
}

/**
 * 建造 one ship on the first free dock.
 *
 * A finished ship waiting in a dock still occupies it (`complete`, not `empty`), so "no free dock"
 * usually means "one collect away from a free dock" — especially in the daily chain, where the
 * previous build can be done by the time the next 建造 step comes round.  Collect those first and
 * look again; only a row that is genuinely still building is a refusal.
 */
async function construct(options = {}) {
  const timeoutMs = Number(options.timeoutMs) || 20000
  let free = freeDockIndex()
  let atHub = false
  if (free < 0 && dockStates().slice(0, UI.receive.length).includes('complete')) {
    const collected = await receiveCompleted({ timeoutMs })
    if (!collected.ok) return collected
    if (collected.count) log.info(`没有空闲建造渠，已先收取 ${collected.count} 艘完成舰娘`)
    atHub = true
    free = freeDockIndex()
  }
  if (free < 0 && chainRunning && dockStates().slice(0, UI.docks.length).includes('building')) {
    return { ok: true, waiting: true, reason: '等待建造渠自然完工' }
  }
  if (free < 0 || !UI.docks[free]) return { ok: false, reason: '没有空闲建造渠' }
  if (atHub) {
    // receiveCompleted() leaves the client on the 工廠 hub; re-entering from the port would be a
    // pointless round trip (and a second chance to land on a popup).
    if (!(await waitForFactoryHub())) return { ok: false, reason: '收取后未确认工廠主界面，暂停建造' }
  } else {
    const entered = await goToFactory()
    if (!entered.ok) return entered
  }
  if (dockStates()[free] !== 'empty') return { ok: false, reason: '建造渠状态已变化' }
  const point = UI.docks[free]
  await tap(point, `建造渠 ${free + 1}「選択」`)
  await pacing.pause(1500)
  const response = poi.onceResponse(
    detail => detail && detail.path && detail.path.endsWith('api_req_kousyou/createship'),
    timeoutMs,
  )
  response.catch(() => {})
  await tap(UI.start, '「建造開始」')
  try {
    await response
  } catch (_) {
    return { ok: false, reason: '没有收到建造响应（api_req_kousyou/createship）' }
  }
  log.info(`建造已开始（渠 ${free + 1}）`)
  if (chainRunning && ['fd4-build2', 'fd4-build3'].includes(CHAIN[stepIndex].key)) {
    // createship can arrive just before the kdock list. Never retry a successful build.
    for (let i = 0; i < 12 && !Number(kdock()[free]?.api_complete_time); i++) await pacing.pause(250)
    rememberBuild(free)
  }
  return finishFactoryAction()
}

// Both the hub and the ship reveal keep the same factory API marker. The
// completion badge is fixed even though the ship and its GET tag animate.
const receivePatches = new Map()
function receiveMarker(frame, name, x, y) {
  if (!receivePatches.has(name)) {
    const file = path.join(__dirname, '..', 'assets', 'templates', name + '.png')
    receivePatches.set(name, png.decode(fs.readFileSync(file)))
  }
  const patch = receivePatches.get(name)
  const region = png.crop(frame, x - 10, y - 10, patch.width + 20, patch.height + 20)
  return visionMatch.match(region, patch, { threshold: 0.8, maxResults: 1 }).length > 0
}

/** A frame with real picture content, so a blank mid-paint frame is never acted on. */
function readableFrame(frame) {
  if (!frame || !frame.width || !frame.height) return false
  let min = 255
  let max = 0
  for (let i = 0; i < frame.data.length; i += 4 * 379) {
    const v = frame.data[i]
    if (v < min) min = v
    if (v > max) max = v
  }
  return max - min > 40
}

// An early click can be swallowed by the animation. Dismiss the GET! page and
// require a stable hub before acting on another dock.
//
// Measured live 2026-12-15: the 「新しい艦娘が仲間になりました」 page spends ~6 s on its
// transition (cyan flash → white card → ship CG) before the GET! badge and the name bar finish
// fading in, and the badge sits on top of the ship CG.  Matching the badge template alone failed
// for 北上 — 20 polls went by with the page still up and the step failed with 「收取后未确认回到
// 工廠主界面」, until the 60 s retry dismissed it.  So once a pickup is in flight, any readable
// non-hub frame on the factory screen is that page or its transition: press (300,180) (blank
// artwork on every factory screen, the same press leaveFactory() uses) after letting the
// transition start, with or without a template hit.  Never while the hub shows: there that
// corner is the dock column.
async function waitForReceiveHub(index = null, afterPickup = false) {
  let stable = 0
  let presses = 0
  if (afterPickup) await pacing.pause(1600)
  const polls = afterPickup ? 30 : 20
  for (let poll = 0; poll < polls; poll += 1) {
    bridge.assertNotStopped()
    const frame = await uiAnchors.grabFrame(bridge).catch(() => null)
    const hub = frame && await factoryHubShowing(frame)
    if (hub && (index === null || receiveMarker(frame, 'factory-complete', 621, 196 + index * 120))) {
      stable += 1
      if (stable >= 2) return { ok: true, via: 'factory' }
    } else {
      stable = 0
      const shown = frame && readableFrame(frame)
      const badge = shown && receiveMarker(frame, 'factory-acquired', 977, 493)
      if (shown && !hub && presses < 5 && (badge || poll >= 3)) {
        const current = require('./expedition-flow').apiScreen(1800000).screen
        if (current !== 'factory') return { ok: false, reason: '已离开工廠，停止收取' }
        await tap(UI.dismissPopup, '清除新舰娘获得弹窗')
        presses += 1
        await pacing.pause(1200)
        continue
      }
    }
    await pacing.pause(400)
  }
  return { ok: false, reason: index === null ? '收取后未确认回到工廠主界面' :
    `未识别到建造渠 ${index + 1} 的完了标记，暂停收取` }
}

async function collectOne(index, timeoutMs) {
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const ready = await waitForReceiveHub(index)
    if (!ready.ok) return ready
    const state = dockStates()[index]
    if (state === 'empty') return { ok: true, skipped: true }
    if (state !== 'complete') return { ok: false, reason: '建造渠状态已变化，暂停收取' }
    const maxShips = Number(poi.getBasic().api_max_chara)
    if (maxShips > 0 && Object.keys(poi.getShips()).length >= maxShips) {
      return { ok: false, reason: '舰位已满，请先腾出舰位再收取' }
    }
    const response = poi.onceResponse(detail => {
      if (!detail || !String(detail.path).endsWith('api_req_kousyou/getship')) return false
      const dock = Number(detail.postBody && detail.postBody.api_kdock_id)
      return !dock || dock === index + 1
    }, timeoutMs)
    response.catch(() => {})
    await tap(UI.receive[index], `收取建造渠 ${index + 1} 舰娘（第 ${attempt} 次）`)
    const received = await response.catch(() => null)
    // The response can precede the store update. Missing data must not
    // count as an empty dock, nor trigger another click after a receipt.
    for (let poll = 0; poll < 10; poll += 1) {
      if (Number(kdock()[index]?.api_state) === 0) return waitForReceiveHub(null, true)
      await pacing.pause(300)
    }
    if (received) return { ok: false, reason: `已收到收舰响应，等待建造渠 ${index + 1} 状态刷新` }
  }
  return { ok: false, reason: `建造渠 ${index + 1} 收取未生效，请检查舰位、装备位或弹窗` }
}

function pendingStore() {
  const owner = poi.getBasic()?.api_member_id
  if (!owner) return null
  const key = 'factoryPickups_' + require('crypto').createHash('sha256').update(String(owner)).digest('hex')
  const { settings } = require('./settings')
  return { entries: { ...settings.readData(key, {}) }, save(entries) { settings.writeData(key, entries) } }
}

function rememberBuild(index) {
  const store = pendingStore()
  const dock = kdock()[index]
  const time = Number(dock?.api_complete_time)
  if (!store || !(time > 0)) {
    log.warn('未取得建造完成时间，无法登记后续自动收取')
    return
  }
  store.entries[index] = { time, ship: Number(dock.api_created_ship_id) || 0 }
  store.save(store.entries)
}

function duePickups() {
  const store = pendingStore()
  if (!store) return []
  const due = []
  let changed = false
  const docks = kdock()
  const states = dockStates()
  for (const [key, record] of Object.entries(store.entries)) {
    const index = Number(key)
    const dock = docks[index]
    if (!dock || !UI.receive[index]) continue
    const time = Number(dock.api_complete_time)
    const ship = Number(dock.api_created_ship_id)
    if (states[index] === 'empty' || (time > 0 && time !== record.time) ||
        (ship > 0 && record.ship && ship !== record.ship)) {
      delete store.entries[key]
      changed = true
    } else if (states[index] === 'complete') due.push(index)
  }
  if (changed) store.save(store.entries)
  return due
}

async function collectPending() {
  const cfg = require('./settings').settings.get()
  if (!cfg.master || cfg.dailyCraft?.enabled || isBusy() || !duePickups().length) return { ok: true, waiting: true }
  takeLock()
  try {
    const result = await receiveCompleted({ pendingOnly: true })
    duePickups()
    if (!result.ok) return result
    return await recoverPort()
  } finally {
    releaseLock()
  }
}

async function receiveCompleted(options = {}) {
  const timeoutMs = Number(options.timeoutMs) || 15000
  const entered = await goToFactory({ pickup: options.pendingOnly })
  if (!entered.ok) return entered
  let count = 0
  for (let index = 0; index < UI.receive.length; index += 1) {
    if (dockStates()[index] !== 'complete') continue
    if (options.pendingOnly && !duePickups().includes(index)) continue
    const collected = await collectOne(index, timeoutMs)
    if (!collected.ok) return collected
    if (!collected.skipped) count += 1
  }
  log.info(`已收取 ${count} 艘建造完成的舰娘`)
  return { ok: true, count }
}

/**
 * Is the 解体 list currently in 新着順 (NEW) order?
 *
 * The sort header cycles through several states (Lv, 艦種 icons, NEW).  A template of the NEW
 * button face (`scrap.new`, saved from a verified live frame) tells us which one is showing:
 * match → already NEW, no press needed.  This is what makes the flow press only when needed —
 * pressing while already NEW is what used to re-sort the list and pick the wrong ships.
 */
async function newSortIsActive() {
  try {
    const capture = require('./vision/capture')
    const match = require('./vision/match')
    const template = capture.loadTemplate('scrap.new')
    if (!template) return null // no template captured: state unknown
    const frame = await capture.capture(bridge.getGameWebContents())
    const hits = match.match(frame.image, template, { threshold: 0.78, maxResults: 1 })
    return hits.length > 0
  } catch (_) {
    return null
  }
}

/**
 * Ensure the 解体 list is in 新着順 before selecting rows.
 *
 * The sort button cycles Lv → 艦種 → … → NEW (4 states on the live client).  With a NEW
 * template we detect the state and press at most 4 times to land on NEW, stopping as soon as it
 * matches — so an already-NEW list is left untouched.  If no template was captured we fall
 * back to a single press (the old behaviour), since a wrong ship is worse than a re-sort.
 */
async function ensureNewSort() {
  const active = await newSortIsActive()
  if (active === true) return { ok: true, already: true }
  const maxPresses = active === false ? 4 : 1
  for (let i = 0; i < maxPresses; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    await tap(UI.scrap.sort, `切换解体排序（第 ${i + 1} 次）`)
    // eslint-disable-next-line no-await-in-loop
    await pacing.pause(900)
    // eslint-disable-next-line no-await-in-loop
    const now = await newSortIsActive()
    if (now === true) return { ok: true, presses: i + 1 }
  }
  return { ok: false, reason: '无法切回新着順（NEW 排序）' }
}

/**
 * 解体 the newest `count` ships.
 *
 * The newest ships are the first rows only when the list is in 新着順 (NEW).  ensureNewSort()
 * checks the sort header first and presses it only if the list is in some other order, so an
 * already-NEW list is never re-sorted.
 */
async function scrapNewest(count, options = {}) {
  const timeoutMs = Number(options.timeoutMs) || 20000
  const n = Math.max(1, Math.min(10, Number(count) || 2))
  // Refuse to run if a row point sits on the header checkbox: one press there selects the whole
  // page, and 「解体 2 艘」 would scrap ten.  Measured 01:19: the old rowYs[0] was 163, four pixels
  // above the first row (209) and right on 「全選択」 — the player watched a whole page disappear.
  const onSelectAll = UI.scrap.rowYs.some(gy => Math.abs(gy - UI.scrap.selectAll.gy) <= 8)
  if (onSelectAll) return { ok: false, reason: '解体行坐标落在「全選択」上，拒绝执行' }
  const entered = await goToFactory()
  if (!entered.ok) return entered
  await tap(UI.hub.scrapShips, '「解体」')
  await pacing.pause(1800)
  // Only re-sort when the list is NOT already in 新着順.
  const sort = await ensureNewSort()
  if (!sort.ok) return sort
  await pacing.pause(500)
  const shipsBefore = Object.keys(poi.getShips() || {}).length
  for (let i = 0; i < n; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    await tap({ gx: UI.scrap.rowX, gy: UI.scrap.rowYs[i] }, `选择第 ${i + 1} 行`)
    // eslint-disable-next-line no-await-in-loop
    await pacing.pause(400)
  }
  const response = poi.onceResponse(
    detail => detail && detail.path && detail.path.endsWith('api_req_kousyou/destroyship'),
    timeoutMs,
  )
  response.catch(() => {})
  await tap(UI.scrap.confirm, '「解体する」')
  await pacing.pause(1200)
  // A confirmation dialog covers the list; dismiss it so the flow can leave.
  await tap(UI.scrap.dialogTap, '确认解体')
  await pacing.pause(1000)
  try {
    await response
    // Count the ships that actually left.  The screen gives no read-back of the selection, so this
    // is the only way to notice a press that landed on the header checkbox — the failure that
    // scrapped a whole page used to be reported as 「已解体最新 2 艘」 with ten ships gone.
    const shipsAfter = Object.keys(poi.getShips() || {}).length
    const gone = shipsBefore - shipsAfter
    if (gone !== n) log.warn(`解体数量不对：预期 ${n} 艘，实际少了 ${gone} 艘（解体前 ${shipsBefore}）`)
    else log.info(`已解体最新 ${n} 艘`)
    return { ...(await finishFactoryAction()), count: n, scrapped: gone }
  } catch (_) {
    return { ok: false, reason: '没有收到解体响应（api_req_kousyou/destroyship）' }
  }
}

/**
 * 高速建造 every dock that is still building.
 *
 * An occupied dock's 選択 button becomes 高速建造 in the same place, so the dock points are
 * reused.  Pressing it raises the confirmation dialog 「以下の内容で開始します。よろしいですか？」
 * with 使用する / 高速建造材 N→N-1; 「はい」 must be pressed at UI.speedupConfirm before the API
 * request is actually sent.  Each dock is verified by its state flipping 2 → 3, so a dialog that
 * was not confirmed is reported as a failure rather than silently counted as done.
 */
async function speedupDocks(options = {}) {
  const timeoutMs = Number(options.timeoutMs) || 15000
  const entered = await goToFactory()
  if (!entered.ok) return entered
  const states = dockStates()
  const targets = []
  for (let i = 0; i < UI.docks.length; i += 1) {
    if (states[i] === 'building') targets.push(i)
  }
  if (!targets.length) return { ok: true, skipped: 'nothing-building' }
  for (const index of targets) {
    if (dockStates()[index] !== 'building') continue
    // eslint-disable-next-line no-await-in-loop
    const response = poi.onceResponse(
      detail => detail && detail.path && detail.path.endsWith('api_req_kousyou/speedchange'),
      timeoutMs,
    )
    response.catch(() => {})
    // eslint-disable-next-line no-await-in-loop
    await tap(UI.speedups[index] || UI.speedups[0], `高速建造（渠 ${index + 1}）`)
    // eslint-disable-next-line no-await-in-loop
    await pacing.pause(700)
    // Confirm 「はい」 on the 高速建造材 dialog — without this the request is never sent.
    // eslint-disable-next-line no-await-in-loop
    await tap(UI.speedupConfirm, '高速建造确认「はい」')
    try {
      // eslint-disable-next-line no-await-in-loop
      await response
    } catch (_) {
      // The dock state below is authoritative.  The client sometimes completes the
      // speedup without the speedchange response reaching our listener (as seen live
      // 2026-12-08: state flipped 2→3 but the response timed out).  Fall through to the
      // state check instead of reporting a false failure that stalls the chain.
    }
    // eslint-disable-next-line no-await-in-loop
    await pacing.pause(800)
    // Verify the dock actually completed (api_state 2 → 3); a dialog dismissed by mistake
    // must not be counted as a successful speedup.
    // eslint-disable-next-line no-await-in-loop
    if (dockStates()[index] === 'building') {
      return { ok: false, reason: `渠 ${index + 1} 高速建造后仍处于開発中` }
    }
  }
  log.info(`已对 ${targets.length} 个建造渠使用高速建造`)
  return { ok: true, count: targets.length }
}

/** Locate a quest object by number. */
function questByNo(no) {
  const questData = require('./quest-data')
  return questData.known().find(item => Number(item.no) === Number(no)) || null
}

// Inspect the live board first. A skipped or already-active quest needs no tab click.
async function questListForStep(questFlow) {
  const board = await questFlow.currentBoard()
  return board || questFlow.refreshQuestList()
}

/** Chain steps that work on the 任務 screen — a run of these is worth one visit. */
const QUEST_STEPS = new Set([
  'fd1-accept', 'fd1-claim', 'fd2-accept', 'fd2-claim', 'fd3-accept',
  'fd3-claim', 'fd4-accept', 'fd4-claim', 'fd5-accept', 'fd5-claim',
])

/** True while `runStep` is executing a chain step, so a step may look at what comes next. */
let chainRunning = false

/**
 * Leave 任務 unless the next chain step needs it again.
 *
 * Keeping the screen open across 「提交 FD1 → 接取 FD2 → 接取 FD3」 is what turns those three
 * round trips into one.  Called outside the chain (manual runs, tests) it always leaves, which is
 * the old behaviour.
 */
/**
 * The chain step that follows "this Fd is finished" — i.e. the next Fd's accept.
 *
 * `runStep` jumps a finished Fd straight past its action and claim steps, so the step after
 * `stepIndex` is not where the chain will be: this is.  Without it the flow would leave 任務 in
 * order to walk back into it one tick later.
 */
function keyAfterCollected(no) {
  const at = CHAIN.findIndex(item => item.key === CLAIM_OF[no])
  return at >= 0 && CHAIN[at + 1] ? CHAIN[at + 1].key : null
}

async function leaveQuestIfDone(questFlow, nextKey) {
  if (chainRunning) {
    const next = nextKey ? { key: nextKey } : CHAIN[stepIndex + 1]
    if (next && QUEST_STEPS.has(next.key)) return
  }
  const home = await questFlow.leaveQuestScreen()
  if (home && !home.ok) pendingHome = true
}

/** Accept one quest by number, then leave the quest screen. */
async function acceptByNo(no) {
  const questFlow = require('./quest-flow')
  const questData = require('./quest-data')
  const fresh = await questListForStep(questFlow)
  if (!fresh.ok) return { ok: false, reason: fresh.reason }
  const quest = questByNo(no)
  if (!quest) return { ok: false, reason: `未知任务 #${no}` }
  // State first: pressing a row that is already in progress (or gone) is how the flow used to
  // accept an unrelated quest — the old code fell back to row 0 when the index was missing.
  const found = fresh.quests.find(item => Number(item.no) === Number(no))
  if (!found) {
    // Not on the board at all, so there is nothing to accept *today*: either it was already
    // submitted (the daily chain submits them one after another, and a previous run or the player
    // may have done this one) or it has not been unlocked yet.  Both mean "skip this Fd and look
    // at the next", and the caller does exactly that when the answer is `collected`.
    //
    // Failing here instead is what wedged the chain at 01:06: FD1 had just been submitted, Fd2 had
    // been submitted earlier so #606 was simply gone from the board, and every retry reported
    // 「任务列表里没有 #606」 on a 60 s cooldown — while Fd3 sat there 達成未提交, which is the quest
    // the player was actually waiting for.
    // A skipped Fd still counts as finished, so the chain's next stop is the *next* Fd's accept —
    // stay on the screen for it rather than walking out and back in.
    await leaveQuestIfDone(questFlow, keyAfterCollected(no))
    log.info(`#${no} 不在任务板上（今天已提交或尚未开放），跳过这个日常`)
    return { ok: true, state: 'collected', skipped: 'not-on-board' }
  }
  const state = Number(found.state)
  if (state === questData.STATE.IN_PROGRESS) {
    await leaveQuestIfDone(questFlow)
    return { ok: true, state: 'in-progress', skipped: 'in-progress' }
  }
  if (state === questData.STATE.COMPLETED) {
    // Already finished but never submitted: submit it and report `collected`.  Re-accepting it
    // (an earlier version did) put a finished quest back into 進行中 and blocked the next one.
    //
    // No leaving first: `claimByNo` acts on the screen that is already open, so 達成→提交 costs
    // one visit instead of leaving and immediately coming back.
    const claimed = await claimByNo(no, { nextKey: keyAfterCollected(no) })
    if (!claimed.ok) return claimed
    return { ok: true, state: 'collected' }
  }
  const spot = questFlow.locate(fresh.quests, quest)
  if (!spot) {
    await leaveQuestIfDone(questFlow)
    return { ok: false, reason: `任务列表里没有 #${no}` }
  }
  const tabRead = await questFlow.readTab(spot.tab)
  if (!tabRead.ok) {
    await leaveQuestIfDone(questFlow)
    return { ok: false, reason: tabRead.reason }
  }
  const local = tabRead.quests
    .filter(item => Number(item.type) === Number(quest.type))
    .findIndex(item => Number(item.no) === Number(no))
  if (local < 0) {
    await leaveQuestIfDone(questFlow)
    return { ok: false, reason: `「${spot.tab}」分类里找不到 #${no}` }
  }
  const result = await questFlow.acceptQuest(quest, local)
  await leaveQuestIfDone(questFlow)
  // `acceptQuest` only reports success after the quest really moved to 進行中, so this is the
  // authoritative state — no second read of the (possibly stale) cached board is needed.
  return result.ok ? { ...result, state: 'in-progress' } : result
}

/**
 * Claim one quest's reward by number, then leave the quest screen.
 *
 * @param {number} no quest number
 * @param {{nextKey?: string}} [options] the step that follows, when it is not simply the next one
 *   in the chain (a finished Fd jumps past its action step).
 */
async function claimByNo(no, options = {}) {
  const questFlow = require('./quest-flow')
  const questData = require('./quest-data')
  const fresh = await questListForStep(questFlow)
  if (!fresh.ok) return { ok: false, reason: fresh.reason }
  const quest = questByNo(no)
  if (!quest) return { ok: false, reason: `未知任务 #${no}` }
  const found = fresh.quests.find(item => Number(item.no) === Number(no))
  if (!found) {
    // Gone from the board means it was already collected — that is success, not failure.
    await leaveQuestIfDone(questFlow, options.nextKey)
    return { ok: true, skipped: 'already-collected' }
  }
  if (Number(found.state) !== questData.STATE.COMPLETED) {
    if (no === 607 && chainRunning && CHAIN[stepIndex].key === 'fd3-claim' &&
        Number(found.state) === questData.STATE.IN_PROGRESS) {
      // A claim may run immediately after development or on a later tick.
      // Always leave this visit so a stale list cannot be reused indefinitely.
      await questFlow.dismissArtworkIfCovering()
      await leaveQuestIfDone(questFlow, 'fd3-develop3')
      if (fd3Unconfirmed >= 3) return { ok: false, reason: 'FD3 连续 3 次未确认开发结果，停止追加开发' }
      if (fd3Attempts < 3) return { ok: true, retryDevelopment: true }
      return { ok: false, reason: 'FD3 已达到开发次数上限，稍后重新核对任务，不追加开发' }
    }
    await leaveQuestIfDone(questFlow, options.nextKey)
    return { ok: false, reason: `#${no} 还没有完成（状态 ${found.state}）` }
  }
  const spot = questFlow.locate(fresh.quests, quest)
  if (!spot) {
    await leaveQuestIfDone(questFlow, options.nextKey)
    return { ok: false, reason: `任务列表里没有 #${no}` }
  }
  const tabRead = await questFlow.readTab(spot.tab)
  if (!tabRead.ok) {
    await leaveQuestIfDone(questFlow, options.nextKey)
    return { ok: false, reason: tabRead.reason }
  }
  const local = tabRead.quests
    .filter(item => Number(item.type) === Number(quest.type))
    .findIndex(item => Number(item.no) === Number(no))
  if (local < 0) {
    await leaveQuestIfDone(questFlow, options.nextKey)
    return { ok: false, reason: `「${spot.tab}」分类里找不到 #${no}` }
  }
  const result = await questFlow.claimReward(quest, local)
  await leaveQuestIfDone(questFlow, options.nextKey)
  return result
}

/**
 * The chain, in the order the player described it.
 *
 * `wait` steps are non-blocking: while a build is still running they report `waiting` and
 * the engine retries the same step on a later tick.
 */
const CHAIN = [
  { key: 'fd1-accept', label: '接取 FD1', run: () => acceptByNo(605) },
  { key: 'fd1-develop', label: '開発 1 次', run: () => develop({ concentrated: false }) },
  { key: 'fd1-claim', label: '提交 FD1', run: () => claimByNo(605) },

  { key: 'fd2-accept', label: '接取 FD2', run: () => acceptByNo(606) },
  { key: 'fd2-build', label: '建造 1 艘', run: () => construct() },
  { key: 'fd2-claim', label: '提交 FD2', run: () => claimByNo(606) },

  { key: 'fd3-accept', label: '接取 FD3', run: () => acceptByNo(607) },
  { key: 'fd3-develop3', label: '集中開発 3 次', run: () => develop({ concentrated: true }) },
  { key: 'fd3-claim', label: '提交 FD3', run: () => claimByNo(607) },

  { key: 'fd4-accept', label: '接取 FD4', run: () => acceptByNo(608) },
  { key: 'fd4-build1', label: '建造 1 艘（先）', run: () => construct() },
  { key: 'fd4-speedup', label: '两个建造位高速建造', run: () => speedupDocks() },
  {
    key: 'fd4-wait',
    label: '等待两艘建造完成',
    run: () => (anyBuilding() ? { ok: true, waiting: true, reason: '还有建造在进行' } : { ok: true }),
  },
  { key: 'fd4-receive', label: '收取建造完成的舰娘', run: () => receiveCompleted() },
  { key: 'fd4-build2', label: '再建造 1 艘', run: () => construct() },
  { key: 'fd4-build3', label: '再建造 1 艘', run: () => construct() },
  { key: 'fd4-claim', label: '提交 FD4', run: () => claimByNo(608) },

  { key: 'fd5-accept', label: '接取 FD5', run: () => acceptByNo(609) },
  { key: 'fd5-scrap', label: '解体最新 2 艘', run: () => scrapNewest(2) },
  { key: 'fd5-claim', label: '提交 FD5', run: () => claimByNo(609) },
]

let stepIndex = 0
let started = false
let pendingHome = false
// A newly accepted FD3 can use a batch. On resume the percentage marker
// cannot distinguish zero from one, so verify progress after each single.
let fd3Single = false
let fd3Attempts = 0
let fd3Unconfirmed = 0

function startFd3(single) {
  fd3Single = single
  fd3Attempts = 0
  fd3Unconfirmed = 0
}

/**
 * Where the chain should resume from, read from the live quest states.
 *
 * The player's case: Fd1 is already 達成 but not submitted — the chain must start at the
 * claim, not re-run the accept and the 開発.  For each Fd quest:
 *
 *   state 3 (達成)      → its claim step
 *   state 2 (進行中)    → its action step (Fd4 special-cased on the dock state)
 *   state 1 (未接取)    → its accept step
 *   not on the board    → already collected, look at the next quest
 */
function detectStage() {
  const questData = require('./quest-data')
  const board = questData.known()
  // After a client reload the quest board is empty until the 任務 screen is opened once.
  // Reading that as "every quest collected" is what made the chain announce 全部完成 and switch
  // itself off the moment it was enabled; start from the top instead and let the accept step
  // refresh the list and skip what is already done.
  if (!board || !board.length) return 0
  const stateOf = no => {
    const quest = board.find(item => Number(item.no) === Number(no))
    return quest ? Number(quest.state) : 0
  }
  const indexOf = key => CHAIN.findIndex(step => step.key === key)
  const stages = [
    { no: 605, accept: 'fd1-accept', action: 'fd1-develop', claim: 'fd1-claim' },
    { no: 606, accept: 'fd2-accept', action: 'fd2-build', claim: 'fd2-claim' },
    { no: 607, accept: 'fd3-accept', action: 'fd3-develop3', claim: 'fd3-claim' },
    { no: 608, accept: 'fd4-accept', action: 'fd4-build1', claim: 'fd4-claim' },
    { no: 609, accept: 'fd5-accept', action: 'fd5-scrap', claim: 'fd5-claim' },
  ]
  for (const stage of stages) {
    const state = stateOf(stage.no)
    if (state === questData.STATE.COMPLETED) return indexOf(stage.claim)
    if (state === questData.STATE.IN_PROGRESS) {
      // Fd4 spans several actions.  Pick the next move from the live dock state so a
      // restart/resume lands on the right step:
      //   - a finished ship waiting (api_state 3) → collect it first
      //   - BOTH docks building  → right after 建造 1 艘, time for the one 高速建造
      //   - otherwise            → the first build
      //
      // 高速建造 belongs ONLY to the first build.  After 收取, build2/build3 leave just ONE
      // dock building, so that case deliberately falls through to the action step and never
      // resumes into fd4-speedup.  (`api_progress_flag` is a percentage marker, not a build
      // count, so it cannot be used to tell these phases apart.)
      if (stage.no === 608) {
        const states = dockStates()
        if (states.some(s => s === 'complete')) return indexOf('fd4-receive')
        if (states.filter(s => s === 'building').length >= 2) return indexOf('fd4-speedup')
      }
      return indexOf(stage.action)
    }
    if (state === questData.STATE.UNSELECTED) return indexOf(stage.accept)
    // 0: not on the board — already collected, or not yet available; move on.
  }
  return CHAIN.length
}

/** Point the chain at the stage the game is actually in. */
async function resume() {
  // The cached board can be stale or simply lack the Fd quests (a reload keeps an old list), and
  // "not on the board" would then read as "collected".  Pull a fresh list first so the stage is
  // decided from what the client really has.
  const questFlow = require('./quest-flow')
  const fresh = await questFlow.refreshQuestList().catch(() => ({ ok: false }))
  if (!fresh.ok) {
    // No fresh list: the cached one cannot be trusted to say "done".  Start from the top; the
    // accept steps read the real state and skip whatever is already finished.
    stepIndex = 0
    started = true
    log.warn('工廠日常：任务列表刷新失败，从第 1 步开始（按实际状态跳过已完成）')
    return progress()
  }
  stepIndex = detectStage()
  if (CHAIN[stepIndex]?.key === 'fd3-develop3') startFd3(true)
  if (!CHAIN[stepIndex] || !QUEST_STEPS.has(CHAIN[stepIndex].key)) {
    const home = await questFlow.leaveQuestScreen()
    pendingHome = Boolean(home && !home.ok)
  }
  started = true
  log.info(`工廠日常：从第 ${Math.min(stepIndex + 1, CHAIN.length)} 步继续（${CHAIN[stepIndex] ? CHAIN[stepIndex].label : '全部完成'}）`)
  return progress()
}

/**
 * What each accept step must have achieved before the chain may move on.
 *
 * This is the hard guarantee the player asked for: Fd1 must really be 進行中 before the flow
 * goes anywhere near 工廠.  `acceptQuest` already waits for the state change, but a row that
 * was already in progress (or a press that did nothing) used to advance anyway; the guard
 * re-reads the live state and refuses to move on if it is not what the step claims.
 *
 * Claims are deliberately not guarded: `claimReward` already waits for the quest to leave the
 * board, and `questData.known()` can still report the old COMPLETED state for a moment after a
 * successful collect — guarding on that stale copy failed a claim that had in fact worked.
 */
const CLAIM_OF = { 605: 'fd1-claim', 606: 'fd2-claim', 607: 'fd3-claim', 608: 'fd4-claim', 609: 'fd5-claim' }

const STEP_GUARDS = {
  'fd1-accept': { no: 605, want: 'in-progress' },
  'fd2-accept': { no: 606, want: 'in-progress' },
  'fd3-accept': { no: 607, want: 'in-progress' },
  'fd4-accept': { no: 608, want: 'in-progress' },
  'fd5-accept': { no: 609, want: 'in-progress' },
}


function homeRetry() {
  const reason = '本步已完成，下一轮仅重试返回母港'
  log.warn(reason)
  return { ok: true, waiting: true, step: 'return-home', reason }
}

// A running chain keeps the client between steps, including build timers,
// error backoff and the gap between receiving ships and scrapping them.
// A quest queue already enabled before the first step retains its priority.
function ownsClient(cfg) {
  if (!cfg.dailyCraft?.enabled || progress().done) return false
  return started || isBusy() || !cfg.questChain?.enabled
}

function progress() {
  return { index: stepIndex, total: CHAIN.length, step: pendingHome ? 'return-home' : CHAIN[stepIndex] ? CHAIN[stepIndex].key : null, done: !pendingHome && stepIndex >= CHAIN.length }
}

function reset() {
  stepIndex = 0
  started = false
  pendingHome = false
  startFd3(false)
}

function retryFd3() {
  fd3Single = true
  stepIndex = CHAIN.findIndex(item => item.key === 'fd3-develop3')
  log.info('FD3 仍在进行中，下一步普通开发 1 次后重新核对')
  return pendingHome ? homeRetry() : { ok: true, step: 'fd3-claim', retryDevelopment: true }
}

/**
 * Run the current step and any immediate factory reward. Commit each success independently.
 *
 * @returns {Promise<{ok: boolean, waiting?: boolean, done?: boolean, step?: string, reason?: string}>}
 */
async function runStep(options = {}) {
  if (isBusy()) return { ok: false, reason: '工廠日常流程已在执行' }
  const live = require('./settings').settings.get()
  if (!live.master && !options.manual) return { ok: false, reason: '总开关已关闭，未执行' }
  takeLock()
  manualRun = Boolean(options.manual)
  try {
    if (!started) await resume()
    if (pendingHome) {
      const home = await recoverPort()
      if (!home.ok) return { ok: false, step: 'return-home', reason: home.reason || '尚未回到母港' }
      pendingHome = false
      return { ok: true, step: 'return-home', done: stepIndex >= CHAIN.length }
    }
    if (stepIndex >= CHAIN.length) return { ok: true, done: true }
    const step = CHAIN[stepIndex]
    // Quest steps navigate to 任務 themselves; only the factory actions enter 工廠, and they do it
    // inside `develop` / `construct` / `scrapNewest`.  Navigating here for every step is what sent the
    // flow into 工廠 before Fd1 was even accepted.
    chainRunning = true
    const result = await step.run()
    if (result?.retryDevelopment) return retryFd3()
    if (result && result.waiting) {
      log.info(`工廠日常：${step.label}（${result.reason || '等待中'}）`)
      return { ok: true, waiting: true, step: step.key, reason: result.reason }
    }
    if (!result || !result.ok) {
      log.warn(`工廠日常：${step.label} 失败 —— ${(result && result.reason) || '未知原因'}`)
      return { ok: false, step: step.key, reason: (result && result.reason) || '未知原因' }
    }
    // Keep the completed action committed even if navigation needs another tick.
    if (result.home && !result.home.ok) pendingHome = true
    // Never advance into the factory on an accept that did not actually take.  The accept step
    // reports the state it verified against the freshly read list; re-reading the cached board
    // here failed accepts that had in fact succeeded (the cache lags behind the client).
    if (STEP_GUARDS[step.key]) {
      if (result.state === 'collected') {
        // It was finished and is now submitted — skip this quest's action and claim steps and go
        // straight to the next quest's accept.
        const claimKey = CLAIM_OF[STEP_GUARDS[step.key].no]
        const claimAt = CHAIN.findIndex(item => item.key === claimKey)
        stepIndex = claimAt >= 0 ? claimAt + 1 : stepIndex + 1
        log.info(`工廠日常：${step.label} 时该任务已完成并提交，跳到第 ${Math.min(stepIndex + 1, CHAIN.length)} 步`)
        if (pendingHome) return homeRetry()
        return { ok: true, step: step.key, skipped: 'collected', done: stepIndex >= CHAIN.length }
      }
      if (result.state !== 'in-progress') {
        log.warn(`工廠日常：${step.label} 后仍未确认为進行中，停在本步`)
        return { ok: false, step: step.key, reason: '接取后未确认为進行中，未进入下一步' }
      }
      if (step.key === 'fd3-accept') startFd3(result.skipped === 'in-progress')
    }
    if (step.key !== 'fd3-develop3') log.info(`工廠日常：${step.label} 完成`)
    stepIndex += 1
    if (result.openClaim) {
      const claim = CHAIN[stepIndex]
      const exit = await leaveFactory({ keepQuest: true })
      if (!exit.ok) return { ok: false, step: claim.key, reason: exit.reason }
      if (exit.via === 'quest') {
        const reward = await claim.run()
        if (reward.retryDevelopment) return retryFd3()
        if (!reward.ok) {
          log.warn(`工廠日常：${claim.label} 失败 —— ${reward.reason}`)
          return { ...reward, step: claim.key }
        }
        log.info(`工廠日常：${claim.label} 完成`)
        stepIndex += 1
      }
    }
    if (pendingHome) return homeRetry()
    return { ok: true, step: step.key, done: stepIndex >= CHAIN.length }
  } finally {
    chainRunning = false
    releaseLock()
    manualRun = false
  }
}

module.exports = {
  UI,
  CHAIN,
  isBusy,
  ownsClient,
  goToFactory,
  leaveFactory,
  develop,
  construct,
  receiveCompleted,
  duePickups,
  collectPending,
  speedupDocks,
  newSortIsActive,
  ensureNewSort,
  scrapNewest,
  acceptByNo,
  claimByNo,
  dockStates,
  findConcentrateSwitch,
  setConcentrate,
  freeDockIndex,
  anyBuilding,
  runStep,
  reset,
  progress,
  detectStage,
  resume,
}

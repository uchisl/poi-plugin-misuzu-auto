'use strict'

/**
 * The quest screen's layout, and the two actions it offers.
 *
 * Measured from the client, not guessed:
 *
 *   - 任務 is the bottom-bar button at (850, 75); its box is 780,45–893,98.
 *   - The category list is a vertical strip down the left: 全部 at y=200, then one tab
 *     every ~44px (進行中, 日常, 週常, 月常, 単発, その他).
 *   - Five rows per page, and **the row itself is the button** — there is no separate
 *     accept or reward control to aim at, so pressing the third row of a page both
 *     accepts an unaccepted quest and collects a finished one.
 *   - The pager is the same one the 編成 picker uses, in the same place and with the same
 *     numbering, though its current-page highlight is drawn slightly dimmer here.
 *
 * Because a row is the button, the only thing image recognition has to do is *navigate*:
 * find the screen, pick the category, turn to the page.  What each row contains is decided
 * from `api_get_member/questlist`, which is far more reliable than reading five rows of
 * Japanese text off a screenshot.
 */

/** The 任務 button's centre, in game coordinates. */
const QUEST_ENTRY = { gx: 850, gy: 75, box: { left: 780, top: 45, right: 893, bottom: 98 } }

/**
 * Where to tap to dismiss the artwork that covers the quest list on entry.
 *
 * Opening the quest screen draws a full-height illustration down the right-hand side.  The
 * list is already there underneath, but the illustration swallows any click aimed at it, so
 * the first tap after opening must land somewhere with nothing on it.  (100, 550) is that
 * spot: below the last category tab (y=460), left of the rows (which are centred on x=600)
 * and clear of the artwork.  An earlier choice, (400, 660), sat on the fifth row and
 * accepted a quest nobody asked for.
 */
const QUEST_DISMISS_TAP = { gx: 100, gy: 550 }

/** How long the dismissal animation takes, plus a margin. */
const QUEST_DISMISS_MS = 2500

/**
 * How long to let the screen settle before pressing anything on it.
 *
 * The list packet proves the screen opened but not that it finished drawing, and this screen reports
 * nothing else — a category switch sends no request and no response.  Measured: a press sent as soon
 * as the list arrived was swallowed by the artwork still animating in, the category never changed, and
 * the flow then read the previous tab's rows.
 */
const QUEST_SETTLE_MS = 1500

/**
 * Where to tap to dismiss the confirmation dialog that follows an accept or a collect.
 *
 * Accepting a quest and collecting a reward both put a dialog over the list.  It has to be dismissed
 * before the next row can be pressed, or that press lands on the dialog instead of the list — which,
 * in a batch, means the second quest silently does not get taken.
 *
 * (600, 600) was given by the player.  It sits inside the dialog's own area.
 */
const QUEST_CONFIRM_TAP = { gx: 600, gy: 600 }

/** How long the confirmation dialog takes to clear once tapped. */
const QUEST_CONFIRM_MS = 1200

/**
 * How long to wait after pressing a completed quest before dismissing its dialog.
 *
 * The dialog animates in.  Tapped too early, the press lands on the list underneath and the quest stays
 * marked COMPLETED with the reward unclaimed — measured as "#402 状态没有变成 null（当前 3）".
 */
const QUEST_CONFIRM_DELAY_MS = 2000

/**
 * The quest screen's own 母港 button.
 *
 * It is in the bottom-left corner of *this* screen, not the port's 母港 button — which
 * sits at (107, 386) and does not exist here.  Pressing the port's coordinate on the quest
 * screen does nothing, so a navigation run that found itself on 任務 could never leave.
 */
const QUEST_HOME = { gx: 100, gy: 695 }

/**
 * The category strip.  `type` is the `api_type` each tab corresponds to, for the tabs
 * that map to one; the others (`all`, `inProgress`) are filtered views rather than a
 * quest type.
 */
const QUEST_TABS = [
  { key: 'all', label: '全部', gx: 100, gy: 200, type: null },
  { key: 'inProgress', label: '進行中', gx: 100, gy: 245, type: null },
  { key: 'daily', label: '日常', gx: 100, gy: 285, type: 1 },
  { key: 'weekly', label: '週常', gx: 100, gy: 330, type: 2 },
  { key: 'monthly', label: '月常', gx: 100, gy: 375, type: 3 },
  // `api_type: 4` is what the 単発 (one-shot) quests report, confirmed against the live
  // list: the single-shot composition quests all carry type 4.
  { key: 'once', label: '単発', gx: 100, gy: 420, type: 4 },
  { key: 'other', label: 'その他', gx: 100, gy: 460, type: 6 },
]

/**
 * Row centres, one per slot on a page.
 *
 * The spacing is not even — the first gap is 120px and the rest are 95–100px — so the
 * positions are listed rather than computed from a pitch.  Assuming a constant pitch put
 * presses on the wrong row from the second one on.
 */
const QUEST_ROWS = [
  { gx: 600, gy: 200 },
  { gx: 600, gy: 320 },
  { gx: 600, gy: 415 },
  { gx: 600, gy: 515 },
  { gx: 600, gy: 615 },
]

/** How many quests fit on one page. */
const ROWS_PER_PAGE = QUEST_ROWS.length

/**
 * The pager strip, in the same five-slot arrangement as the ship picker.
 *
 * The positions were measured separately from the picker's because they are *not* the same
 * screen's geometry: the quest pager is wider apart (roughly 82px between slots, and not
 * evenly: 530, 610, 695, 775, 855) and sits slightly lower.  Assuming the picker's numbers
 * put every cell on the gap between two digits.
 *
 * The current-page highlight is drawn a little dimmer here than in the picker, which the
 * shared reader tolerates because it looks for a green cast rather than a brightness.
 */
const QUEST_PAGER = {
  xs: [530, 610, 695, 775, 855],
  y: 695,
  cellHalfW: 20,
  cellTop: 678,
  cellH: 30,
}

/** The row a 0-based index sits on. */
function rowPoint(index) {
  return QUEST_ROWS[index % ROWS_PER_PAGE] || QUEST_ROWS[0]
}

/** The page (1-based) a 0-based index sits on. */
function pageOf(index) {
  return Math.floor(index / ROWS_PER_PAGE) + 1
}

/** The tab entry for a key, or null. */
function tab(key) {
  return QUEST_TABS.find(item => item.key === key) || null
}

/** The tab that shows a given `api_type`, falling back to 全部. */
function tabForType(type) {
  const match = QUEST_TABS.find(item => item.type === Number(type))
  return match || tab('all')
}

module.exports = {
  QUEST_ENTRY,
  QUEST_DISMISS_TAP,
  QUEST_DISMISS_MS,
  QUEST_SETTLE_MS,
  QUEST_CONFIRM_TAP,
  QUEST_CONFIRM_MS,
  QUEST_CONFIRM_DELAY_MS,
  QUEST_HOME,
  QUEST_TABS,
  QUEST_ROWS,
  ROWS_PER_PAGE,
  QUEST_PAGER,
  rowPoint,
  pageOf,
  tab,
  tabForType,
}

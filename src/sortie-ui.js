'use strict'

/**
 * The sortie screens, in the vocabulary of 非提助手 so the two can be compared directly.
 *
 * The keys are named after that program's coordinate keys (`Sortie_map1`, `Sortie_form1`, …)
 * rather than invented here: it makes "did we port this faithfully?" a question with an
 * answer, and a coordinate measured for one can be dropped straight into the other.
 *
 * The 海域 list is the one place where a simple row grid does not describe the screen.
 * Its first page is a 2×2 picture grid (1-1 … 1-4); after one page turn the layout changes
 * to a single column of three (1-5 …).  Both layouts are therefore stored explicitly
 * rather than derived from a pitch.
 */

/** A point, or `null` when it has not been measured. */
const P = (gx, gy) => ({ gx, gy })

const SORTIE_UI = {
  /** 母港 → 出撃 (the port's menu opener) */
  portSortie: P(300, 380),

  /** 出撃 menu → 出撃 (the "go to sea" button; a 100×100 area around it is clickable) */
  sortie: P(350, 330),

  /**
   * First page of the area list: four pictures in a 2×2 grid.
   * Index 0..3 are 1-1, 1-2, 1-3, 1-4.
   */
  mapGrid: [P(400, 300), P(900, 300), P(400, 500), P(900, 500)],

  /**
   * Every later page: a single column of three pictures starting at 1-5.
   * Index 0..2 of that page are the next three areas.
   */
  mapColumn: [P(660, 270), P(660, 410), P(660, 550)],

  /** the page-turn button of the area list (moves to the column layout) */
  mapNextPage: P(1080, 415),

  /** 「決定」 after picking an area, which opens the fleet selector */
  mapDecide: P(1015, 665),

  /** fleet tabs on the fleet-select screen */
  fleetTabs: {
    1: P(545, 170),
    2: P(588, 170),
    3: P(630, 170),
    4: P(680, 170),
  },

  /** 「出撃」 after picking a fleet — the client answers with an api call */
  start: P(930, 665),

  /** formation buttons, as drawn (単縦 / 複縦 / 輪形 / 梯形 / 単横) */
  formations: {
    1: P(670, 277),
    2: P(866, 277),
    3: P(1065, 277),
    4: P(773, 515),
    5: P(968, 515),
  },

  /**
   * 拉烟 button on the formation screen, to the left of 梯形阵.  Press it before the formation
   * when the node calls for smoke; the client lights it up to confirm.
   */
  smoke: P(645, 520),

  /**
   * The safe spot used to page through battle results.
   *
   * After a battle the client wants a few taps to walk through the result screens (the
   * count varies — a drop adds one), and the same spot is used to clear the compass
   * animation after 進撃.  Rather than counting taps, the flow taps here until the screen
   * it is on changes, which is what actually matters.
   *
   * Moved from (200, 100) to (900, 600) at the player's request.
   */
  battleTap: P(900, 600),

  /** 進撃 / 撤退 on the battle-result screen */
  advance: P(436, 357),
  retreat: P(763, 357),
}

/** Formation names, indexed the way the game labels them. */
const FORMATIONS = {
  1: '単縦陣',
  2: '複縦陣',
  3: '輪形陣',
  4: '梯形陣',
  5: '単横陣',
}

/**
 * How the 進撃 / 撤退 choice looks, used to tell it apart from the screens before it.
 *
 * The buttons are the same pale blue as the sea; what marks them out is the **white text**
 * on them.  Measured on the live screen over an 81×81 patch centred on each button:
 *
 *   進撃 (430,360)  2640 near-white pixels (40%)
 *   撤退 (760,360)  2726 near-white pixels (41%)
 *   sea  (several)     0 near-white pixels
 *
 * Counting near-white pixels separates the two sides by a factor of thousands, so the
 * threshold has a huge margin.  Both buttons must show text, which also separates this
 * screen from the battle report drawn just before it.  The screen is static, so a positive
 * reading stays true — that is what makes it usable as a wait condition.
 */
const ADVANCE_LOOK = {
  /** half-size of the sampled patch, in game pixels */
  half: 40,
  /** a pixel this bright on every channel is part of the button's text */
  whiteChannel: 200,
  /** how many such pixels a button patch shows (measured 2600+, 0 at sea) */
  minWhitePixels: 150,
}

/**
 * How a formation button looks, used to tell the formation screen apart from everything
 * else.
 *
 * The buttons are wide rectangles on a teal panel: measured over a 36×36 patch centred on
 * each one, the average colour is about (90, 148, 143) and 57–66% of the pixels have green
 * and blue clearly above red.  There is nothing else on screen with that shape and colour,
 * and — unlike waiting a fixed time — this cannot be fooled by a slow load: the sortie sits
 * on the formation screen until a button is pressed, so the screen is either there or not.
 *
 * Detection asks for a majority of the five, so one button being highlighted or dimmed does
 * not break it.
 */
const FORMATION_LOOK = {

  /**
   * The prompt the screen prints: 「陣形を選択してください」.
   *
   * Neither signal works alone, and both mistakes were measured:
   *
   *   - the teal buttons alone fire on the sea chart (4 of 5 measured there), so colour
   *     cannot distinguish the two;
   *   - the prompt line alone fires during the transition into a node, where a momentary
   *     frame reads a few hundred white pixels — the flow then pressed the formation point
   *     four seconds after 出撃, before the screen could exist, and the press was lost.
   *
   * Both together do identify it.  The band is also the *lower half* of the text (y 614–642)
   * for a third reason: a battle result screen draws light content in y 590–612 of the same
   * columns (913 white pixels measured), which made the formation screen look like it was
   * still up after a successful press, and the flow retried on a battle already under way.
   * Below y 614 the two are clean apart — battle screen 0, formation prompt ~1200.
   */
  /** half-size of the sampled patch, in game pixels */
  half: 18,
  /** how far green and blue must exceed red for a pixel to count as teal */
  tealMargin: 20,
  /** the proportion of a patch that must be teal for it to look like a button (measured 0.57–0.66) */
  minTealRatio: 0.4,
  /**
   * How many of the five buttons are required *in addition to* the prompt.
   *
   * The prompt alone is not enough: during the transition into a node a momentary frame can
   * read enough white pixels, and the flow then pressed the formation point long before the
   * screen existed.  The buttons alone are not enough either — the sea chart shows teal
   * panels of its own.  Both together do identify the screen.
   */
  requiredTeal: 3,
  label: { x0: 407, x1: 766, y0: 614, y1: 642 },
  /** white pixels the label shows in that lower band (measured ~1200) */
  minLabelWhite: 250,
  /** a pixel this bright on every channel counts as part of the text */
  labelWhiteChannel: 200,
}

/** How many areas fit on the first page, and on every later page. */
const MAPS_FIRST_PAGE = 4
const MAPS_PER_PAGE = 3

/**
 * The point for the `index`-th area (0-based) in the whole list.
 *
 * @param {number} index 0-based position, so 0 is 1-1 and 4 is 1-5
 * @returns {{point: object|null, page: number, onPage: number}}
 */
function mapPoint(index) {
  const i = Number(index)
  if (!Number.isFinite(i) || i < 0) return { point: null, page: 0, onPage: 0 }
  if (i < MAPS_FIRST_PAGE) {
    return { point: SORTIE_UI.mapGrid[i] || null, page: 1, onPage: i }
  }
  const later = i - MAPS_FIRST_PAGE
  const page = Math.floor(later / MAPS_PER_PAGE) + 2 // page 2 is the first column page
  const onPage = later % MAPS_PER_PAGE
  return { point: SORTIE_UI.mapColumn[onPage] || null, page, onPage }
}

/** The point for fleet `n` (1-based). */
function fleetPoint(fleetId) {
  return SORTIE_UI.fleetTabs[Number(fleetId)] || null
}

/** The point for formation `n` (1-based). */
function formationPoint(formationId) {
  return SORTIE_UI.formations[Number(formationId)] || null
}

/** Every key the flow needs before it will run a sortie at all. */
function missing() {
  const out = []
  for (const key of ['portSortie', 'sortie', 'mapDecide', 'start', 'advance', 'retreat', 'battleTap', 'smoke']) {
    if (!SORTIE_UI[key]) out.push(key)
  }
  if (!SORTIE_UI.mapGrid.every(Boolean)) out.push('mapGrid')
  if (!SORTIE_UI.mapColumn.every(Boolean)) out.push('mapColumn')
  if (!SORTIE_UI.mapNextPage) out.push('mapNextPage')
  for (const id of [1, 2, 3, 4]) if (!SORTIE_UI.fleetTabs[id]) out.push(`fleetTabs.${id}`)
  for (const id of [1, 2, 3, 4, 5]) if (!SORTIE_UI.formations[id]) out.push(`formations.${id}`)
  return out
}

/** Is the layout complete enough to sortie? */
function ready() {
  return missing().length === 0
}

module.exports = {
  SORTIE_UI,
  FORMATIONS,
  FORMATION_LOOK,
  ADVANCE_LOOK,
  MAPS_FIRST_PAGE,
  MAPS_PER_PAGE,
  mapPoint,
  fleetPoint,
  formationPoint,
  missing,
  ready,
}

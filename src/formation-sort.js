'use strict'

/**
 * Which way the ship picker is sorted, read from the button itself.
 *
 * The picker's row numbers only mean anything relative to a known order, and the player can change
 * that order at any time by clicking the sort button — which cycles through six modes.  Assuming
 * the order was the mistake that made a composition write the wrong ship: the client was sorting
 * by 新着 while the row index was computed for 等级降序, so the second slot came out as 阿武隈改二
 * instead of 球磨改.
 *
 * Each mode draws a different glyph on the same button at (1160, 199), so the mode is identified by
 * matching against the six pictures rather than assumed.  Measured over a full cycle, the correct
 * picture scores 0.994–1.000 while the runner-up never exceeds 0.79 — a wide enough gap to act on.
 */

const fs = require('fs')
const path = require('path')
const png = require('./vision/png')
const { match } = require('./vision/match')
const bridge = require('./bridge')
const uiAnchors = require('./ui-anchors')
const pacing = require('./pacing')
const { log } = require('./log')

/** How closely a sort picture has to match to be believed. */
const SORT_SCORE = 0.9

/** The button that cycles the order. */
const SORT_BUTTON = { gx: 1160, gy: 199 }

const SORT_DIR = path.join(__dirname, '..', 'assets', 'sort')

/**
 * The six modes, in the order the button cycles them.
 *
 * The order is not used to predict anything — clicking is verified by reading the button back —
 * but it documents what the cycle looks like, which is what a failure report is read against.
 */
const SORT_MODES = ['新着', '损伤', '时间', '疲劳', '等级', '舰种']

/** The one this flow wants: level descending, which is what `rosterOrder` reproduces. */
const WANTED_MODE = '等级'

/** How many presses are needed to come back around, plus one for the read-back. */
const MAX_PRESSES = SORT_MODES.length + 1

let cache = null

/** The six pictures, loaded once; `false` when any is missing. */
function sortTemplates() {
  if (cache !== null) return cache
  try {
    const out = []
    for (const mode of SORT_MODES) {
      const file = path.join(SORT_DIR, `${mode}.png`)
      if (!fs.existsSync(file)) {
        log.warn(`排序按钮模板缺失：assets/sort/${mode}.png`)
        cache = false
        return null
      }
      out.push({ mode, image: png.decode(fs.readFileSync(file)) })
    }
    cache = out
  } catch (err) {
    log.warn(`排序按钮模板读取失败：${err.message}`)
    cache = false
    return null
  }
  return cache
}

/**
 * Read the current sort mode off a frame.
 *
 * Both the winner and the runner-up are returned: a report of "sorted by 等级" is only worth
 * trusting when the runner-up was well behind.
 *
 * @param {object} frame
 * @returns {{mode: string|null, score: number, runnerUp: string|null, runnerUpScore: number}}
 */
function readSortMode(frame) {
  const templates = sortTemplates()
  if (!templates || !frame) return { mode: null, score: 0, runnerUp: null, runnerUpScore: 0 }
  const scored = templates.map(({ mode, image }) => {
    const hits = match(frame, image, { threshold: SORT_SCORE, maxResults: 1 })
    return { mode, score: hits.length ? hits[0].score : 0 }
  })
  scored.sort((a, b) => b.score - a.score)
  const best = scored[0]
  const second = scored[1]
  return {
    mode: best.score >= SORT_SCORE ? best.mode : null,
    score: Number(best.score.toFixed(4)),
    runnerUp: second ? second.mode : null,
    runnerUpScore: second ? Number(second.score.toFixed(4)) : 0,
  }
}

/** The same, off a fresh screenshot. */
async function currentSortMode(frame) {
  const image = frame || (await uiAnchors.grabFrame(bridge).catch(() => null))
  return readSortMode(image)
}

/**
 * Press the sort button until the picker is sorted by level.
 *
 * Every press is verified by reading the button back, so a press that did not register is retried
 * rather than counted.  Six presses must be enough — the button cycles through six modes — so
 * running out means the button moved or the read is wrong, and the caller should refuse to place
 * ships on an order it cannot confirm.
 *
 * @param {{manual?: boolean, expect?: string}} [options]
 * @returns {Promise<{ok: boolean, mode?: string, presses?: number, reason?: string}>}
 */
async function forceSortMode(options = {}) {
  const wanted = options.expect || WANTED_MODE
  const templates = sortTemplates()
  if (!templates) return { ok: false, reason: '排序按钮模板缺失，无法确认排序方式' }

  let seen = await currentSortMode()
  if (seen.mode === wanted) {
    return { ok: true, mode: wanted, presses: 0 }
  }

  for (let press = 1; press <= MAX_PRESSES; press += 1) {
    // eslint-disable-next-line no-await-in-loop
    await bridge.clickGameDirect(SORT_BUTTON.gx, SORT_BUTTON.gy, {
      source: `排序按钮 ${press}/${MAX_PRESSES}`,
      force: true,
      manual: Boolean(options.manual),
    })
    // eslint-disable-next-line no-await-in-loop
    await pacing.pause(1100)
    // eslint-disable-next-line no-await-in-loop
    seen = await currentSortMode()
    if (seen.mode === wanted) {
      log.info(`排序已切到「${wanted}」，按了 ${press} 次`)
      return { ok: true, mode: wanted, presses: press }
    }
  }

  return {
    ok: false,
    presses: MAX_PRESSES,
    reason: `按了 ${MAX_PRESSES} 次仍不是「${wanted}」（最后读到「${seen.mode || '未知'}」${seen.score}）`,
  }
}


/* ------------------------------------------------------------------ the type filters */

/**
 * Fill colours of a filter button, measured on the live screen.
 *
 * The two are ~53 apart in RGB, far enough that nearest-colour is unambiguous and no threshold has
 * to be tuned.  A confidence is reported anyway so a half-drawn frame can be rejected rather than
 * read as "off".
 */
const FILTER_ON = { r: 237, g: 223, b: 203 }
const FILTER_OFF = { r: 197, g: 194, b: 185 }

/** How many samples to average across a button, to survive a single stray pixel. */
const FILTER_SAMPLES = 5

/** Mean colour of a small patch centred on a point. */
function patchColour(frame, gx, gy, half) {
  const { data, width, height } = frame
  const size = Math.max(1, Number(half) || 2)
  let r = 0
  let g = 0
  let b = 0
  let n = 0
  for (let y = gy - size; y <= gy + size; y += 1) {
    if (y < 0 || y >= height) continue
    for (let x = gx - size; x <= gx + size; x += 1) {
      if (x < 0 || x >= width) continue
      const i = (y * width + x) * 4
      r += data[i]
      g += data[i + 1]
      b += data[i + 2]
      n += 1
    }
  }
  if (!n) return null
  return { r: Math.round(r / n), g: Math.round(g / n), b: Math.round(b / n) }
}

/** Which state a colour is closest to, and how sure that is. */
function classify(colour) {
  if (!colour) return { on: false, confidence: 0, colour: { r: 0, g: 0, b: 0 } }
  const dist = target =>
    Math.sqrt(
      (colour.r - target.r) ** 2 + (colour.g - target.g) ** 2 + (colour.b - target.b) ** 2,
    )
  const onDist = dist(FILTER_ON)
  const offDist = dist(FILTER_OFF)
  const nearest = Math.min(onDist, offDist)
  const furthest = Math.max(onDist, offDist)
  return {
    on: onDist < offDist,
    // 1 when exactly on a known colour, 0 when halfway between the two
    confidence: furthest > 0 ? (furthest - nearest) / furthest : 0,
    colour,
    onDist,
    offDist,
  }
}

/**
 * Read the eight ship-type filter buttons, and the master switch beside them.
 *
 * Accepts either an explicit list of x centres (`xs`) or an inclusive span (`first`/`last`).
 * The buttons are not evenly spaced — each is as wide as its label — so the explicit list is what
 * the caller normally passes; the span form exists because the earlier probe scripts used it.
 *
 * @param {object} frame
 * @param {{xs?: number[], y?: number, first?: number, last?: number, count?: number, master?: object, half?: number}} [geometry]
 * @returns {{buttons: Array, masterColour: object, masterSaysAllOn: boolean, masterConfidence: number}|null}
 */
function readFilterBar(frame, geometry = {}) {
  if (!frame || !frame.data) return null
  const count = Number(geometry.count) || 8
  const y = Number(geometry.y) || 170

  let xs = Array.isArray(geometry.xs) ? geometry.xs.slice(0, count) : null
  if (!xs || xs.length < count) {
    // fall back to a span, splitting it evenly — only correct when the caller measured even spacing
    const first = Number(geometry.first)
    const last = Number(geometry.last)
    if (!Number.isFinite(first) || !Number.isFinite(last) || count < 2) return null
    const step = (last - first) / (count - 1)
    xs = Array.from({ length: count }, (_, i) => Math.round(first + step * i))
  }

  const half = Number(geometry.half) || 2
  const buttons = xs.map((gx, index) => {
    const colour = patchColour(frame, Math.round(gx), y, half)
    const state = classify(colour)
    return { index, on: state.on, confidence: state.confidence, colour: state.colour }
  })

  // the master switch says "all on" or "all off"; its fill is not a reliable indicator on its own,
  // which is why the per-button colours above are treated as the truth and this is only a cross-check
  const master = geometry.master
  let masterColour = { r: 0, g: 0, b: 0 }
  let masterSaysAllOn = false
  let masterConfidence = 0
  if (master && Number.isFinite(Number(master.gx)) && Number.isFinite(Number(master.gy))) {
    masterColour = patchColour(frame, Math.round(master.gx), Math.round(master.gy), half) || masterColour
    const state = classify(masterColour)
    masterSaysAllOn = state.on
    masterConfidence = state.confidence
  }

  return { buttons, masterColour, masterSaysAllOn, masterConfidence }
}

module.exports = {
  SORT_SCORE,
  FILTER_ON,
  FILTER_OFF,
  readFilterBar,
  SORT_BUTTON,
  SORT_MODES,
  WANTED_MODE,
  sortTemplates,
  readSortMode,
  currentSortMode,
  forceSortMode,
}

'use strict'

/**
 * Reading the ship picker's two pieces of hidden state: which order it is sorted in, and which of
 * the eight type filters are on.
 *
 * Both are read from the screen because neither is in poi's data — and both matter, because a row
 * index computed for the wrong order or the wrong filter points at the wrong ship.  That is not
 * hypothetical: with the client sorted by 新着 while the index was computed for 等级降序, a
 * composition asked for 球磨改 in slot 2 and got 阿武隈改二.
 */

const fs = require('fs')
const path = require('path')
const png = require('./vision/png')
const { match } = require('./vision/match')
const bridge = require('./bridge')
const uiAnchors = require('./ui-anchors')
const pacing = require('./pacing')
const { log } = require('./log')

/* ------------------------------------------------------------------ the sort order */

/**
 * Where the sort label is drawn.
 *
 * Measured live: the label's top-left corner lands at (1122, 180) while the button itself is around
 * (1160, 200) — the text sits up and to the left of the button centre.  The window is a little
 * larger than the label so small shifts are fine.
 */
const SORT_WINDOW = { gx: 1158, gy: 199, halfW: 85, halfH: 48 }

/**
 * The button that cycles the order.  One press moves to the next of six orders; there is no menu.
 */
const SORT_BUTTON = { gx: 1160, gy: 199 }

/** Template files, keyed by the order they represent. */
const SORT_TEMPLATES = {
  newest: '新着.png',
  level: '等级.png',
  type: '舰种.png',
  damage: '损伤.png',
  repair: '时间.png',
  fatigue: '疲劳.png',
}

/**
 * How well a label has to match to be believed.
 *
 * Measured over a full cycle of the button: the active label scores 0.994–1.000 while the
 * runner-up never exceeds 0.787, so this sits comfortably between the two.
 */
const SORT_SCORE = 0.9

/** How much better the winner has to be than the runner-up, so a tie is reported as "not sure". */
const SORT_MARGIN = 0.15

/** The order this flow wants: level descending, which is what `rosterOrder` reproduces. */
const WANTED_ORDER = 'level'

/** How many presses are needed to come back around, plus one for the read-back. */
const MAX_PRESSES = Object.keys(SORT_TEMPLATES).length + 1

const TEMPLATE_DIR_CANDIDATES = [
  path.join(__dirname, '..', 'assets', 'sort'),
  path.join('D:', 'dsh-work', '编队'),
]

let cache = null

function templateDir() {
  for (const dir of TEMPLATE_DIR_CANDIDATES) {
    try {
      if (fs.existsSync(path.join(dir, SORT_TEMPLATES.level))) return dir
    } catch (_) {
      /* candidate missing; try the next */
    }
  }
  return null
}

/**
 * Load and cache the six label templates.
 *
 * @returns {Array<{key: string, image: object}>|null}
 */
function loadTemplates() {
  if (cache) return cache
  const dir = templateDir()
  if (!dir) {
    log.warn('排序模板缺失：找不到「编队」截图目录')
    return null
  }
  const out = []
  for (const key of Object.keys(SORT_TEMPLATES)) {
    const file = path.join(dir, SORT_TEMPLATES[key])
    try {
      out.push({ key, image: png.decode(fs.readFileSync(file)) })
    } catch (err) {
      log.warn(`排序模板 ${SORT_TEMPLATES[key]} 读取失败：${err.message}`)
    }
  }
  cache = out.length ? out : null
  return cache
}

/** Crop the search window out of a full frame. */
function windowOf(frame) {
  const x = Math.max(0, SORT_WINDOW.gx - SORT_WINDOW.halfW)
  const y = Math.max(0, SORT_WINDOW.gy - SORT_WINDOW.halfH)
  const w = Math.min(frame.width - x, SORT_WINDOW.halfW * 2)
  const h = Math.min(frame.height - y, SORT_WINDOW.halfH * 2)
  return png.crop(frame, x, y, w, h)
}

/**
 * Which sort order is on screen?
 *
 * @param {object} frame full 1200×720 frame
 * @returns {{key: string, score: number, ranking: Array<{key: string, score: number}>}|null}
 */
function readSortOrder(frame) {
  const templates = loadTemplates()
  if (!templates || !frame) return null
  const region = windowOf(frame)
  const ranking = templates.map(template => {
    const hits = match(region, template.image, { threshold: 0.4, maxResults: 1 })
    return { key: template.key, score: hits.length ? hits[0].score : 0 }
  })
  ranking.sort((a, b) => b.score - a.score)
  const best = ranking[0]
  const runnerUp = ranking[1] ? ranking[1].score : 0
  return {
    key: best.key,
    score: best.score,
    // a real label separates clearly from the others; a tie means "not sure"
    confident: best.score >= SORT_SCORE && best.score - runnerUp >= SORT_MARGIN,
    ranking,
  }
}

/** The order on a fresh frame. */
async function currentSortOrder() {
  const frame = await uiAnchors.grabFrame(bridge).catch(() => null)
  if (!frame) return null
  return readSortOrder(frame)
}

/**
 * Press the sort button until the picker is sorted by level.
 *
 * Every press is verified by reading the label back, so a press that did not register is retried
 * rather than counted.  Six presses must be enough — the button cycles through six orders — so
 * running out means the label moved or the read is wrong, and the caller should refuse to place
 * ships on an order it cannot confirm.
 *
 * @param {{manual?: boolean, expect?: string}} [options]
 * @returns {Promise<{ok: boolean, order?: string, presses?: number, reason?: string}>}
 */
async function forceSortOrder(options = {}) {
  const wanted = options.expect || WANTED_ORDER
  if (!loadTemplates()) return { ok: false, reason: '排序模板缺失，无法确认排序方式' }

  const first = await currentSortOrder()
  if (first && first.confident && first.key === wanted) {
    return { ok: true, order: wanted, presses: 0 }
  }

  let seen = first
  for (let press = 1; press <= MAX_PRESSES; press += 1) {
    // eslint-disable-next-line no-await-in-loop
    await bridge.clickGameDirect(SORT_BUTTON.gx, SORT_BUTTON.gy, {
      source: `排序按钮 ${press}/${MAX_PRESSES}`,
      force: true,
      manual: Boolean(options.manual),
    })
    // eslint-disable-next-line no-await-in-loop
    await bridge.hoverAway().catch(() => {})
    // eslint-disable-next-line no-await-in-loop
    await pacing.pause(1100)
    // eslint-disable-next-line no-await-in-loop
    seen = await currentSortOrder()
    if (seen && seen.confident && seen.key === wanted) {
      log.info(`排序已切到「${wanted}」，按了 ${press} 次`)
      return { ok: true, order: wanted, presses: press }
    }
  }

  return {
    ok: false,
    presses: MAX_PRESSES,
    reason: `按了 ${MAX_PRESSES} 次仍不是「${wanted}」（最后读到「${seen ? seen.key : '读不到'}」${
      seen ? seen.score.toFixed(3) : 0
    }）`,
  }
}

/* ------------------------------------------------------------------ the type filters */

/**
 * Filter-button colours, measured from the running client.
 *
 * The eight type buttons are warm cream when enabled and duller grey when disabled; the master
 * switch is neutral grey only when *every* button is on, and teal as soon as one is off.  Comparing
 * against these exact values is far more reliable than template matching, which could not tell the
 * two bar states apart (1.000 vs 0.985).
 */
const FILTER_COLORS = {
  buttonOn: { r: 237, g: 223, b: 203 },
  buttonOff: { r: 197, g: 194, b: 185 },
  masterAllOn: { r: 173, g: 173, b: 173 },
  masterSomeOff: { r: 83, g: 178, b: 165 },
}

/** Euclidean distance between two RGB triples. */
function colorDistance(a, b) {
  const dr = a.r - b.r
  const dg = a.g - b.g
  const db = a.b - b.b
  return Math.sqrt(dr * dr + dg * dg + db * db)
}

/** Average colour of a small patch centred on a point. */
function patchColor(frame, gx, gy, halfW = 6, halfH = 6) {
  const patch = png.crop(
    frame,
    Math.max(0, Math.round(gx - halfW)),
    Math.max(0, Math.round(gy - halfH)),
    halfW * 2,
    halfH * 2,
  )
  let r = 0
  let g = 0
  let b = 0
  let n = 0
  for (let i = 0; i < patch.data.length; i += 4) {
    r += patch.data[i]
    g += patch.data[i + 1]
    b += patch.data[i + 2]
    n += 1
  }
  return n ? { r: Math.round(r / n), g: Math.round(g / n), b: Math.round(b / n) } : { r: 0, g: 0, b: 0 }
}

/**
 * The most common colour in a patch — the button's flat background.
 *
 * An average is useless here: the centre of each filter button carries an icon and a label, so the
 * mean lands somewhere between the fill and the ink and matched neither reference colour.  The modal
 * value is the fill itself, which is exactly what the two reference colours describe.
 */
function patchModalColor(frame, gx, gy, halfW = 10, halfH = 3) {
  const patch = png.crop(
    frame,
    Math.max(0, Math.round(gx - halfW)),
    Math.max(0, Math.round(gy - halfH)),
    halfW * 2,
    halfH * 2,
  )
  const counts = new Map()
  for (let i = 0; i < patch.data.length; i += 4) {
    const key = `${patch.data[i]},${patch.data[i + 1]},${patch.data[i + 2]}`
    counts.set(key, (counts.get(key) || 0) + 1)
  }
  let bestKey = null
  let bestCount = 0
  for (const [key, count] of counts) {
    if (count > bestCount) {
      bestKey = key
      bestCount = count
    }
  }
  if (!bestKey) return { r: 0, g: 0, b: 0 }
  const [r, g, b] = bestKey.split(',').map(Number)
  return { r, g, b, share: bestCount / Math.max(1, patch.data.length / 4) }
}

/**
 * Read the whole filter bar: which of the eight type buttons are on.
 *
 * The buttons are as wide as their labels, so they are *not* evenly spaced and their centres are
 * supplied explicitly.  Each is sampled 12 px above its centre, on the flat band that carries no
 * icon or text, and the modal colour there is compared against the two measured reference fills.
 *
 * Accepts either an explicit list of centres (`xs`) or an inclusive span (`first`/`last`); the span
 * form exists because the earlier probe scripts used it, and splitting a span evenly is only right
 * when the spacing really is even, which it is not here.
 *
 * @param {object} frame full 1200×720 frame
 * @param {{xs?: number[], y?: number, first?: number, last?: number, count?: number, master?: {gx: number, gy: number}}} geometry
 */
function readFilterBar(frame, geometry = {}) {
  if (!frame || !frame.data) return null
  const count = Number(geometry.count) || 8
  const y = Number(geometry.y) || 170

  let xs = Array.isArray(geometry.xs) ? geometry.xs.slice(0, count) : null
  if (!xs || xs.length < count) {
    const first = Number(geometry.first)
    const last = Number(geometry.last)
    if (!Number.isFinite(first) || !Number.isFinite(last) || count < 2) return null
    const step = (last - first) / (count - 1)
    xs = Array.from({ length: count }, (_, i) => Math.round(first + step * i))
  }

  const buttons = []
  for (let i = 0; i < count; i += 1) {
    const gx = xs[i]
    // 12 px above the centre: that band is plain fill, while the centre row carries the icon
    const colour = patchModalColor(frame, gx, y - 12, 12, 2)
    const toOn = colorDistance(colour, FILTER_COLORS.buttonOn)
    const toOff = colorDistance(colour, FILTER_COLORS.buttonOff)
    buttons.push({
      index: i,
      gx,
      colour,
      on: toOn < toOff,
      confidence: Math.abs(toOn - toOff),
    })
  }
  const master = geometry.master
  const masterColour = master ? patchModalColor(frame, master.gx, master.gy, 8, 8) : null
  const toAllOn = masterColour ? colorDistance(masterColour, FILTER_COLORS.masterAllOn) : Infinity
  const toSomeOff = masterColour ? colorDistance(masterColour, FILTER_COLORS.masterSomeOff) : Infinity
  return {
    buttons,
    allOn: buttons.every(button => button.on),
    anyOn: buttons.some(button => button.on),
    masterColour,
    masterSaysAllOn: toAllOn < toSomeOff,
    masterConfidence: Math.abs(toAllOn - toSomeOff),
  }
}

module.exports = {
  SORT_WINDOW,
  SORT_BUTTON,
  SORT_TEMPLATES,
  SORT_SCORE,
  SORT_MARGIN,
  WANTED_ORDER,
  MAX_PRESSES,
  FILTER_COLORS,
  templateDir,
  loadTemplates,
  readSortOrder,
  currentSortOrder,
  forceSortOrder,
  colorDistance,
  patchColor,
  patchModalColor,
  readFilterBar,
}

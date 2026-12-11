'use strict'

/**
 * Reading the page numbers of the ship-list pager.
 *
 * The pager shows five consecutive page numbers and the current page is highlighted,
 * so the bar alone is enough to know exactly where we are: if the highlighted cell is
 * slot *k* and shows page *p*, then slot 1 shows *p − (k − 1)*, and every other slot
 * follows from that.  That makes paging verifiable — click a slot, re-read, and the
 * numbers must have moved as predicted — instead of the blind scrolling that silently
 * did nothing.
 *
 * Digits are recognised by template matching against glyphs captured from this client.
 * The font is fixed, so one template per digit is enough; the templates are measured at
 * 12–14 × 19 px and separate cleanly (self-match 1.00, worst cross-match 0.63).
 */

const fs = require('fs')
const path = require('path')
const png = require('./vision/png')
const { match } = require('./vision/match')
const { log } = require('./log')

/** Where the five page cells sit. */
const PAGER = {
  xs: [760, 812, 864, 918, 968],
  y: 676,
  /** crop box around a cell; digits are drawn inside this window */
  cellHalfW: 16,
  cellTop: 660,
  cellH: 30,
}

const TEMPLATE_DIR = path.join(__dirname, '..', 'assets', 'pager')

let cache = null

/**
 * Load the digit templates from `assets/pager`, keyed by the digit they show.
 *
 * @returns {Array<{digit: string, image: object}>|null}
 */
/**
 * Tighten an image to its ink.
 *
 * Digit positions inside a cell wander by a pixel or two, and a fixed crop makes the
 * match fail on that alone: one cell scored 1.00 while its neighbour, same font, scored
 * 0.48.  Every glyph — template and candidate alike — is therefore cut to its own ink
 * box before comparison.
 */
function tightToInk(image, cut) {
  const limit = typeof cut === 'number' ? cut : inkCut(image)
  let minX = image.width
  let maxX = -1
  let minY = image.height
  let maxY = -1
  for (let y = 0; y < image.height; y += 1) {
    for (let x = 0; x < image.width; x += 1) {
      const i = (y * image.width + x) * 4
      const l = 0.299 * image.data[i] + 0.587 * image.data[i + 1] + 0.114 * image.data[i + 2]
      if (l < limit) {
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (y < minY) minY = y
        if (y > maxY) maxY = y
      }
    }
  }
  if (maxX < 0) return null
  return png.crop(image, minX, minY, maxX - minX + 1, maxY - minY + 1)
}

/**
 * Flatten an image's colour cast.
 *
 * The current page is drawn on a teal highlight and the rest on warm grey, so the same
 * digit measures quite differently in the two states — the highlighted "6" scored only
 * 0.55 against a template taken from a normal cell.  Subtracting the mean and dividing by
 * the spread leaves pure glyph shape, identical in both states.
 */
function normalise(image) {
  const count = image.width * image.height
  let sum = 0
  let sumSq = 0
  for (let i = 0; i < image.data.length; i += 4) {
    const l = 0.299 * image.data[i] + 0.587 * image.data[i + 1] + 0.114 * image.data[i + 2]
    sum += l
    sumSq += l * l
  }
  const mean = sum / count
  const spread = Math.sqrt(Math.max(1, sumSq / count - mean * mean))
  const out = Buffer.alloc(image.width * image.height * 4)
  for (let i = 0; i < image.data.length; i += 4) {
    const l = 0.299 * image.data[i] + 0.587 * image.data[i + 1] + 0.114 * image.data[i + 2]
    const v = Math.max(0, Math.min(255, Math.round(((l - mean) / spread) * 64 + 128)))
    out[i] = v
    out[i + 1] = v
    out[i + 2] = v
    out[i + 3] = 255
  }
  return { width: image.width, height: image.height, data: out }
}

function loadDigits() {
  if (cache) return cache
  if (!fs.existsSync(TEMPLATE_DIR)) {
    log.warn('页码数字模板缺失：assets/pager 不存在')
    return null
  }
  const out = []
  for (const file of fs.readdirSync(TEMPLATE_DIR)) {
    if (!file.endsWith('.png')) continue
    const digit = path.basename(file, '.png')
    if (!/^[1-9]$/.test(digit)) continue
    try {
      const tight = tightToInk(png.decode(fs.readFileSync(path.join(TEMPLATE_DIR, file))))
      // same fixed grid as the candidates, so a template cut at 13×19 still matches a
      // glyph the client drew at 13×18
      if (tight) out.push({ digit, image: resample(normalise(tight), GLYPH_W, GLYPH_H) })
    } catch (err) {
      log.warn(`页码模板 ${file} 读取失败：${err.message}`)
    }
  }
  cache = out.length ? out : null
  return cache
}

/** Crop one page cell out of a frame. */
/**
 * Crop one page cell out of a frame.
 *
 * The geometry is a parameter because the same pager is drawn in more than one screen —
 * the ship picker and the quest list use the identical numbering and the identical
 * highlight, but sit at different coordinates.  Defaulting to the picker keeps the
 * existing call sites unchanged.
 *
 * @param {object} frame captured game frame
 * @param {number} slot 0-based cell
 * @param {{xs: number[], cellHalfW: number, cellTop: number, cellH: number}} [layout]
 */
function cellImage(frame, slot, layout) {
  const geo = layout || PAGER
  const gx = geo.xs[slot]
  if (gx === undefined) return null
  return png.crop(frame, gx - geo.cellHalfW, geo.cellTop, geo.cellHalfW * 2, geo.cellH)
}

/**
 * Is this cell the highlighted (current) page?
 *
 * The two pagers mark the current page differently, so both forms are recognised:
 *
 * - **Ship picker**: the cell's *background* turns teal, so the whole cell is greener.
 * - **Quest screen**: only the *digit* is recoloured — light blue rather than black — and
 *   the background is untouched.  Measured: current-page ink is (184, 205, 205), the others
 *   (165, 158, 149).  Averaging the whole cell cannot see that at all, because the fill
 *   dominates; the ink pixels have to be looked at on their own.
 *
 * So the test looks at the darkest pixels of the cell (the digit itself) and asks whether
 * blue is at least on par with red.  Black text has R > G > B; the blue text has G ≈ B > R.
 */
function isHighlighted(image) {
  // background: the whole cell is tinted (the picker's style)
  let r = 0
  let g = 0
  let b = 0
  let n = 0
  for (let i = 0; i < image.data.length; i += 4) {
    r += image.data[i]
    g += image.data[i + 1]
    b += image.data[i + 2]
    n += 1
  }
  if (n && g / n > r / n + 1.5) return true

  // ink: the digit itself is tinted (the quest screen's style)
  const pixels = []
  for (let i = 0; i < image.data.length; i += 4) {
    pixels.push({ r: image.data[i], g: image.data[i + 1], b: image.data[i + 2] })
  }
  if (!pixels.length) return false
  pixels.sort((a, c) => a.r + a.g + a.b - (c.r + c.g + c.b))
  // the darkest ~12% is the glyph; taking more would start including the fill
  const ink = pixels.slice(0, Math.max(4, Math.floor(pixels.length * 0.12)))
  let ir = 0
  let ib = 0
  for (const px of ink) {
    ir += px.r
    ib += px.b
  }
  const count = ink.length
  // light blue: blue clearly above red.  Black text sits at b < r, so the two never overlap.
  return ib / count > ir / count + 8
}

/**
 * Read one cell as an integer.
 *
 * A cell holds one digit, or two when the number reaches 10.  Two-digit cells are split
 * at the widest gap of empty columns between the glyphs, so "10" becomes 1 and 0 without
 * needing a zero template — this client never shows a leading zero.
 *
 * @returns {number} the page number, or 0 when it could not be read
 */
/**
 * Is this pixel ink, relative to the cell's own background?
 *
 * A fixed brightness cut does not work: the highlighted cell is drawn on teal, where a
 * digit's strokes are only ~40 levels darker than the fill, and a cut tuned for the warm
 * grey cells either misses them or swallows the highlight's own border — which is how a
 * highlighted "4" ended up 16×25 instead of 13×19 and matched "1".
 */
function inkCut(image) {
  const lums = []
  for (let i = 0; i < image.data.length; i += 4) {
    lums.push(0.299 * image.data[i] + 0.587 * image.data[i + 1] + 0.114 * image.data[i + 2])
  }
  lums.sort((a, b) => a - b)
  const background = lums[Math.floor(lums.length * 0.75)] // upper quartile: the fill
  return background - Math.max(18, (background - lums[0]) * 0.35)
}

function readCell(image) {
  const templates = loadDigits()
  if (!templates || !image) return 0
  const cut = inkCut(image)

  // ink columns, used both to detect a two-digit cell and to split it
  const columnInk = []
  for (let x = 0; x < image.width; x += 1) {
    let ink = 0
    for (let y = 0; y < image.height; y += 1) {
      const i = (y * image.width + x) * 4
      const l = 0.299 * image.data[i] + 0.587 * image.data[i + 1] + 0.114 * image.data[i + 2]
      if (l < cut) ink += 1
    }
    columnInk.push(ink)
  }
  const inked = columnInk.map((ink, x) => (ink > 0 ? x : -1)).filter(x => x >= 0)
  if (!inked.length) return 0
  const firstInk = inked[0]
  const lastInk = inked[inked.length - 1]
  const span = lastInk - firstInk + 1

  const digitWidth = 15 // one glyph; two-digit cells are clearly wider
  const groups = []
  if (span > digitWidth + 4) {
    // find the emptiest column near the middle to split on
    let best = -1
    let bestInk = Infinity
    for (let x = firstInk + 6; x <= lastInk - 6; x += 1) {
      if (columnInk[x] < bestInk) {
        bestInk = columnInk[x]
        best = x
      }
    }
    groups.push([firstInk, best - 1], [best + 1, lastInk])
  } else {
    groups.push([firstInk, lastInk])
  }

  let text = ''
  for (const [from, to] of groups) {
    // cut the candidate to its own ink, exactly like the templates, then put both on the
    // same fixed grid so a size difference between two screens cannot break the comparison
    const slice = png.crop(image, from, 0, Math.max(1, to - from + 1), image.height)
    const glyph = glyphOf(slice, cut)
    if (!glyph) return 0
    let bestDigit = ''
    let bestScore = 0
    for (const template of templates) {
      const hits = match(glyph, template.image, { threshold: 0.35, maxResults: 1 })
      const score = hits.length ? hits[0].score : 0
      if (score > bestScore) {
        bestScore = score
        bestDigit = template.digit
      }
    }
    if (bestScore < 0.6 || !bestDigit) return 0
    text += bestDigit
  }
  const value = Number(text)
  return Number.isFinite(value) ? value : 0
}

/**
 * Resample a grayscale-ish image to a fixed size.
 *
 * The digits on two different screens are NOT drawn at the same size: the pager in the ship
 * picker renders 13×19, the one on the quest screen 13×18, and the templates were cut from
 * the picker.  `match` refuses a template taller than the image it is looking in, so a
 * one-pixel difference returned an empty result — every cell read as 0.  Comparing shapes
 * on a fixed grid removes the whole class of problem.
 *
 * @param {object} image RGBA or already-normalised image
 * @param {number} width target width
 * @param {number} height target height
 */
function resample(image, width, height) {
  const out = Buffer.alloc(width * height * 4)
  const sx = image.width / width
  const sy = image.height / height
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      // box sample the source pixels that fall inside this target pixel
      const x0 = Math.floor(x * sx)
      const x1 = Math.max(x0 + 1, Math.floor((x + 1) * sx))
      const y0 = Math.floor(y * sy)
      const y1 = Math.max(y0 + 1, Math.floor((y + 1) * sy))
      let sum = 0
      let count = 0
      for (let py = y0; py < y1 && py < image.height; py += 1) {
        for (let px = x0; px < x1 && px < image.width; px += 1) {
          const i = (py * image.width + px) * 4
          sum += 0.299 * image.data[i] + 0.587 * image.data[i + 1] + 0.114 * image.data[i + 2]
          count += 1
        }
      }
      const v = count ? sum / count : 0
      const o = (y * width + x) * 4
      out[o] = v
      out[o + 1] = v
      out[o + 2] = v
      out[o + 3] = 255
    }
  }
  return { width, height, data: out }
}

/** The grid every digit is compared on, chosen to sit between the two renderings. */
const GLYPH_W = 12
const GLYPH_H = 18

/**
 * Prepare a glyph for comparison: cut to its ink, flatten the colour cast, resample.
 *
 * @param {object} image
 * @param {number} [cut] ink threshold override
 */
function glyphOf(image, cut) {
  const tight = tightToInk(image, cut)
  if (!tight) return null
  return resample(normalise(tight), GLYPH_W, GLYPH_H)
}
/**
 * Locate the five pager cells from the frame itself.
 *
 * The fixed `xs` assume every page number is one digit wide.  The moment the bar shows 10+ the
 * cells widen and the row shifts, so a click on the old coordinate lands a cell or two off — the
 * measured 迅鯨 failure: targeting page 36 by its stale x selected page 34's neighbour, and every
 * "next page" press advanced by an unpredictable amount.  This scans the pager band for digit ink,
 * merges the two glyphs of a two-digit number, fills in the highlighted cell (its digit is white on
 * teal, so it carries no dark ink), and returns five evenly spaced centres derived from what is
 * actually drawn.
 *
 * @param {object} frame captured game frame ({width,height,data} RGBA)
 * @param {{xs: number[], cellHalfW: number, cellTop: number, cellH: number}} [layout]
 * @returns {number[]|null} five cell centres, or null when the band cannot be read
 */
function detectCellCenters(frame, layout) {
  const geo = layout || PAGER
  if (!frame || !frame.data || !frame.width) return null
  const W = frame.width
  const y0 = geo.cellTop
  const y1 = Math.min(frame.height, geo.cellTop + geo.cellH)
  if (y1 <= y0) return null
  const searchLeft = Math.max(0, geo.xs[0] - geo.cellHalfW - 24)
  const searchRight = Math.min(W - 1, geo.xs[geo.xs.length - 1] + geo.cellHalfW + 90)
  if (searchRight - searchLeft < 60) return null

  const cols = new Array(W).fill(0)
  for (let x = searchLeft; x <= searchRight; x += 1) {
    let dark = 0
    for (let y = y0; y < y1; y += 1) {
      const i = (y * W + x) * 4
      const lum = 0.299 * frame.data[i] + 0.587 * frame.data[i + 1] + 0.114 * frame.data[i + 2]
      if (lum < 110) dark += 1
    }
    cols[x] = dark
  }

  const runs = []
  let inRun = false
  let start = 0
  for (let x = searchLeft; x <= searchRight; x += 1) {
    if (cols[x] >= 1) {
      if (!inRun) {
        inRun = true
        start = x
      }
    } else if (inRun) {
      inRun = false
      if (x - start >= 3) runs.push([start, x - 1])
    }
  }
  if (inRun) runs.push([start, searchRight])
  if (runs.length < 2) return null

  // Merge the glyphs of a multi-digit number: "11" is two 1s ~16px apart, "12" a 1 and a 2. The
  // gap inside a number (≤16px) is far smaller than a cell gap (~52px), so 22 separates them
  // cleanly. A threshold of 7 was too tight — every two-digit page split into two runs, the count
  // came out wrong, and detection gave up and fell back to the drifting fixed coordinates.
  const merged = []
  for (const r of runs) {
    const last = merged[merged.length - 1]
    if (last && r[0] - last[1] <= 22) last[1] = r[1]
    else merged.push([r[0], r[1]])
  }
  let centers = merged.map(r => Math.round((r[0] + r[1]) / 2))
  if (centers.length < 2) return null

  const medianStep = list => {
    const gaps = []
    for (let i = 1; i < list.length; i += 1) gaps.push(list[i] - list[i - 1])
    gaps.sort((a, b) => a - b)
    return gaps.length ? gaps[Math.floor(gaps.length / 2)] : 0
  }
  let step = medianStep(centers)
  if (!(step >= 24 && step <= 90)) return null

  // A highlighted cell draws a white digit, so it leaves no dark run — it is a missing centre, seen
  // as a gap about twice the normal step.  Fill it back in so the five cells stay aligned.
  if (centers.length === 4) {
    let maxGap = 0
    let maxAt = 0
    for (let i = 1; i < centers.length; i += 1) {
      const g = centers[i] - centers[i - 1]
      if (g > maxGap) {
        maxGap = g
        maxAt = i
      }
    }
    if (maxGap > step * 1.6) {
      centers.splice(maxAt, 0, Math.round((centers[maxAt - 1] + centers[maxAt]) / 2))
      step = medianStep(centers)
    }
  }
  if (centers.length !== 5) return null

  // rebuild five exactly-even centres from the measured left edge and step
  const left = centers[0]
  return [0, 1, 2, 3, 4].map(i => Math.round(left + i * step))
}

/**
 * Read the whole pager.
 *
 * The five numbers are consecutive, and that property repairs a bad read: a digit drawn
 * on the teal highlight is occasionally mistaken for another (a highlighted "4" matched
 * "1" at 0.71), but the run must be n, n+1, … n+4.  So the bar is read cell by cell, the
 * start value that explains the most cells is chosen, and any disagreeing cell is
 * replaced by its predicted value.  One uncertain digit stops being a failure.
 *
 * Cell geometry comes from `detectCellCenters` when the frame allows it, because the fixed `xs`
 * drift once page numbers reach two digits; the fixed layout is the fallback.
 *
 * @param {object} frame captured game frame
 * @param {{xs: number[], cellHalfW: number, cellTop: number, cellH: number}} [layout]
 *   geometry override; the ship picker's is the default
 * @returns {{cells: number[], currentSlot: number, currentPage: number, leftPage: number, xs?: number[]}|null}
 */
function readPager(frame, layout) {
  const base = layout || PAGER
  if (!frame || !loadDigits()) return null
  const detected = detectCellCenters(frame, base)
  const geo = detected ? { ...base, xs: detected } : base
  const raw = []
  let currentSlot = -1
  for (let slot = 0; slot < geo.xs.length; slot += 1) {
    const image = cellImage(frame, slot, geo)
    raw.push(readCell(image))
    if (isHighlighted(image)) currentSlot = slot
  }

  // choose the start value that the most cells agree with
  let leftPage = 0
  let bestSupport = 0
  for (let slot = 0; slot < raw.length; slot += 1) {
    const value = raw[slot]
    if (!value) continue
    const start = value - slot
    if (start < 1) continue
    let support = 0
    for (let i = 0; i < raw.length; i += 1) if (raw[i] && raw[i] === start + i) support += 1
    if (support > bestSupport) {
      bestSupport = support
      leftPage = start
    }
  }
  if (!bestSupport) return { cells: raw, currentSlot, currentPage: 0, leftPage: 0, xs: geo.xs }

  const cells = raw.map((_value, i) => leftPage + i)
  const currentPage = currentSlot >= 0 ? leftPage + currentSlot : 0
  return { cells, currentSlot, currentPage, leftPage, raw, xs: geo.xs }
}

/**
 * Which slot would have to be clicked to reach `targetPage` from the current bar.
 *
 * @returns {number} slot index 0..4, or -1 when the page is out of reach of this bar
 */
function slotForPage(pager, targetPage, layout) {
  const geo = layout || PAGER
  if (!pager || !pager.currentPage) return -1
  const slot = targetPage - pager.leftPage
  return slot >= 0 && slot < geo.xs.length ? slot : -1
}

module.exports = { PAGER, loadDigits, readPager, readCell, cellImage, detectCellCenters, tightToInk, normalise, resample, glyphOf, GLYPH_W, GLYPH_H, slotForPage, isHighlighted }

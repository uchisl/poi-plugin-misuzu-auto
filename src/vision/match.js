'use strict'

/**
 * Template matching.
 *
 * The game is a canvas: every button is a bitmap, so "find the 遠征 button" is
 * a template match.  Matching runs on a downscaled grayscale copy first, then
 * refines the best few candidates at full resolution — that keeps a 1200x720
 * frame at a few milliseconds instead of seconds.
 *
 * Score is a normalised correlation coefficient in [-1, 1]; 1 is a perfect
 * match.  Using the *normalised* form (subtract means, divide by standard
 * deviation) makes the score tolerant of global brightness changes, which the
 * game applies for dimmed dialogs and night battles.
 */

/** Convert RGBA to a grayscale Float32Array. */
function toGray(image) {
  const { width, height, data } = image
  const out = new Float32Array(width * height)
  for (let i = 0; i < width * height; i += 1) {
    // Rec.601 luma; alpha is ignored (the canvas is opaque)
    out[i] = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2]
  }
  return { width, height, data: out }
}

/** Box-filter downscale by an integer factor. */
function downscale(gray, factor) {
  if (factor <= 1) return { ...gray, factor: 1 }
  const w = Math.max(1, Math.floor(gray.width / factor))
  const h = Math.max(1, Math.floor(gray.height / factor))
  const data = new Float32Array(w * h)
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      let sum = 0
      let count = 0
      for (let dy = 0; dy < factor; dy += 1) {
        const sy = y * factor + dy
        if (sy >= gray.height) break
        for (let dx = 0; dx < factor; dx += 1) {
          const sx = x * factor + dx
          if (sx >= gray.width) break
          sum += gray.data[sy * gray.width + sx]
          count += 1
        }
      }
      data[y * w + x] = count ? sum / count : 0
    }
  }
  return { width: w, height: h, data, factor }
}

/** Precompute the normalisation of a template once. */
function prepare(templateGray) {
  const n = templateGray.width * templateGray.height
  let sum = 0
  for (let i = 0; i < n; i += 1) sum += templateGray.data[i]
  const mean = sum / n
  let energy = 0
  for (let i = 0; i < n; i += 1) {
    const d = templateGray.data[i] - mean
    energy += d * d
  }
  return { ...templateGray, mean, energy }
}

/**
 * Correlation of the template at one position.
 * Returns -1..1 (or -1 when the window is flat, i.e. no information).
 */
function scoreAt(frame, prepared, x, y) {
  const tw = prepared.width
  const th = prepared.height
  if (x < 0 || y < 0 || x + tw > frame.width || y + th > frame.height) return -1
  const n = tw * th
  let sum = 0
  let sumSq = 0
  let cross = 0
  for (let ty = 0; ty < th; ty += 1) {
    const frameRow = (y + ty) * frame.width + x
    const tplRow = ty * tw
    for (let tx = 0; tx < tw; tx += 1) {
      const v = frame.data[frameRow + tx]
      sum += v
      sumSq += v * v
      cross += v * prepared.data[tplRow + tx]
    }
  }
  const mean = sum / n
  const variance = sumSq - n * mean * mean
  if (variance <= 1e-6) return -1
  const numerator = cross - n * mean * prepared.mean
  const denominator = Math.sqrt(variance * prepared.energy)
  if (denominator <= 1e-9) return -1
  return numerator / denominator
}

/**
 * Find the best match.
 *
 * @param {object} frame RGBA image `{width,height,data}`
 * @param {object} template RGBA image (already cropped to the button)
 * @param {object} options `{ threshold = 0.75, maxResults = 5, coarseStep = 2 }`
 */
function match(frame, template, options = {}) {
  const threshold = options.threshold === undefined ? 0.75 : options.threshold
  const maxResults = options.maxResults || 5
  const frameGray = toGray(frame)
  const tplGray = prepare(toGray(template))

  if (tplGray.width > frameGray.width || tplGray.height > frameGray.height) return []

  // coarse pass on a downscaled frame (template scaled by the same factor)
  const minSide = Math.min(tplGray.width, tplGray.height)
  const factor = Math.max(1, Math.min(4, Math.floor(minSide / 12)))
  const coarseFrame = downscale(frameGray, factor)
  const coarseTpl = factor > 1 ? prepare(downscale(tplGray, factor)) : tplGray
  const step = Math.max(1, options.coarseStep || 2)

  if (coarseTpl.width > coarseFrame.width || coarseTpl.height > coarseFrame.height) return []

  // Keep the best N coarse positions rather than filtering by an absolute
  // threshold: downscaling blurs edges, so a perfect match can score well below
  // the final threshold while still being the clear winner.
  const keep = Math.max(24, maxResults * 8)
  const candidates = []
  for (let y = 0; y + coarseTpl.height <= coarseFrame.height; y += step) {
    for (let x = 0; x + coarseTpl.width <= coarseFrame.width; x += step) {
      const score = scoreAt(coarseFrame, coarseTpl, x, y)
      if (score <= 0) continue
      candidates.push({ x: x * factor, y: y * factor, score })
    }
  }
  if (!candidates.length) return []
  candidates.sort((a, b) => b.score - a.score)

  // refine each candidate around its coarse position
  const refined = []
  const seen = new Set()
  for (const candidate of candidates.slice(0, keep)) {
    const radius = factor + 2
    let best = { x: candidate.x, y: candidate.y, score: -1 }
    for (let dy = -radius; dy <= radius; dy += 1) {
      for (let dx = -radius; dx <= radius; dx += 1) {
        const score = scoreAt(frameGray, tplGray, candidate.x + dx, candidate.y + dy)
        if (score > best.score) best = { x: candidate.x + dx, y: candidate.y + dy, score }
      }
    }
    const key = `${best.x},${best.y}`
    if (seen.has(key)) continue
    seen.add(key)
    refined.push(best)
  }

  refined.sort((a, b) => b.score - a.score)
  // suppress overlapping hits so one button yields one result
  const picked = []
  for (const hit of refined) {
    if (hit.score < threshold) continue
    const overlaps = picked.some(
      other =>
        Math.abs(other.x - hit.x) < tplGray.width * 0.6 && Math.abs(other.y - hit.y) < tplGray.height * 0.6,
    )
    if (overlaps) continue
    picked.push({
      x: hit.x,
      y: hit.y,
      score: hit.score,
      // centre in the 1200x720 game space
      centerX: hit.x + tplGray.width / 2,
      centerY: hit.y + tplGray.height / 2,
      width: tplGray.width,
      height: tplGray.height,
    })
    if (picked.length >= maxResults) break
  }
  return picked
}

/** Convenience: does the template appear anywhere above the threshold? */
function exists(frame, template, threshold = 0.75) {
  const hits = match(frame, template, { threshold, maxResults: 1 })
  return hits.length > 0
}

/** Match many templates in one pass over the frame. */
function matchAll(frame, templates, options = {}) {
  const out = {}
  for (const template of templates) {
    const name = template.name || 'unknown'
    const hits = match(frame, template.image, { ...options, ...(template.options || {}) })
    out[name] = hits
  }
  return out
}

module.exports = { toGray, downscale, prepare, scoreAt, match, exists, matchAll }

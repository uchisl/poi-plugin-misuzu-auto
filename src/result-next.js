const fs = require('fs')
const path = require('path')
const png = require('./vision/png')
const { match } = require('./vision/match')
const { log } = require('./log')

/**
 * How closely the result-page advance marker has to match.
 *
 * The marker is a small glyph drawn on the result screen only, so a strict bar is fine; a
 * partial match would mean the screen is still animating and the press would be lost.
 */
const RESULT_NEXT_SCORE = 0.8

const RESULT_NEXT_FILE = path.join(__dirname, '..', 'assets', 'templates', 'result-next.png')

/** Where the marker sits when it is present, used as the click point. */
const RESULT_NEXT_AT = { gx: 1067 + 61, gy: 588 + 58 }

let resultNextCache

/**
 * The advance marker template, loaded once.
 *
 * Returns `null` when the file is missing, which makes the caller refuse to page through the
 * result screens rather than tap a fixed spot and hope.
 */
function resultNextTemplate() {
  if (resultNextCache !== undefined) return resultNextCache
  try {
    if (!fs.existsSync(RESULT_NEXT_FILE)) {
      log.warn('战斗结算推进标记模板缺失：assets/templates/result-next.png')
      resultNextCache = null
      return null
    }
    resultNextCache = png.decode(fs.readFileSync(RESULT_NEXT_FILE))
  } catch (err) {
    log.warn(`战斗结算推进标记读取失败：${err.message}`)
    resultNextCache = null
  }
  return resultNextCache
}

/**
 * Is the result screen offering its "next" marker?
 *
 * The result sequence has no fixed number of steps — a drop adds one, a night battle adds
 * more — so the flow pages by watching for this marker going away rather than by counting
 * taps.  A fixed tap count presses screens that no longer exist.
 *
 * @param {object} [frame]
 * @returns {Promise<{ok: boolean, score: number, at: object|null}>}
 */
async function resultNextShowing(frame) {
  const image = frame || (await require('./ui-anchors').grabFrame(require('./bridge')).catch(() => null))
  if (!image) return { ok: false, score: 0, at: null }
  const template = resultNextTemplate()
  if (!template) return { ok: false, score: 0, at: null }
  const hits = match(image, template, { threshold: RESULT_NEXT_SCORE, maxResults: 1 })
  return {
    ok: hits.length > 0,
    score: hits.length ? hits[0].score : 0,
    at: hits.length ? { gx: Math.round(hits[0].x + template.width / 2), gy: Math.round(hits[0].y + template.height / 2) } : null,
  }
}

module.exports = {
  RESULT_NEXT_SCORE,
  RESULT_NEXT_AT,
  resultNextTemplate,
  resultNextShowing,
}

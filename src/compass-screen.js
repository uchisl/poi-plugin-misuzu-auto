const fs = require('fs')
const path = require('path')
const png = require('./vision/png')
const { match } = require('./vision/match')
const bridge = require('./bridge')
const uiAnchors = require('./ui-anchors')
const { log } = require('./log')

/**
 * How closely the compass ring has to match.
 *
 * The template is a slice of the ring, and the ring does not move — measured across two frames
 * 1.2s apart, every patch of it was byte-identical while the needle turned.  So a strict bar
 * costs nothing and a loose one would let a similar-looking screen through.
 */
const COMPASS_SCORE = 0.85

const COMPASS_FILE = path.join(__dirname, '..', 'assets', 'templates', 'compass-ring.png')

/** The dial's centre and radius, measured from the needle's travel. */
const COMPASS_CENTER = { gx: 600, gy: 359 }
const COMPASS_RADIUS = 225

/**
 * The piece of dial the template was cut from: the west side of the outer ring.
 *
 * Two measurements shaped this choice.  First, only the outer ring is still — the needle turns,
 * and it was measured to stay within 150px of the centre, so the ring at 160px and beyond was
 * byte-identical across frames 1.2s apart.  Second, the needle rests pointing north and swings
 * between north and south, so the west side is the part that is never visited.
 *
 * Measured over 42 saved frames: both compass frames score exactly 1.000 there, and every other
 * frame — including the formation screen, which a slice of the *inner* ring scored 0.711
 * against — scores 0.000.
 */
const COMPASS_SAMPLE = { x0: 380, y0: 284, x1: 529, y1: 433 }

let cache

/** The ring template, loaded once; `null` when the file is missing. */
function compassTemplate() {
  if (cache !== undefined) return cache
  try {
    if (!fs.existsSync(COMPASS_FILE)) {
      log.warn('罗盘圆环模板缺失：assets/templates/compass-ring.png')
      cache = null
      return null
    }
    cache = png.decode(fs.readFileSync(COMPASS_FILE))
  } catch (err) {
    log.warn(`罗盘圆环模板读取失败：${err.message}`)
    cache = null
  }
  return cache
}

/**
 * Is the compass showing?
 *
 * The compass appears after 進撃 and resolves on a single tap.  Recognising it is what lets
 * the flow tell "the needle is turning" from "the next node is here": the first version waited
 * a fixed 2.5 seconds and then started waiting for a battle that would not come for another
 * forty seconds, so the run appeared to hang on the dial.
 *
 * A hit anywhere means the compass is up; the template itself is a static piece of the ring,
 * so the turning needle never affects the result.
 *
 * @param {object} [frame]
 * @returns {Promise<{ok: boolean, score: number, at: object|null}>}
 */
async function compassShowing(frame) {
  const image = frame || (await uiAnchors.grabFrame(bridge).catch(() => null))
  if (!image) return { ok: false, score: 0, at: null }
  const template = compassTemplate()
  if (!template) return { ok: false, score: 0, at: null }
  const hits = match(image, template, { threshold: COMPASS_SCORE, maxResults: 1 })
  return {
    ok: hits.length > 0,
    score: hits.length ? hits[0].score : 0,
    at: hits.length ? { gx: Math.round(hits[0].x + template.width / 2), gy: Math.round(hits[0].y + template.height / 2) } : null,
  }
}

/** Where to tap to turn the dial — anywhere works; the centre is the obvious place. */
function compassTap() {
  return { gx: COMPASS_CENTER.gx, gy: COMPASS_CENTER.gy }
}

module.exports = {
  COMPASS_SCORE,
  COMPASS_CENTER,
  COMPASS_RADIUS,
  COMPASS_SAMPLE,
  compassTemplate,
  compassShowing,
  compassTap,
}

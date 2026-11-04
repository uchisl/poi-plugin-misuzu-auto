'use strict'

/**
 * Recognising the 能動分岐 prompt on screen.
 *
 * The client announcing a branch (`api_select_route` in `api_req_map/next`) says the fleet has
 * reached one, but not that the prompt is *up*: the map screen fades in, the direction buttons
 * animate, and a press sent too early lands on nothing.  This module answers the second question
 * — "is the caption on screen right now?" — so the press is sent when the prompt can receive it.
 *
 * The template is the caption only: the player drew the region themselves at (400,600)-(930,670)
 * and said the text never changes, and it deliberately excludes the map above and the buttons
 * below.  Matching text rather than artwork means the check does not care which map, which cell,
 * or which directions the branch offers.
 *
 * Measured on a live 2-2 branch screen: 1.0000 at the caption's own position, 0.3037 for the best
 * false position anywhere else on the same frame.  The bar sits in that gap.
 */

const fs = require('fs')
const path = require('path')
const png = require('./vision/png')
const matcher = require('./vision/match')

/** Where the template lives, both in the plugin and in a packaged build. */
const TEMPLATE = path.join(__dirname, '..', 'assets', 'templates', 'branch-caption.png')

/**
 * How sure the match must be.
 *
 * 0.80 sits far above the 0.3037 measured for a wrong position and below the 1.0 of a true one,
 * so a dimmed or slightly shifted caption still passes while ordinary map art does not.
 */
const CAPTION_SCORE = 0.8

/**
 * Where the caption was cut from, in game coordinates.
 *
 * The prompt is drawn at a fixed place — the player chose this region themselves and said the text
 * never moves — so the check reads that one spot instead of searching the whole frame.  A fixed
 * spot cannot pick up a look-alike somewhere else, and it costs a fraction of a full search.
 */
const CAPTION_AT = { x: 400, y: 600 }

/** The template's grayscale form, prepared once — decoding a PNG on every poll is wasted work. */
let cached = null

function template() {
  if (cached) return cached
  cached = matcher.prepare(matcher.toGray(png.decode(fs.readFileSync(TEMPLATE))))
  return cached
}

/**
 * Is the 能動分岐 caption on the given frame?
 *
 * @param {{width: number, height: number, data: Buffer}} frame a full 1200x720 game frame
 * @returns {{ok: boolean, score: number, at: {gx: number, gy: number}|null}}
 */
function captionShowing(frame) {
  if (!frame || !frame.width || !frame.data) return { ok: false, score: 0, at: null }
  const tpl = template()
  // `scoreAt` takes the frame's gray form plus the prepared template.  Handing `match` a prepared
  // template instead made it re-interpret float luma as RGBA and the score was never right —
  // measured live as "no caption" on a screen whose caption was plainly up, so the press never
  // happened.
  const gray = matcher.toGray(frame)
  if (frame.width < CAPTION_AT.x + tpl.width || frame.height < CAPTION_AT.y + tpl.height) {
    return { ok: false, score: 0, at: null }
  }
  const score = matcher.scoreAt(gray, tpl, CAPTION_AT.x, CAPTION_AT.y) || 0
  return {
    ok: score >= CAPTION_SCORE,
    score: Number(score.toFixed(4)),
    at: { gx: CAPTION_AT.x, gy: CAPTION_AT.y },
  }
}

/**
 * Grab a frame and look for the caption.
 *
 * Kept here rather than in the caller so the "capture then match" pair cannot drift apart, and so
 * a failed capture is reported as "not showing" instead of throwing into the sortie loop.
 *
 * @param {object} input `{ bridge }`
 * @returns {Promise<{ok: boolean, score: number, at: object|null, reason?: string}>}
 */
async function captionOnScreen(input) {
  const { bridge } = input || {}
  try {
    const capture = require('./vision/capture')
    const wc = bridge && bridge.getGameWebContents ? bridge.getGameWebContents() : null
    if (!wc) return { ok: false, score: 0, at: null, reason: '没有游戏页面可截图' }
    const shot = await capture.capture(wc)
    return captionShowing(shot.image)
  } catch (err) {
    return { ok: false, score: 0, at: null, reason: err && err.message }
  }
}

module.exports = {
  CAPTION_SCORE,
  CAPTION_AT,
  TEMPLATE,
  template,
  captionShowing,
  captionOnScreen,
}

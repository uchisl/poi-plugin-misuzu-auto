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

/** The template, decoded once — reading and decoding a PNG on every poll is wasted work. */
let cached = null

function template() {
  if (cached) return cached
  const buffer = fs.readFileSync(TEMPLATE)
  const image = png.decode(buffer)
  cached = matcher.prepare(matcher.toGray(image))
  return cached
}

/**
 * Is the 能動分岐 caption on the given frame?
 *
 * @param {{width: number, height: number, data: Buffer}} frame a full 1200x720 game frame
 * @returns {{ok: boolean, score: number, at: {gx: number, gy: number}|null}}
 */
function captionShowing(frame) {
  if (!frame || !frame.width) return { ok: false, score: 0, at: null }
  const prepared = template()
  const gray = matcher.toGray(frame)
  const best = matcher.match(gray, prepared)
  if (!best || !best.score) return { ok: false, score: 0, at: null }
  return {
    ok: best.score >= CAPTION_SCORE,
    score: Number(best.score.toFixed(4)),
    at: best.x === undefined ? null : { gx: best.x, gy: best.y },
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
  TEMPLATE,
  template,
  captionShowing,
  captionOnScreen,
}

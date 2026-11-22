'use strict'

/**
 * Read the 拉烟 button's lit state from one screenshot.
 *
 * The player measured the two states from the live formation screen: unlit is a grey canister, lit is
 * a bright orange/yellow glow.  Clicking a lit button turns smoke *off*, so the flow must look before
 * it presses.  Sampling a small patch around (645,520) is enough — measured on the supplied frames,
 * the unlit icon produced zero qualifying pixels and the lit one produced 76 within a 13x13 patch.
 */

/** What counts as the lit icon, in RGBA game-space pixels. */
const SMOKE_ACTIVE_LOOK = {
  /** half-size of the square sampled around the button, in game pixels */
  half: 6,
  /** how many orange/yellow pixels mean "lit" (measured 76 lit vs 0 unlit in the same patch) */
  minOrangePixels: 24,
  /** the glow is bright, regardless of the blue sea behind it */
  minRed: 180,
  minGreen: 110,
  maxBlue: 170,
  /** hue separation: the idle icon is grey, so its channels stay close together */
  minRedGreenGap: 25,
  minGreenBlueGap: 15,
}

function isActivePixel(r, g, b) {
  return (
    r >= SMOKE_ACTIVE_LOOK.minRed &&
    g >= SMOKE_ACTIVE_LOOK.minGreen &&
    b <= SMOKE_ACTIVE_LOOK.maxBlue &&
    r - g >= SMOKE_ACTIVE_LOOK.minRedGreenGap &&
    g - b >= SMOKE_ACTIVE_LOOK.minGreenBlueGap
  )
}

/** Count lit pixels in the patch around a game-space point. */
function countActivePixels(frame, gx, gy, half) {
  let count = 0
  const size = Math.max(1, Number(half) || 1)
  for (let dy = -size; dy <= size; dy += 1) {
    for (let dx = -size; dx <= size; dx += 1) {
      const x = Math.round(gx) + dx
      const y = Math.round(gy) + dy
      if (!frame || x < 0 || y < 0 || x >= frame.width || y >= frame.height) continue
      const i = (y * frame.width + x) * 4
      if (isActivePixel(frame.data[i], frame.data[i + 1], frame.data[i + 2])) count += 1
    }
  }
  return count
}

/**
 * Is the icon lit?
 *
 * @param {object} frame normalised 1200x720 RGBA screenshot
 * @param {{gx: number, gy: number}} point position of the button in game space
 * @returns {{active: boolean, count: number, threshold: number, reason?: string}}
 */
function smokeActive(frame, point) {
  const threshold = SMOKE_ACTIVE_LOOK.minOrangePixels
  if (!frame || !frame.data || !frame.width || !point) {
    return { active: false, count: 0, threshold, reason: '没有可用的截图或拉烟坐标' }
  }
  const count = countActivePixels(frame, point.gx, point.gy, SMOKE_ACTIVE_LOOK.half)
  return { active: count >= threshold, count, threshold }
}

module.exports = { SMOKE_ACTIVE_LOOK, isActivePixel, countActivePixels, smokeActive }

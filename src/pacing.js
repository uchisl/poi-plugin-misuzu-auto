'use strict'

/**
 * Human-like timing and aiming for synthetic input.
 *
 * Two things are randomised here, for two different reasons:
 *
 * - **Where** inside a button the click lands.  A script that always hits the exact same
 *   pixel produces a perfectly regular fingerprint, and it is also fragile: one pixel of
 *   layout drift and the click misses.  The offset is centre-biased rather than uniform,
 *   because that is how a hand behaves — aim at the middle, miss by a little — and it
 *   keeps nearly every click inside the intended control.
 * - **How long** the script waits between steps.  Fixed delays are both a fingerprint and
 *   a source of flakiness: a wait that is just barely too short fails, and the next one
 *   fails the same way forever.  A spread around the same mean keeps the average pacing
 *   the flows were tuned for while breaking the regularity.
 *
 * Nothing here decides *whether* to click; that stays with the flows.
 */

const { settings } = require('./settings')

/** Width of the aiming square, in game pixels: 10 → ±5. */
const DEFAULT_RADIUS = 5

/**
 * A centre-biased random offset inside a square of side `2 * radius`.
 *
 * Box–Muller turns two uniforms into a standard normal, which concentrates the samples
 * near the middle — exactly the "most clicks land close to centre, a few stray" shape a
 * hand produces.  Samples that fall outside the square are rejected rather than clamped:
 * clamping would pile probability up along the edges, the opposite of what is wanted.
 *
 * @param {number} radius half-width of the aiming square (5 → a 10×10 box)
 * @returns {{dx: number, dy: number}} offset in game pixels
 */
function jitterOffset(radius = DEFAULT_RADIUS) {
  const r = Number(radius)
  if (!Number.isFinite(r) || r <= 0) return { dx: 0, dy: 0 }
  // sigma chosen so ~95% of samples land inside the square without rejection
  const sigma = r / 2
  for (let attempt = 0; attempt < 24; attempt += 1) {
    const u1 = Math.random() || 1e-9
    const u2 = Math.random()
    const magnitude = Math.sqrt(-2 * Math.log(u1)) * sigma
    const angle = 2 * Math.PI * u2
    const dx = magnitude * Math.cos(angle)
    const dy = magnitude * Math.sin(angle)
    if (Math.abs(dx) <= r && Math.abs(dy) <= r) return { dx, dy }
  }
  // the tail is astronomically unlikely; a small uniform offset is a fine fallback
  return { dx: (Math.random() * 2 - 1) * r * 0.5, dy: (Math.random() * 2 - 1) * r * 0.5 }
}

/** The configured aiming radius, or the default when the setting is missing. */
function clickRadius() {
  const safety = (settings.get() || {}).safety || {}
  const value = Number(safety.clickRadius)
  return Number.isFinite(value) && value >= 0 ? value : DEFAULT_RADIUS
}

/**
 * Move a game-space point by a centre-biased random offset.
 *
 * @param {number} gx
 * @param {number} gy
 * @param {number} [radius] override for this one click (0 disables the offset)
 * @returns {{gx: number, gy: number, dx: number, dy: number}}
 */
function aim(gx, gy, radius) {
  const r = radius === undefined ? clickRadius() : Number(radius)
  const { dx, dy } = jitterOffset(r)
  return { gx: Number(gx) + dx, gy: Number(gy) + dy, dx, dy }
}

/** How much the waits are allowed to stretch, as a fraction of the base. */
function intervalSpread() {
  const safety = (settings.get() || {}).safety || {}
  const value = Number(safety.intervalSpread)
  return Number.isFinite(value) && value >= 0 && value < 1 ? value : 0.5
}

/**
 * How long to actually wait for a tuned base of `baseMs`.
 *
 * The extra time is added, never subtracted.  Every wait in these flows is a *minimum*:
 * it covers an animation or a client stall, and the step after it assumes the screen has
 * settled.  A symmetric spread would sometimes shorten a wait below that minimum and
 * reintroduce exactly the flakiness the tuning was there to remove, so the randomness goes
 * on the safe side only.  The delays still vary, which is the point.
 *
 * @param {number} baseMs
 * @param {number} [spread] fraction, 0..1
 * @returns {number} the delay actually chosen
 */
function delayFor(baseMs, spread) {
  const base = Math.max(0, Number(baseMs) || 0)
  if (!base) return 0
  const s = spread === undefined ? intervalSpread() : Number(spread)
  if (!Number.isFinite(s) || s <= 0) return base
  return Math.round(base + Math.random() * base * s)
}

/**
 * Wait a randomised amount around `baseMs` — the paced replacement for a bare `sleep`.
 *
 * @param {number} baseMs
 * @returns {Promise<number>} the delay that was used, for logging
 */
async function pause(baseMs) {
  const ms = delayFor(baseMs)
  // eslint-disable-next-line global-require
  const { sleep } = require('./util')
  await sleep(ms)
  return ms
}

module.exports = {
  DEFAULT_RADIUS,
  jitterOffset,
  clickRadius,
  aim,
  intervalSpread,
  delayFor,
  pause,
}

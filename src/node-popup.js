const fs = require('fs')
const path = require('path')
const png = require('./vision/png')
const { prepare, scoreAt, toGray } = require('./vision/match')
const bridge = require('./bridge')
const uiAnchors = require('./ui-anchors')
const { log } = require('./log')

/**
 * How closely the node popup has to match.
 *
 * Measured over 46 saved frames: the popup frame scores 1.0000, the next best frame scores 0.4401,
 * and everything else is below 0.25.  A threshold of 0.80 sits inside that gap rather than near
 * either edge.
 */
const POPUP_SCORE = 0.8

const POPUP_FILE = path.join(__dirname, '..', 'assets', 'templates', 'sortie-node-popup.png')

/**
 * Where the template was cut from.
 *
 * The cyan badge with its white lettering in the bottom-right corner.  It is the one mark on screen
 * that says "this node is finished, tap to carry on" — the sea behind it changes from node to node,
 * so a template of the background would not hold, while the badge is drawn by the interface and does
 * not move.
 */
const POPUP_RECT = { x: 1100, y: 622, w: 50, h: 51 }

/**
 * Where to tap to dismiss it.
 *
 * The popup covers the whole screen and accepts a tap anywhere; the badge's own centre is used
 * because it is provably part of the popup rather than of whatever is behind it.
 */
const POPUP_TAP = { gx: POPUP_RECT.x + Math.round(POPUP_RECT.w / 2), gy: POPUP_RECT.y + Math.round(POPUP_RECT.h / 2) }

let cache

/** The popup template, prepared once; `null` when the file is missing. */
function popupTemplate() {
  if (cache !== undefined) return cache
  try {
    if (!fs.existsSync(POPUP_FILE)) {
      log.warn('节点弹窗模板缺失：assets/templates/sortie-node-popup.png')
      cache = null
      return null
    }
    cache = prepare(toGray(png.decode(fs.readFileSync(POPUP_FILE))))
  } catch (err) {
    log.warn(`节点弹窗模板读取失败：${err.message}`)
    cache = null
  }
  return cache
}

/**
 * Is the "node finished, tap to continue" popup on screen?
 *
 * A node can pass with no battle at all — a resource node or a dead end — and the client then draws
 * this popup and waits.  Nothing in the flow used to press it, so the run sat there until the timeout
 * and then went home, which looked like "進撃 goes straight back to the port".
 *
 * The score is read at one fixed position rather than searched for: the badge is drawn by the
 * interface at a fixed place, and a full search would cost far more for no extra certainty.
 *
 * @param {object} [frame] a decoded 1200×720 frame
 * @returns {Promise<{ok: boolean, score: number}>}
 */
async function nodePopupShowing(frame) {
  const image = frame || (await uiAnchors.grabFrame(bridge).catch(() => null))
  if (!image) return { ok: false, score: 0 }
  const template = popupTemplate()
  if (!template) return { ok: false, score: 0 }
  const score = scoreAt(toGray(image), template, POPUP_RECT.x, POPUP_RECT.y)
  return { ok: score >= POPUP_SCORE, score }
}

/** Where to tap to dismiss the popup. */
function nodePopupTap() {
  return { ...POPUP_TAP }
}

module.exports = {
  POPUP_SCORE,
  POPUP_RECT,
  POPUP_TAP,
  popupTemplate,
  nodePopupShowing,
  nodePopupTap,
}

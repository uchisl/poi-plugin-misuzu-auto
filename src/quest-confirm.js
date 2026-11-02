const fs = require('fs')
const path = require('path')
const png = require('./vision/png')
const { prepare, scoreAt, toGray } = require('./vision/match')
const bridge = require('./bridge')
const uiAnchors = require('./ui-anchors')
const { log } = require('./log')

/**
 * How closely the confirm button has to match.
 *
 * Measured over 47 saved frames: the dialog frame scores 1.0000 and the next best frame scores 0.0689,
 * with everything else below 0.07. That is the widest margin of any template in the project, so a
 * threshold of 0.80 sits in the middle of an empty gap rather than near either edge.
 */
const CONFIRM_SCORE = 0.8

const CONFIRM_FILE = path.join(__dirname, '..', 'assets', 'templates', 'quest-confirm-button.png')

/**
 * Where the template was cut from.
 *
 * The button at the foot of the reward dialog. The reward itself is drawn above it and differs from
 * quest to quest — the player pointed this out — so the button is the only part of that dialog that can
 * be recognised reliably. Its lettering does not change either.
 */
const CONFIRM_RECT = { x: 510, y: 585, w: 190, h: 38 }

let cache

/** The button template, prepared once; `null` when the file is missing. */
function confirmTemplate() {
  if (cache !== undefined) return cache
  try {
    if (!fs.existsSync(CONFIRM_FILE)) {
      log.warn('任务确认框模板缺失：assets/templates/quest-confirm-button.png')
      cache = null
      return null
    }
    cache = prepare(toGray(png.decode(fs.readFileSync(CONFIRM_FILE))))
  } catch (err) {
    log.warn(`任务确认框模板读取失败：${err.message}`)
    cache = null
  }
  return cache
}

/**
 * Is the reward dialog still up?
 *
 * This exists so the second dismissal press can be conditional. Some quests put a second dialog behind
 * the first and need two presses; most do not. Pressing twice unconditionally was wrong for the same
 * reason the player gave: with the dialog already gone, the second press lands on the quest list below
 * it and can accept whatever row happens to be under the cursor — "所有的都改会误接任务".
 *
 * The score is read at one fixed position rather than searched for: the button is drawn by the interface
 * at a fixed place.
 *
 * @param {object} [frame] a decoded 1200×720 frame
 * @returns {Promise<{ok: boolean, score: number}>}
 */
async function confirmShowing(frame) {
  const image = frame || (await uiAnchors.grabFrame(bridge).catch(() => null))
  if (!image) return { ok: false, score: 0 }
  const template = confirmTemplate()
  if (!template) return { ok: false, score: 0 }
  const score = scoreAt(toGray(image), template, CONFIRM_RECT.x, CONFIRM_RECT.y)
  return { ok: score >= CONFIRM_SCORE, score }
}

module.exports = {
  CONFIRM_SCORE,
  CONFIRM_RECT,
  confirmTemplate,
  confirmShowing,
}

const fs = require('fs')
const path = require('path')
const png = require('./vision/png')
const { match } = require('./vision/match')
const bridge = require('./bridge')
const uiAnchors = require('./ui-anchors')
const { log } = require('./log')

/**
 * How closely the 進撃 / 撤退 buttons have to match.
 *
 * Both buttons are drawn only on the choice screen, so requiring both is a strong test: the
 * battle report above it shows the fleet panel in the same place but not these two labels.
 */
const CHOICE_SCORE = 0.8

const TEMPLATE_DIR = path.join(__dirname, '..', 'assets', 'templates')

/** Where each button is, used for the reported click point when a match returns nothing. */
const CHOICE_AT = {
  advance: { gx: 436, gy: 357 },
  retreat: { gx: 763, gy: 357 },
}

let cache = null

/**
 * The two button templates, loaded once.
 *
 * Returns `null` when either file is missing, which makes the caller refuse to click rather
 * than tap a fixed point and hope — a misplaced tap on this screen decides between continuing
 * a sortie and going home.
 */
function choiceTemplates() {
  if (cache !== null) return cache
  try {
    const advance = path.join(TEMPLATE_DIR, 'choice-advance.png')
    const retreat = path.join(TEMPLATE_DIR, 'choice-retreat.png')
    if (!fs.existsSync(advance) || !fs.existsSync(retreat)) {
      log.warn('进击/撤退按钮模板缺失：assets/templates/choice-*.png')
      cache = false
      return null
    }
    cache = { advance: png.decode(fs.readFileSync(advance)), retreat: png.decode(fs.readFileSync(retreat)) }
  } catch (err) {
    log.warn(`进击/撤退按钮模板读取失败：${err.message}`)
    cache = false
    return null
  }
  return cache
}

/**
 * Is the 進撃 / 撤退 choice on screen?
 *
 * Both labels must be found.  Counting bright pixels was tried and could not tell this screen
 * from the battle report above it, which draws light content in the same rows.
 *
 * @param {object} [frame]
 * @returns {Promise<{ok: boolean, advance: number, retreat: number, at: object|null}>}
 */
async function choiceShowing(frame) {
  const image = frame || (await uiAnchors.grabFrame(bridge).catch(() => null))
  if (!image) return { ok: false, advance: 0, retreat: 0, at: null }
  const templates = choiceTemplates()
  if (!templates) return { ok: false, advance: 0, retreat: 0, at: null }

  const advHits = match(image, templates.advance, { threshold: CHOICE_SCORE, maxResults: 1 })
  const retHits = match(image, templates.retreat, { threshold: CHOICE_SCORE, maxResults: 1 })
  const advance = advHits.length ? advHits[0].score : 0
  const retreat = retHits.length ? retHits[0].score : 0
  return {
    ok: advHits.length > 0 && retHits.length > 0,
    advance,
    retreat,
    at: advHits.length
      ? {
          gx: Math.round(advHits[0].x + templates.advance.width / 2),
          gy: Math.round(advHits[0].y + templates.advance.height / 2),
        }
      : null,
  }
}

module.exports = { CHOICE_SCORE, CHOICE_AT, choiceTemplates, choiceShowing }

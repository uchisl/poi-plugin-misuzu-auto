'use strict'

/**
 * The 追撃しない / 夜戦突入 prompt that follows a daytime battle.
 *
 * Easy to confuse with the 進撃 / 撤退 choice, because the two buttons sit in nearly the same
 * place — measured centres (447,365) and (768,365) against (436,357) and (763,357).  Position
 * therefore says nothing; only the text does, which is why this is a template match.
 *
 * Measured separation on a live screen: the two templates here score 1.000 and 1.000, while
 * 進撃 and 撤退 score 0.000 on the same frame.  Both labels are required for a positive, so a
 * half-drawn screen is never mistaken for a full prompt.
 *
 * Left and right, confirmed against the live screen: left is 追撃しない, right is 夜戦突入.
 */

const fs = require('fs')
const path = require('path')
const png = require('./vision/png')
const { match } = require('./vision/match')
const bridge = require('./bridge')
const uiAnchors = require('./ui-anchors')
const { log } = require('./log')

/** How closely each label must match. */
const NIGHT_SCORE = 0.85

const TEMPLATE_DIR = path.join(__dirname, '..', 'assets', 'templates')

/**
 * Where to press.
 *
 * `decline` is the left button (追撃しない), `enter` the right (夜戦突入).  Read off the live
 * screen rather than assumed — the two are 321 px apart and a swapped pair would send the fleet
 * into a night battle instead of home.
 */
const NIGHT_AT = {
  decline: { gx: 447, gy: 365 },
  enter: { gx: 768, gy: 365 },
}

let cache = null

/** Both button templates, loaded once; `false` when either is missing. */
function nightTemplates() {
  if (cache !== null) return cache
  try {
    const decline = path.join(TEMPLATE_DIR, 'day-pursue-skip.png')
    const enter = path.join(TEMPLATE_DIR, 'night-battle-enter.png')
    if (!fs.existsSync(decline) || !fs.existsSync(enter)) {
      log.warn('夜战按钮模板缺失：assets/templates/day-pursue-skip.png / night-battle-enter.png')
      cache = false
      return null
    }
    cache = { decline: png.decode(fs.readFileSync(decline)), enter: png.decode(fs.readFileSync(enter)) }
  } catch (err) {
    log.warn(`夜战按钮模板读取失败：${err.message}`)
    cache = false
    return null
  }
  return cache
}

/**
 * Is the 追撃 / 夜戦 prompt on screen?
 *
 * @param {object} [frame]
 * @returns {Promise<{ok: boolean, decline: number, enter: number, at: object}>}
 */
async function nightShowing(frame) {
  const image = frame || (await uiAnchors.grabFrame(bridge).catch(() => null))
  if (!image) return { ok: false, decline: 0, enter: 0, at: null }
  const templates = nightTemplates()
  if (!templates) return { ok: false, decline: 0, enter: 0, at: null }

  const declineHits = match(image, templates.decline, { threshold: NIGHT_SCORE, maxResults: 1 })
  const enterHits = match(image, templates.enter, { threshold: NIGHT_SCORE, maxResults: 1 })
  const decline = declineHits.length ? declineHits[0].score : 0
  const enter = enterHits.length ? enterHits[0].score : 0
  return {
    ok: declineHits.length > 0 && enterHits.length > 0,
    decline,
    enter,
    at: NIGHT_AT,
  }
}

/**
 * Press 追撃しない.
 *
 * A night battle is a second battle on the same node: 夜戦 costs another −2 morale on top of the
 * day battle's −3, plus extra ammunition and extra damage taken.  Grinding for 閃 is trying to
 * *gain* morale, so a night battle is a straight loss — it is the one thing this flow must never
 * accept.
 *
 * @returns {Promise<boolean>} whether the press was made
 */
async function declineNightBattle() {
  const showing = await nightShowing()
  if (!showing.ok) return false
  log.info(`夜战提示：选「追撃しない」（不追撃 ${showing.decline.toFixed(3)} / 夜戦 ${showing.enter.toFixed(3)}）`)
  await bridge.clickGameDirect(NIGHT_AT.decline.gx, NIGHT_AT.decline.gy, {
    source: '「追撃しない」',
    force: true,
  })
  return true
}

/**
 * Press 夜戦突入 — enter the night battle.
 *
 * Sparkling takes it, because a night battle is another chance at MVP and another +4 for an S
 * rank, which is worth more than the extra −2 morale the night costs.  The caller is responsible
 * for the 大破 check first: a night battle on a damaged fleet is how ships sink.
 *
 * @returns {Promise<boolean>} whether the press was made
 */
async function enterNightBattle() {
  const showing = await nightShowing()
  if (!showing.ok) return false
  log.info(`夜战提示：选「夜戦突入」（夜戦 ${showing.enter.toFixed(3)}）`)
  await bridge.clickGameDirect(NIGHT_AT.enter.gx, NIGHT_AT.enter.gy, {
    source: '「夜戦突入」',
    force: true,
  })
  return true
}

module.exports = {
  NIGHT_SCORE,
  NIGHT_AT,
  nightTemplates,
  nightShowing,
  declineNightBattle,
  enterNightBattle,
}

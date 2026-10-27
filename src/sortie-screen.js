'use strict'

/**
 * Which sortie screen is showing, read from the screen itself.
 *
 * The chain is 母港 → 出撃 → 出撃 → 海域選択 → (card) → 決定 → 艦隊選択 → 出撃.  Only the first step
 * announces itself over the API (`api_get_member/chart_additional_info` → the menu) and only the
 * second (`api_get_member/mapinfo` → the grid).  From the grid onwards nothing is reported, so the
 * screens have to be recognised from what is drawn.
 *
 * It matters because the flow used to press each coordinate after a fixed pause.  One screen arriving
 * late shifted every later press onto the previous screen: a measured run tapped 決定, then 第4艦隊,
 * then 出撃 all while still on the area grid, because the card had never been selected — and the
 * failure only surfaced as "no api_req_map/start", several steps after the real mistake.
 *
 * Two details make the matching work, both measured:
 *
 *   - The area grid template covers the whole map region (178,159)-(1171,630), not a small patch.
 *     The 決定 screen draws an overlay on the right-hand side of that same map, so a small crop of
 *     the left half matches both pages and tells them apart from nothing.
 *   - `coarseStep: 1`.  At the default stride of 2 the matcher steps over the exact alignment: the same
 *     pair scored 0.349 at stride 2 and 1.000 at stride 1.
 */

const fs = require('fs')
const path = require('path')
const png = require('./vision/png')
const { match } = require('./vision/match')
const bridge = require('./bridge')
const uiAnchors = require('./ui-anchors')
const { pause } = require('./pacing')
const { log } = require('./log')

/** How closely a screen must match. */
const SCREEN_SCORE = 0.85
/** Below this a candidate is not worth ranking. */
const SCORE_FLOOR = 0.4

const TEMPLATE_DIR = path.join(__dirname, '..', 'assets', 'templates')

/** The game's canvas size, which is also the frame size every check runs on. */
const GAME_WIDTH = 1200
const GAME_HEIGHT = 720

/**
 * The screens that need a template, by the region that identifies them.
 *
 * `at` is the point the flow presses on that screen, so a hit doubles as "the button is there".
 */
const SORTIE_SCREENS = {
  /** the area grid: the whole map region, because 決定 overlays part of it */
  map: { file: 'sortie-map.png', at: { gx: 400, gy: 300 }, label: '海域选择' },
  /** the area detail with its 決定 button */
  decide: { file: 'sortie-decide.png', at: { gx: 1015, gy: 665 }, label: '海域決定' },
  /** fleet selection, identified by its red 出撃 button */
  fleet: { file: 'sortie-fleet.png', at: { gx: 922, gy: 667 }, label: '舰队选择' },
}

let cache = null

/** Load the crops once; `null` when one is missing, so callers can fall back to the old timings. */
function screenTemplates() {
  if (cache !== null) return cache
  const out = {}
  for (const [key, info] of Object.entries(SORTIE_SCREENS)) {
    const file = path.join(TEMPLATE_DIR, info.file)
    if (!fs.existsSync(file)) {
      log.warn(`出击页面模板缺失：assets/templates/${info.file}，改用固定等待`)
      cache = null
      return null
    }
    try {
      out[key] = png.decode(fs.readFileSync(file))
    } catch (err) {
      log.warn(`出击页面模板读取失败（${info.file}）：${err.message}`)
      cache = null
      return null
    }
  }
  cache = out
  warmUp(out)
  return cache
}

/**
 * Run the matcher once on a throwaway frame so the first real check is not the slow one.
 *
 * V8 compiles the matcher's inner loops on their first pass, and those loops walk the full 1200x720
 * frame.  Measured: the very first `match` after loading took **5.2 s**, while every later call — same
 * template, same frame size — took 0.1-0.3 s.  That gap alone is long enough to exceed a
 * screen-detection timeout, and it shows up as "the screen never appeared" while the screen was up
 * the whole time.
 *
 * The scratch image is the same size as a real frame on purpose: warming up with a small one leaves
 * the full-size loops cold, which is the whole cost.
 */
function warmUp(templates) {
  try {
    const width = GAME_WIDTH
    const height = GAME_HEIGHT
    const data = Buffer.alloc(width * height * 4)
    for (let i = 0; i < width * height; i += 1) {
      const v = (i * 37) % 256
      data[i * 4] = v
      data[i * 4 + 1] = (v * 3) % 256
      data[i * 4 + 2] = (v * 7) % 256
      data[i * 4 + 3] = 255
    }
    const scratch = { width, height, data }
    for (const template of Object.values(templates)) {
      match(scratch, template, { threshold: 0.4, maxResults: 1, coarseStep: 1 })
    }
    log.debug('出击页面识别已预热')
  } catch (err) {
    log.debug(`出击页面识别预热失败（不影响使用）：${err && err.message}`)
  }
}

/**
 * Which sortie screen is showing?
 *
 * @param {object} [frame] a frame to read; grabbed if omitted
 * @returns {Promise<{screen: string|null, score: number, runnerUp: number, at: object|null}>}
 */
async function whichScreen(frame) {
  const image = frame || (await uiAnchors.grabFrame(bridge).catch(() => null))
  if (!image) return { screen: null, score: 0, runnerUp: 0, at: null }
  const templates = screenTemplates()
  if (!templates) return { screen: null, score: 0, runnerUp: 0, at: null }

  const scored = []
  for (const [key, template] of Object.entries(templates)) {
    const hits = match(image, template, { threshold: SCORE_FLOOR, maxResults: 1, coarseStep: 1 })
    scored.push({
      key,
      score: hits.length ? hits[0].score : 0,
      // the point the flow presses on that screen, moved to where the match actually landed
      at: hits.length
        ? {
            gx: Math.round(hits[0].x + (SORTIE_SCREENS[key].at.gx - offsetOf(key, 'x'))),
            gy: Math.round(hits[0].y + (SORTIE_SCREENS[key].at.gy - offsetOf(key, 'y'))),
          }
        : null,
    })
  }
  scored.sort((a, b) => b.score - a.score)
  const best = scored[0]
  const runnerUp = scored[1] ? scored[1].score : 0
  const confident = best.score >= SCREEN_SCORE && best.score - runnerUp >= 0.1
  return {
    screen: confident ? best.key : null,
    score: Number(best.score.toFixed(4)),
    runnerUp: Number(runnerUp.toFixed(4)),
    at: confident ? best.at : null,
  }
}

/** Where each template was cropped from, so a match position can be translated back. */
const CROP_ORIGIN = {
  map: { x: 1035, y: 375 },
  decide: { x: 920, y: 635 },
  fleet: { x: 795, y: 636 },
}

function offsetOf(key, axis) {
  const origin = CROP_ORIGIN[key] || { x: 0, y: 0 }
  return axis === 'x' ? origin.x : origin.y
}

/**
 * Wait until a particular sortie screen is up.
 *
 * @param {string} wanted one of the keys of `SORTIE_SCREENS`
 * @param {{timeoutMs?: number, intervalMs?: number}} [options]
 * @returns {Promise<{ok: boolean, at?: object, score?: number, reason?: string}>}
 */
async function waitForScreen(wanted, options = {}) {
  const timeoutMs = Number(options.timeoutMs) || 8000
  const intervalMs = Number(options.intervalMs) || 400
  const deadline = Date.now() + timeoutMs
  let last = null
  while (Date.now() < deadline) {
    last = await whichScreen()
    if (last.screen === wanted) return { ok: true, at: last.at, score: last.score }
    await pause(intervalMs)
  }
  const seen = last && last.screen ? SORTIE_SCREENS[last.screen].label : '未知'
  return {
    ok: false,
    reason: `没有等到「${SORTIE_SCREENS[wanted].label}」（当前识别为「${seen}」${last ? last.score : 0}）`,
  }
}

module.exports = {
  SCREEN_SCORE,
  SORTIE_SCREENS,
  CROP_ORIGIN,
  screenTemplates,
  whichScreen,
  waitForScreen,
}

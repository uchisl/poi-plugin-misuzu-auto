'use strict'

/**
 * Vision-driven clicking.
 *
 * Wraps `bridge` (clicks) with template matching (find the button), so a macro
 * can say "click 遠征" instead of "click (840, 660)".  Coordinates found this way
 * are already in the 1200x720 game space, which is exactly what the bridge wants.
 */

const { sleep } = require('../util')
const { log } = require('../log')
const bridge = require('../bridge')
const capture = require('./capture')
const match = require('./match')

/** Geometry of the play area relative to the captured frame. */
async function frameGeometry(contents) {
  const rect = await bridge.measure(contents)
  const scale = await bridge.frameScale(contents)
  return {
    rect: rect || { x: 0, y: 0, width: bridge.GAME_WIDTH, height: bridge.GAME_HEIGHT },
    scale,
  }
}

/**
 * Map a point in the captured frame into game coordinates.
 *
 * Three spaces are involved:
 *   frame pixels  — what `capturePage()` returns (800x480 on a default poi)
 *   CSS pixels    — the page viewport, always 1200x720 for the game
 *   game coords   — 1200x720, what macros and `bridge.clickGame` speak
 *
 * The frame/CSS ratio is the zoom factor, so it must be applied before the
 * play-area rectangle (which is in CSS pixels) is subtracted.
 */
function toGameSpace(point, rect, scale) {
  const width = rect.width || bridge.GAME_WIDTH
  const height = rect.height || bridge.GAME_HEIGHT
  const sx = scale && scale.sx ? scale.sx : 1
  const sy = scale && scale.sy ? scale.sy : 1
  const cssX = point.centerX / sx
  const cssY = point.centerY / sy
  const gx = ((cssX - rect.x) / width) * bridge.GAME_WIDTH
  const gy = ((cssY - rect.y) / height) * bridge.GAME_HEIGHT
  return { x: gx, y: gy }
}

/**
 * Find a template on the current screen.
 *
 * @param {string|object} nameOrImage template name (from the store) or a loaded template
 * @param {object} options `{ threshold, timeout, contents }`
 * @returns {Promise<{found: boolean, x?: number, y?: number, score?: number}>} game coordinates
 */
async function find(nameOrImage, options = {}) {
  const contents = options.contents || bridge.getGameWebContents()
  if (!contents) return { found: false, reason: '没有游戏页面' }
  const template =
    typeof nameOrImage === 'string' ? capture.loadTemplate(nameOrImage) : nameOrImage
  if (!template) return { found: false, reason: `找不到模板 ${nameOrImage}` }
  const threshold = options.threshold === undefined ? template.meta ? template.meta.threshold : 0.82 : options.threshold

  const deadline = Date.now() + (options.timeout || 0)
  let attempt = 0
  /* eslint-disable no-await-in-loop */
  do {
    attempt += 1
    const frame = await capture.capture(contents)
    const hits = match.match(frame.image, template, {
      threshold: threshold === undefined ? 0.82 : threshold,
      maxResults: 1,
    })
    if (hits.length) {
      const geometry = await frameGeometry(contents)
      const point = toGameSpace(hits[0], geometry.rect, geometry.scale)
      log.debug(
        `识别到 ${typeof nameOrImage === 'string' ? nameOrImage : 'template'}（score ${hits[0].score.toFixed(3)}）→ (${Math.round(
          point.x,
        )}, ${Math.round(point.y)})`,
      )
      return { found: true, ...point, score: hits[0].score, raw: hits[0] }
    }
    if (Date.now() >= deadline) break
    await sleep(400)
  } while (Date.now() < deadline)
  /* eslint-enable no-await-in-loop */
  return { found: false, attempts: attempt, reason: `没找到 ${typeof nameOrImage === 'string' ? nameOrImage : '模板'}` }
}

/** Find a template and click it. */
async function clickTemplate(name, options = {}) {
  const hit = await find(name, options)
  if (!hit.found) {
    if (options.required === false) {
      log.info(`跳过：${hit.reason}`)
      return { clicked: false, reason: hit.reason }
    }
    throw new Error(hit.reason)
  }
  await bridge.clickGame(hit.x, hit.y, { jitter: options.jitter })
  return { clicked: true, x: hit.x, y: hit.y, score: hit.score }
}

/** Wait until a template appears (used as a state assertion). */
async function waitFor(name, timeout = 10000, options = {}) {
  const hit = await find(name, { ...options, timeout })
  if (!hit.found) throw new Error(`等待画面 ${name} 超时`)
  return hit
}

/** True when the template is currently visible. */
async function visible(name, options = {}) {
  const hit = await find(name, { ...options, timeout: 0 })
  return hit.found
}

/** Find every configured template on screen (debug/diagnostics). */
async function scan(options = {}) {
  const contents = options.contents || bridge.getGameWebContents()
  if (!contents) return { ok: false, reason: '没有游戏页面' }
  const frame = await capture.capture(contents)
  const geometry = await frameGeometry(contents)
  const templates = options.templates || capture.loadAll()
  const out = []
  for (const template of templates) {
    const hits = match.match(frame.image, template.image, {
      threshold: options.threshold || template.threshold || 0.82,
      maxResults: options.maxResults || 3,
    })
    out.push({
      name: template.name,
      threshold: options.threshold || template.threshold || 0.82,
      hits: hits.map(hit => ({ ...toGameSpace(hit, geometry.rect, geometry.scale), score: hit.score })),
    })
  }
  return { ok: true, frame: { width: frame.width, height: frame.height }, rect: geometry.rect, scale: geometry.scale, results: out }
}

module.exports = { find, clickTemplate, waitFor, visible, scan, toGameSpace, frameGeometry }

'use strict'

/**
 * UI anchors: the calibration layer that lets the plugin click the game safely.
 *
 * An anchor is a named point in *game space* (1200×720) plus a small patch of the
 * screen around it.  At runtime the plugin captures the screen, checks that the
 * patch still matches (so it knows the right screen is open), and only then
 * clicks.  A drifted or unexpected screen makes the check fail instead of
 * clicking into empty space.
 *
 * Anchors live in `%APPDATA%/poi/kan-auto/anchors.json` so they survive plugin
 * updates, and are grouped by screen (`port.*`, `expedition.*`, `formation.*`).
 */

const fs = require('fs')
const path = require('path')
const png = require('./vision/png')
const match = require('./vision/match')
const expeditionAreas = require('./data/expedition-areas')
const { sleep } = require('./util')
const { log } = require('./log')

const GAME_WIDTH = 1200
const GAME_HEIGHT = 720
const DEFAULT_PATCH = { w: 96, h: 28 }

/**
 * Thresholds.
 *
 * Measured on this client at 100% zoom: correct matches land at 0.76–1.00, while a
 * template hunting for something absent peaks around 0.67.  The old 0.90/0.92 bar
 * sat above plenty of *correct* matches (a sector tab scored 0.887, a mission row
 * 0.903) and made the flow blind to screens it was actually looking at, so the bar
 * sits just above the wrong-match ceiling instead.
 *
 * Rows keep a higher bar than buttons: a row that is *nearly* right is a different
 * expedition, and clicking it dispatches the wrong fleet, which is far worse than
 * refusing.
 */
const THRESHOLD_BUTTON = 0.75
const THRESHOLD_ROW = 0.86
/** best must beat the runner-up by this much, or the hit is ambiguous */
const MARGIN = 0.04

/**
 * Pick the single best hit, rejecting ambiguous ones.
 * @returns {{hit: object|null, score: number, reason?: string}}
 */
function pickHit(hits, threshold) {
  if (!hits.length) return { hit: null, score: 0, reason: '未找到' }
  const best = hits[0]
  const second = hits[1] || null
  if (best.score < threshold) {
    return { hit: null, score: +Number(best.score).toFixed(3), reason: `分数不足 ${threshold}` }
  }
  if (second && best.score - second.score < MARGIN) {
    return {
      hit: null,
      score: +Number(best.score).toFixed(3),
      reason: `有相似目标（${best.score.toFixed(2)} vs ${second.score.toFixed(2)}），不冒险点击`,
    }
  }
  return { hit: best, score: +Number(best.score).toFixed(3) }
}

function thresholdFor(name) {
  const entry = catalogEntry(name)
  return entry && entry.row ? THRESHOLD_ROW : THRESHOLD_BUTTON
}
const CATALOG = [
  // 出撃 is the "am I on the port?" marker as well as a button: it exists only on
  // the port screen, so one calibration serves both purposes
  { name: 'port.sortie', screen: '母港', label: '「出撃」按钮（同时当作母港标识）', w: 120, h: 34 },
  {
    name: 'port.home',
    screen: '任意画面',
    label: '「母港」按钮（回母港用；Esc 不一定有效）',
    w: 120,
    h: 34,
    optional: true,
  },
  // 遠征 lives in the submenu that 出撃 opens, not on the port itself
  { name: 'expedition.entry', screen: '出撃メニュー', label: '「遠征」按钮', w: 120, h: 34 },
  { name: 'port.formation', screen: '母港', label: '「編成」按钮', w: 120, h: 34 },
  { name: 'port.supply', screen: '母港', label: '「補給」按钮', w: 120, h: 34 },
  // the remaining three of the six port buttons: the port is identified by "most
  // of these match", so all six are calibrated and any single one may rot
  { name: 'port.remodel', screen: '母港', label: '「改装」按钮', w: 120, h: 34 },
  { name: 'port.dock', screen: '母港', label: '「入渠」按钮', w: 120, h: 34 },
  { name: 'port.factory', screen: '母港', label: '「工廠」按钮', w: 120, h: 34 },
  { name: 'expedition.fleet2', screen: '遠征一覧', label: '第2艦隊 tab', w: 100, h: 40 },
  { name: 'expedition.fleet3', screen: '遠征一覧', label: '第3艦隊 tab', w: 100, h: 40 },
  { name: 'expedition.fleet4', screen: '遠征一覧', label: '第4艦隊 tab', w: 100, h: 40 },
  { name: 'expedition.decide', screen: '遠征一覧', label: '「決定」按钮', w: 120, h: 34 },
  {
    name: 'expedition.resupply',
    screen: '遠征開始確認',
    label: '「補給」按钮（可选，出现才点）',
    w: 120,
    h: 34,
    optional: true,
  },
  { name: 'expedition.start', screen: '遠征開始確認', label: '「遠征開始」按钮', w: 160, h: 40 },
  {
    name: 'expedition.report',
    screen: '遠征一覧（帰港）',
    label: '「報告」按钮（舰队归港后领报告用）',
    w: 140,
    h: 40,
    optional: true,
  },
  { name: 'formation.deck1', screen: '編成', label: '第1艦隊 tab', w: 100, h: 40 },
  { name: 'formation.deck2', screen: '編成', label: '第2艦隊 tab', w: 100, h: 40 },
  { name: 'formation.deck3', screen: '編成', label: '第3艦隊 tab', w: 100, h: 40 },
  { name: 'formation.deck4', screen: '編成', label: '第4艦隊 tab', w: 100, h: 40 },
  { name: 'formation.slot1', screen: '編成', label: '第1スロット', w: 90, h: 40, gx: 613, gy: 320 },
  { name: 'formation.slot2', screen: '編成', label: '第2スロット', w: 90, h: 40, gx: 1125, gy: 320 },
  { name: 'formation.slot3', screen: '編成', label: '第3スロット', w: 90, h: 40, gx: 613, gy: 490 },
  { name: 'formation.slot4', screen: '編成', label: '第4スロット', w: 90, h: 40, gx: 1125, gy: 490 },
  { name: 'formation.slot5', screen: '編成', label: '第5スロット', w: 90, h: 40, gx: 613, gy: 655 },
  { name: 'formation.slot6', screen: '編成', label: '第6スロット', w: 90, h: 40, gx: 1125, gy: 655 },
  { name: 'formation.rosterRow1', screen: '編成', label: '艦娘リスト 1 行目', w: 240, h: 40, gx: 800, gy: 240 },
  { name: 'formation.rosterRow2', screen: '編成', label: '艦娘リスト 2 行目（行間の基準）', w: 240, h: 40, gx: 800, gy: 285 },
  { name: 'formation.rosterTop', screen: '編成', label: '艦娘リスト先頭', w: 90, h: 40 },
  { name: 'formation.rosterScrollDown', screen: '編成', label: 'リスト下スクロール', w: 60, h: 60 },

  /* 入渠 (docking).  Only the first three slots are used for automatic repair — the
     fourth is left for the player. */
  { name: 'dock.entry', screen: '母港', label: '「入渠」按钮', w: 120, h: 34 },
  { name: 'dock.slot1', screen: '入渠', label: '入渠ドック 1（使用）', w: 220, h: 90 },
  { name: 'dock.slot2', screen: '入渠', label: '入渠ドック 2（使用）', w: 220, h: 90 },
  { name: 'dock.slot3', screen: '入渠', label: '入渠ドック 3（使用）', w: 220, h: 90 },
  { name: 'dock.freeSlot', screen: '入渠', label: '空きドック表示（「入渠」ボタン）', w: 160, h: 40 },
  { name: 'dock.shipList1', screen: '入渠', label: '艦娘リスト 1 番目（修理対象選択）', w: 240, h: 40 },
  { name: 'dock.confirm', screen: '入渠', label: '入渠開始の確認ボタン', w: 160, h: 44 },
  { name: 'dock.speedup', screen: '入渠', label: '高速修復材（不使用，仅供识别）', w: 140, h: 40, optional: true },

  /* 改装 (remodel / equipment). */
  { name: 'remodel.deck1', screen: '改装', label: '第1艦隊 tab', w: 60, h: 32 },
  { name: 'remodel.deck2', screen: '改装', label: '第2艦隊 tab', w: 60, h: 32 },
  { name: 'remodel.deck3', screen: '改装', label: '第3艦隊 tab', w: 60, h: 32 },
  { name: 'remodel.deck4', screen: '改装', label: '第4艦隊 tab', w: 60, h: 32 },
  { name: 'remodel.ship1', screen: '改装', label: '第1号位舰娘', w: 160, h: 42 },
  { name: 'remodel.ship2', screen: '改装', label: '第2号位舰娘', w: 160, h: 42 },
  { name: 'remodel.ship3', screen: '改装', label: '第3号位舰娘', w: 160, h: 42 },
  { name: 'remodel.ship4', screen: '改装', label: '第4号位舰娘', w: 160, h: 42 },
  { name: 'remodel.ship5', screen: '改装', label: '第5号位舰娘', w: 160, h: 42 },
  { name: 'remodel.ship6', screen: '改装', label: '第6号位舰娘', w: 160, h: 42 },
  { name: 'remodel.slot1', screen: '改装', label: '装备槽 1', w: 180, h: 36 },
  { name: 'remodel.slot2', screen: '改装', label: '装备槽 2', w: 180, h: 36 },
  { name: 'remodel.slot3', screen: '改装', label: '装备槽 3', w: 180, h: 36 },
  { name: 'remodel.slot4', screen: '改装', label: '装备槽 4（可选）', w: 180, h: 36, optional: true },
  { name: 'remodel.slot5', screen: '改装', label: '装备槽 5（可选）', w: 180, h: 36, optional: true },
  { name: 'remodel.unsetAll', screen: '改装', label: '「全解除」卸装按钮（可选）', w: 100, h: 32, optional: true },
  {
    name: 'remodel.clearAll',
    screen: '改装',
    label: '装备槽列表左侧的 × （一键卸下全部，位置随格数变化）',
    w: 30,
    h: 30,
    optional: true,
  },
  { name: 'remodel.equipRow1', screen: '改装（选装备）', label: '装备列表 1 行目', w: 240, h: 36 },
  { name: 'remodel.equipRow2', screen: '改装（选装备）', label: '装备列表 2 行目（行距基准）', w: 240, h: 36 },
  { name: 'remodel.equipConfirm', screen: '改装（选装备）', label: '「装備する / 変更」确认按钮', w: 120, h: 36 },
  { name: 'remodel.equipRemove', screen: '改装（选装备）', label: '「はずす」卸下按钮（可选）', w: 120, h: 36, optional: true },
  { name: 'remodel.pager1', screen: '改装（选装备）', label: '装备页码第 1 格（可选）', w: 32, h: 30, optional: true },
  { name: 'remodel.pager5', screen: '改装（选装备）', label: '装备页码第 5 格（可选）', w: 32, h: 30, optional: true },
  { name: 'remodel.showEquipped', screen: '改装（选装备）', label: '「他艦装備」切换按钮（可选）', w: 100, h: 32, optional: true },
  { name: 'remodel.depriveConfirm', screen: '改装（选装备）', label: '跨船拆装确认按钮（可选）', w: 120, h: 36, optional: true },

  /* 近代化改修 (modernization on 改装 screen). */
  { name: 'modernize.tab', screen: '改装（近代化改修）', label: '「近代化改修」标签/按钮', w: 120, h: 36, optional: true },
  { name: 'modernize.slot1', screen: '改装（近代化改修）', label: '近代化素材槽 1（第1个＋号）', w: 160, h: 42, optional: true },
  {
    name: 'modernize.slot2',
    screen: '改装（近代化改修）',
    label: '近代化素材槽 2（第2个＋号，行距推算 3–5）',
    w: 160,
    h: 42,
    optional: true,
  },
  { name: 'modernize.start', screen: '改装（近代化改修）', label: '「近代化改修開始」按钮', w: 150, h: 40, optional: true },
  { name: 'modernize.confirm', screen: '改装（近代化改修）', label: '改修确认弹窗「はい」按钮', w: 120, h: 38, optional: true },
  { name: 'modernize.shipRow1', screen: '改装（选素材舰）', label: '素材舰列表 1 行目', w: 240, h: 36, optional: true },
  { name: 'modernize.shipRow2', screen: '改装（选素材舰）', label: '素材舰列表 2 行目（行距基准）', w: 240, h: 36, optional: true },
  { name: 'modernize.shipConfirm', screen: '改装（选素材舰）', label: '素材舰列表「決定」确认按钮', w: 120, h: 36, optional: true },
  { name: 'modernize.pager1', screen: '改装（选素材舰）', label: '素材舰页码第 1 格（可选）', w: 32, h: 30, optional: true },
  { name: 'modernize.pager5', screen: '改装（选素材舰）', label: '素材舰页码第 5 格（可选）', w: 32, h: 30, optional: true },
]

function storeDir() {
  const remote = require('@electron/remote')
  return path.join(remote.app.getPath('appData'), 'poi', 'kan-auto')
}

function storePath() {
  return path.join(storeDir(), 'anchors.json')
}

function load() {
  try {
    const raw = fs.readFileSync(storePath(), 'utf8')
    const data = JSON.parse(raw)
    return data && typeof data === 'object' ? data : {}
  } catch (_) {
    return {}
  }
}

function save(anchors) {
  fs.mkdirSync(storeDir(), { recursive: true })
  fs.writeFileSync(storePath(), JSON.stringify(anchors, null, 2), 'utf8')
  return anchors
}

/** Anchor name for one row of the expedition list. */
function missionAnchor(missionId) {
  return `expedition.mission${Number(missionId) || 0}`
}

function catalogEntry(name) {
  // mission rows are generated: one per expedition the player configured
  const missionMatch = /^expedition\.mission(\d+)$/.exec(String(name || ''))
  if (missionMatch) {
    return {
      name,
      screen: '遠征一覧',
      label: `远征 #${missionMatch[1]} 行`,
      w: 520,
      h: 40,
      row: true,
    }
  }
  // area tabs are generated from the sea-area table
  const areaMatch = /^expedition\.(area\d)$/.exec(String(name || ''))
  if (areaMatch) {
    const area = expeditionAreas.AREAS.find(item => item.key === areaMatch[1])
    return {
      name,
      screen: '遠征一覧',
      label: `${area ? area.name : areaMatch[1]} 分区 tab`,
      w: 140,
      h: 36,
    }
  }
  return CATALOG.find(item => item.name === name) || null
}

/** Which screen an anchor belongs to (used to walk the calibration in order). */
function catalogScreen(name) {
  const entry = catalogEntry(name)
  return entry ? entry.screen : ''
}

/* ------------------------------------------------------------------ pixels */

/** Bilinear resample of an RGBA image to the given size. */
function resample(image, width, height) {
  const out = Buffer.alloc(width * height * 4)
  for (let y = 0; y < height; y += 1) {
    const sy = (y * (image.height - 1)) / Math.max(1, height - 1)
    const y0 = Math.floor(sy)
    const y1 = Math.min(image.height - 1, y0 + 1)
    const fy = sy - y0
    for (let x = 0; x < width; x += 1) {
      const sx = (x * (image.width - 1)) / Math.max(1, width - 1)
      const x0 = Math.floor(sx)
      const x1 = Math.min(image.width - 1, x0 + 1)
      const fx = sx - x0
      const o = (y * width + x) * 4
      for (let c = 0; c < 4; c += 1) {
        const p00 = image.data[(y0 * image.width + x0) * 4 + c]
        const p10 = image.data[(y0 * image.width + x1) * 4 + c]
        const p01 = image.data[(y1 * image.width + x0) * 4 + c]
        const p11 = image.data[(y1 * image.width + x1) * 4 + c]
        const top = p00 + (p10 - p00) * fx
        const bottom = p01 + (p11 - p01) * fx
        out[o + c] = Math.round(top + (bottom - top) * fy)
      }
    }
  }
  return { width, height, data: out }
}

/**
 * Capture the game area and normalise it to game space (1200×720).
 *
 * The game scales itself to fill the webview, and `capturePage()` returns exactly
 * that viewport, so a proportional resample gives a stable game-space image no
 * matter how poi sizes its window.  Asking the page for its layout would be more
 * precise but `executeJavaScript` can hang on the DMM webview, so we avoid it.
 */
/**
 * Is this frame worth matching against?
 *
 * `capturePage()` occasionally returns a blank or partially painted frame while
 * the game is repainting (switching screens, opening a menu).  Matching against
 * one of those yields no hits at all, which reads as "the button is not on
 * screen" and makes the flow take the wrong branch.  A frame with almost no
 * variation is re-captured instead.
 */
function usableFrame(frame) {
  if (!frame || !frame.width || !frame.height) return false
  let min = 255
  let max = 0
  const step = 4 * 379 // prime stride: sample the whole image cheaply
  for (let i = 0; i < frame.data.length; i += step) {
    const v = frame.data[i]
    if (v < min) min = v
    if (v > max) max = v
  }
  return max - min > 40
}

async function grabFrame(bridge, options = {}) {
  const wc = bridge.getGameWebContents()
  if (!wc) throw new Error('没有找到游戏页面')
  const attempts = options.attempts === undefined ? 3 : options.attempts
  let last = null
  let lastError = null
  for (let i = 0; i < attempts; i += 1) {
    try {
      const image = await wc.capturePage()
      const full = png.decode(image.toPNG())
      last = resample(full, GAME_WIDTH, GAME_HEIGHT)
      if (usableFrame(last)) return last
      // a blank frame means the compositor is mid-paint; give it a moment
      await sleep(120)
    } catch (err) {
      // `capturePage()` occasionally returns an empty buffer while the page is
      // reloading; decoding that throws.  Retrying is correct here — the previous
      // frame is still on screen a moment later.
      lastError = err
      await sleep(200)
    }
  }
  if (last) return last
  throw new Error(`抓取游戏画面失败：${lastError ? lastError.message : '连续返回空帧'}`)
}

/** Crop a patch around a game-space point. */
function cropPatch(frame, gx, gy, w, h) {
  const x = Math.max(0, Math.min(GAME_WIDTH - 1, Math.round(gx - w / 2)))
  const y = Math.max(0, Math.min(GAME_HEIGHT - 1, Math.round(gy - h / 2)))
  const width = Math.min(w, GAME_WIDTH - x)
  const height = Math.min(h, GAME_HEIGHT - y)
  return png.crop(frame, x, y, width, height)
}

function toBase64(image) {
  return png.encode(image).toString('base64')
}

function fromBase64(text) {
  return png.decode(Buffer.from(String(text || ''), 'base64'))
}

/* ---------------------------------------------------------------- anchors */

/**
 * Record (or re-record) one anchor from the current screen.
 *
 * Two kinds are supported:
 *   - `point` (buttons): store the coordinate and a small patch to re-check
 *   - `row` (list rows): store the row's bitmap and search the whole screen for
 *     it at runtime, because lists scroll and a fixed coordinate would pick the
 *     wrong entry
 */
/**
 * Record an anchor from an explicit rectangle (drag-selected in the panel).
 *
 * Selecting the rectangle by hand is far more reliable than assuming a size
 * around a clicked point: the port has an animated sea behind the buttons, and a
 * patch that includes background will not match later.
 *
 * @param {object} rect `{ x, y, w, h }` in game space
 */
async function recordRect(bridge, name, rect) {
  const frame = await grabFrame(bridge)
  return recordRectOnFrame(name, rect, frame)
}

/**
 * Record an anchor from a frame that was already captured.
 *
 * The screen it came from may be gone by the time a rect is agreed on (a submenu
 * closes, the player clicks elsewhere), so the panel's screenshot is the source of
 * truth rather than a fresh capture.
 *
 * @param {string} name anchor name
 * @param {object} rect `{ x, y, w, h }` in game space
 * @param {object} frame decoded 1200×720 image
 */
function recordRectOnFrame(name, rect, frame) {
  const anchors = load()
  const x = Math.max(0, Math.min(GAME_WIDTH - 2, Math.round(rect.x)))
  const y = Math.max(0, Math.min(GAME_HEIGHT - 2, Math.round(rect.y)))
  const w = Math.max(4, Math.min(GAME_WIDTH - x, Math.round(rect.w)))
  const h = Math.max(4, Math.min(GAME_HEIGHT - y, Math.round(rect.h)))
  const patch = png.crop(frame, x, y, w, h)
  const entry = catalogEntry(name)
  const isRow = Boolean(entry && entry.row)
  anchors[name] = {
    kind: isRow ? 'row' : 'point',
    // click the centre of the selected rectangle
    gx: Math.round(x + w / 2),
    gy: Math.round(y + h / 2),
    w,
    h,
    rect: { x, y, w, h },
    patch: toBase64(patch),
    at: Date.now(),
  }
  save(anchors)
  log.info(`已记录 ${name}：区域 (${x}, ${y}) ${w}×${h}`)
  // A box much larger than the catalog's suggested size almost always covers
  // several menu items or a stretch of background.  Its centre then lands in a gap
  // and the click goes nowhere, which looks exactly like "the button does not
  // work" — so say so at capture time instead of debugging it later.
  const suggested = catalogEntry(name)
  if (suggested && !suggested.row && w > suggested.w * 2.5 && h > suggested.h * 2.5) {
    log.warn(
      `${name} 框选的区域偏大（${w}×${h}，建议约 ${suggested.w}×${suggested.h}）：` +
        '中心点可能落在按钮之间的空隙，建议只框住按钮文字部分重新框选',
    )
  }
  return anchors[name]
}

async function record(bridge, name, gx, gy) {
  const entry = catalogEntry(name)
  const isRow = Boolean(entry && entry.row)
  const w = entry ? entry.w : DEFAULT_PATCH.w
  const h = entry ? entry.h : DEFAULT_PATCH.h
  return recordRect(bridge, name, { x: gx - w / 2, y: gy - h / 2, w, h })
}

/**
 * Click an anchor once and report whether the screen actually changed.
 *
 * A template can match at 1.00 and still be useless: if the box covers several
 * menu items, its centre lands in the gap between them and the click does
 * nothing.  Matching cannot detect that, but observing "did the screen change"
 * can — and that is the only property the flow actually needs.
 *
 * @returns {Promise<{changed: boolean, before: string, after: string}>}
 */
async function probe(bridge, name) {
  const before = await grabFrame(bridge)
  await click(bridge, name, { guardMs: 0, force: true })
  await sleep(1200)
  const after = await grabFrame(bridge)
  // compare a coarse signature: cheap and enough to tell "same screen" from "moved"
  const signature = frame => {
    let sum = 0
    for (let i = 0; i < frame.data.length; i += 4 * 1013) sum = (sum + frame.data[i] * (i % 251)) % 1000003
    return sum
  }
  const a = signature(before)
  const b = signature(after)
  return { changed: a !== b, before: String(a), after: String(b) }
}

function remove(name) {
  const anchors = load()
  delete anchors[name]
  save(anchors)
  return anchors
}

/**
 * How well does the stored patch still match the current screen?
 * @returns {Promise<{ok: boolean, score: number, name: string}>}
 */
/**
 * Park the cursor somewhere harmless.
 *
 * KanColle highlights buttons on hover (a colour shift plus an animation), so a
 * cursor resting on the button we are about to match makes the patch look nothing
 * like the one captured during calibration.  The resting spot has to be genuinely
 * empty: the corners are not safe (the bottom bar holds 任務/編成/補給/入渠/工廠/出撃),
 * so this uses the middle of the upper half, which is sky/sea with no controls.
 */
const PARK_POINT = { gx: 600, gy: 90 }

async function parkCursor(bridge) {
  try {
    const wc = bridge.getGameWebContents()
    if (!wc) return
    const view = await bridge.gameViewportSize(wc)
    wc.sendInputEvent({
      type: 'mouseMove',
      x: Math.round((PARK_POINT.gx / GAME_WIDTH) * view.width),
      y: Math.round((PARK_POINT.gy / GAME_HEIGHT) * view.height),
    })
    await sleep(140)
  } catch (_) {
    /* best effort: never fail a match because the cursor could not be moved */
  }
}

/**
 * Verify an anchor.
 *
 * The cursor is deliberately NOT moved here.  KanColle's sortie submenu is a
 * mouse-follow menu that closes as soon as the pointer leaves it, so parking the
 * cursor "somewhere harmless" before a check dismissed the very menu being
 * checked — the flow then saw the port, pressed 出撃 again, and looped forever.
 * A resting hover highlight is harmless because matching uses the label core.
 */
async function verifyStable(bridge, name, options = {}) {
  return verify(bridge, name, options)
}
/**
 * The static core of a calibrated patch.
 *
 * A hand-drawn box usually includes some of the surrounding scene, and in
 * KanColle that scene is animated (sea, clouds, bobbing ships).  Matching a big
 * patch against a moving background scores 1.0 at capture time and then degrades
 * to nothing, which is exactly why 出撃 "disappeared" while still on screen.
 *
 * The centre strip of a button is its label — the part that never animates — so
 * that is what gets matched.  Old anchors benefit without re-calibration.
 */
function corePatch(patch) {
  const w = Math.max(24, Math.round(patch.width * 0.6))
  const h = Math.max(10, Math.round(patch.height * 0.3))
  const x = Math.max(0, Math.round((patch.width - w) / 2))
  const y = Math.max(0, Math.round((patch.height - h) / 2))
  return png.crop(patch, x, y, Math.min(w, patch.width - x), Math.min(h, patch.height - y))
}

/**
 * How well does the stored patch match the current screen, and where is it?
 *
 * Full-screen search by default.  A small local window is faster but ties the
 * check to whatever the background looked like during calibration (the port has
 * an animated sea, so the local patch drifts), while a full search only cares
 * that the button itself is somewhere on screen.
 *
 * @returns {Promise<{ok: boolean, score: number, name: string, gx?: number, gy?: number}>}
 */
async function verify(bridge, name, options = {}) {
  const anchors = load()
  const anchor = anchors[name]
  if (!anchor) return { ok: false, score: 0, name, reason: '没有校准' }
  // callers that need to check several anchors must pass their own frame so one
  // screenshot serves all of them (see `detectScreen`)
  const frame = options.frame || (await grabFrame(bridge))
  const template = corePatch(fromBase64(anchor.patch))
  const threshold = options.threshold || thresholdFor(name)

  if (options.local) {
    // Search a window around the recorded position rather than the whole screen.
    // The game now runs at a fixed 1200×720 with 100% zoom, so a button never
    // moves far — and a small window is both several times faster (the whole
    // screen search costs ~300ms per anchor, which adds up when a decision needs a
    // dozen of them) and immune to the same picture appearing elsewhere.
    const marginX = options.marginX === undefined ? 40 : options.marginX
    const marginY = options.marginY === undefined ? 30 : options.marginY
    const regionW = template.width + marginX * 2
    const regionH = template.height + marginY * 2
    const region = cropPatch(frame, anchor.gx, anchor.gy, regionW, regionH)
    const originX = Math.round(anchor.gx - regionW / 2)
    const originY = Math.round(anchor.gy - regionH / 2)
    const hits = match.match(region, template, { threshold: 0.4, maxResults: 3 })
    const chosen = pickHit(hits, threshold)
    if (!chosen.hit) return { ok: false, score: chosen.score, name, reason: chosen.reason }
    return {
      ok: true,
      score: chosen.score,
      name,
      // centre of the *template* (the text core), not of the calibrated rectangle:
      // a big rectangle's centre is not where the button sits
      gx: originX + chosen.hit.x + Math.round(template.width / 2),
      gy: originY + chosen.hit.y + Math.round(template.height / 2),
    }
  }

  const hits = match.match(frame, template, { threshold: 0.4, maxResults: 5 })
  const chosen = pickHit(hits, threshold)
  if (!chosen.hit) return { ok: false, score: chosen.score, name, reason: chosen.reason }
  return {
    ok: true,
    score: chosen.score,
    name,
    gx: Math.round(chosen.hit.centerX),
    gy: Math.round(chosen.hit.centerY),
  }
}

/**
 * Per-anchor click debounce.
 *
 * A round trip through verify + click takes a second or two, so a plain
 * coordinate debounce is too short to catch an upper layer retrying the same
 * navigation step.  Remembering the last click *per anchor name* makes a repeat
 * impossible no matter who calls it: pressing 出撃 twice closes the submenu it
 * just opened, which is exactly the failure this guards against.
 */
const CLICK_GUARD_MS = 3000
const lastClickAt = new Map()

function lastClickOf(name) {
  return lastClickAt.get(name) || 0
}

/**
 * Verify then click an anchor.
 *
 * The click goes to the position the template was *found at* whenever the search
 * succeeded, so a button that shifted a little still gets hit correctly.  When the
 * screen is not what we expect it throws instead of clicking blind.
 */
async function click(bridge, name, options = {}) {
  const anchors = load()
  const anchor = anchors[name]
  if (!anchor) throw new Error(`锚点未校准：${name}`)

  const guardMs = options.guardMs === undefined ? CLICK_GUARD_MS : options.guardMs
  const since = Date.now() - lastClickOf(name)
  if (!options.force && guardMs > 0 && since < guardMs) {
    throw new Error(`拒绝重复点击 ${name}（距上次 ${since}ms）`)
  }

  let target = { gx: anchor.gx, gy: anchor.gy }
  if (options.verify !== false) {
    const check = await verify(bridge, name, options)
    if (!check.ok) {
      if (!options.coordFallback) {
        throw new Error(`画面与校准不符（${name} 匹配 ${check.score}），已停止`)
      }
      // The pattern rotted (animated background, hover highlight, palette shift)
      // but the *position* is still right: the game runs at a fixed 1200×720 with
      // a fixed 100% zoom, so the button has not moved.  Clicking the recorded
      // coordinate is therefore safe, and the warning says to re-record the patch.
      log.warn(
        `${name} 图案匹配失败（${check.score}），改用记录坐标 (${anchor.gx}, ${anchor.gy})；建议重新框选该按钮`,
      )
    } else if (check.gx !== undefined && check.gy !== undefined) {
      target = { gx: check.gx, gy: check.gy }
    }
  }
  lastClickAt.set(name, Date.now())
  // `manual` has to be forwarded: without it the master switch's gate rejects the press, the
  // rejection is swallowed by every caller that guards with `.catch(() => {})`, and a manual run
  // ends up unable to navigate at all.  Measured: a manual composition pressed 母港 three times
  // from 編成, moved nothing, and reported 「没能确认回到母港」 — the coordinate was right the whole
  // time (pressing it by hand goes home immediately).
  await bridge.clickGameDirect(target.gx, target.gy, { source: `锚点 ${name}`, manual: options.manual })
  // Park the pointer before returning.  A button left under the cursor keeps animating, and that
  // animation is what makes the *next* template match fail on a screen that is plainly there.
  //
  // Measured: leaving the dock screen pressed 母港 and left the pointer on it, the port then read as
  // "unknown", and the recovery path concluded a report must be covering the port and tapped the
  // middle of the screen four times — pressing whatever was under each tap.  The park is the fix for
  // the whole cascade.
  await bridge.hoverAway().catch(() => {})
  return { ...anchor, clicked: target }
}

/**
 * Find a `row` anchor anywhere on screen.
 *
 * Returns the match in game space, or null when it is not visible.  Unlike
 * `verify`, this searches the whole screen because a scrolling list moves the
 * row around.
 */
async function locateRow(bridge, name, options = {}) {
  const anchors = load()
  const anchor = anchors[name]
  if (!anchor) return null
  const frame = await grabFrame(bridge)
  const template = corePatch(fromBase64(anchor.patch))
  const hits = match.match(frame, template, {
    threshold: 0.4,
    maxResults: 5,
  })
  const chosen = pickHit(hits, options.threshold || thresholdFor(name))
  if (!chosen.hit) return null
  return {
    name,
    gx: Math.round(chosen.hit.centerX),
    gy: Math.round(chosen.hit.centerY),
    score: chosen.score,
  }
}

/**
 * Find a row, scrolling the list until it shows up.
 *
 * `scrollPoint` is a game-space point inside the list; wheel scrolling needs no
 * anchor of its own, only somewhere to point at.
 *
 * Bounded by *time*, not just by a scroll count: every attempt is a full-screen
 * match plus a fresh screenshot (~0.5s), so 12 down + 24 up scrolls could burn a
 * minute on a row that simply is not in this sector — long enough that the whole
 * dispatch looked hung.
 *
 * @returns {Promise<object|null>} the located row, or null when out of time
 */
async function findRowWithScroll(bridge, name, options = {}) {
  const budgetMs = options.budgetMs === undefined ? 9000 : options.budgetMs
  const step = options.step === undefined ? 240 : options.step
  const point = options.scrollPoint || { gx: 300, gy: 420 }
  const deadline = Date.now() + budgetMs

  // first look at the current scroll position
  let found = await locateRow(bridge, name, options)
  if (found) return found

  // then walk down, and if that fails walk back up past the start
  while (Date.now() < deadline) {
    await bridge.scrollGame(point.gx, point.gy, -step)
    found = await locateRow(bridge, name, options)
    if (found) return found
    if (Date.now() >= deadline) break
  }
  while (Date.now() < deadline) {
    await bridge.scrollGame(point.gx, point.gy, step)
    found = await locateRow(bridge, name, options)
    if (found) return found
    if (Date.now() >= deadline) break
  }
  return null
}

/** Names that have been calibrated. */
function ready(name) {
  return Boolean(load()[name])
}

/** Every anchor with its calibration state, for the panel's table. */
function list() {
  const anchors = load()
  const rows = CATALOG.map(item => ({
    ...item,
    calibrated: Boolean(anchors[item.name]),
    anchor: anchors[item.name] || null,
  }))
  // dynamic groups: show whichever ones have been calibrated
  for (const name of Object.keys(anchors)) {
    if (rows.some(row => row.name === name)) continue
    const entry = catalogEntry(name)
    if (!entry) continue
    rows.push({ ...entry, calibrated: true, anchor: anchors[name] })
  }
  return rows
}

/**
 * The full calibration list, in the order it should be done.
 *
 * Static catalog first, then the dynamic groups (sea-area tabs, mission rows), so
 * the panel can walk it linearly: everything on one screen is consecutive, which
 * lets the user drag all of them in one pass without re-capturing.
 *
 * @param {number[]} missionIds expeditions to include rows for
 */
function calibrationOrder(missionIds = []) {
  const anchors = load()
  const rows = CATALOG.map(item => ({ ...item, calibrated: Boolean(anchors[item.name]) }))
  for (const area of expeditionAreas.AREAS) {
    const name = expeditionAreas.areaAnchor(area.key)
    rows.push({
      name,
      screen: '遠征一覧',
      label: `${area.name} 分区 tab`,
      calibrated: Boolean(anchors[name]),
    })
  }
  for (const id of missionIds) {
    const name = missionAnchor(id)
    const entry = catalogEntry(name)
    rows.push({
      name,
      screen: '遠征一覧',
      label: `远征 #${id} 行（${expeditionAreas.areaName(id)}）`,
      calibrated: Boolean(anchors[name]),
    })
    if (!entry) rows.pop()
  }
  return rows
}

/** Next uncalibrated anchor on the same screen, else the next one overall. */
function nextToCalibrate(currentName, missionIds = []) {
  const order = calibrationOrder(missionIds)
  const current = order.find(item => item.name === currentName)
  const sameScreen = order.filter(
    item => !item.calibrated && item.screen === (current ? current.screen : '') && item.name !== currentName,
  )
  if (sameScreen.length) return sameScreen[0].name
  const anyLeft = order.filter(item => !item.calibrated)
  return anyLeft.length ? anyLeft[0].name : null
}

/** Missions that already have a calibrated row anchor. */
function calibratedMissions() {
  const anchors = load()
  return Object.keys(anchors)
    .map(name => {
      const hit = /^expedition\.mission(\d+)$/.exec(name)
      return hit ? Number(hit[1]) : 0
    })
    .filter(Boolean)
    .sort((a, b) => a - b)
}

module.exports = {
  GAME_WIDTH,
  GAME_HEIGHT,
  CATALOG,
  catalogEntry,
  catalogScreen,
  missionAnchor,
  load,
  save,
  record,
  recordRect,
  recordRectOnFrame,
  remove,
  verify,
  verifyStable,
  parkCursor,
  probe,
  locateRow,
  findRowWithScroll,
  click,
  ready,
  list,
  calibrationOrder,
  nextToCalibrate,
  calibratedMissions,
  grabFrame,
  cropPatch,
  toBase64,
  fromBase64,
  THRESHOLD_BUTTON,
  THRESHOLD_ROW,
  THRESHOLD_MARGIN: MARGIN,
  pickHit,
  thresholdFor,
  storePath,
}

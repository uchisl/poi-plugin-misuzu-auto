'use strict'

/**
 * Automatic 近代化改修 (Modernization / Powerup) on the 改装 screen.
 *
 * Driven by calibrated `remodel.*` + `modernize.*` anchors in `src/ui-anchors.js`,
 * verified against `poi`'s live ship store (`api_req_kaisou/powerup` & `info.ships`).
 *
 * Flow:
 *   → 母港 → 「改装」 → select ship in fleet or 他 → 「近代化改修」
 *   → pick 1..5 verified safe fodder ships (filtered via `game-filter` when available,
 *     else paged by `Lv順`) → 「近代化改修開始」 → 「はい」
 *   → wait for `api_req_kaisou/powerup` / consumed fodder → dismiss animation → 母港
 */

const bridge = require('./bridge')
const poi = require('./poi')
const uiAnchors = require('./ui-anchors')
const pacing = require('./pacing')
const remodelFlow = require('./remodel-flow')
const modernizePlan = require('./modernize-plan')
const { log } = require('./log')
const { sleep } = require('./util')

const ROWS_PER_PAGE = 10
const BUSY_STALE_MS = 180000
const DEFAULT_RESULT_TAP = { gx: 600, gy: 420 }

/**
 * Anchors this flow cannot work without.
 *
 * `modernize.shipConfirm` is deliberately absent: the client closes the fodder list the moment a
 * row is pressed, so there is no 「決定」 button to press.  It stays in the catalog and is pressed
 * only when it happens to be calibrated, for clients that do draw one.
 */
const REQUIRED_BASE = [
  'port.remodel',
  'modernize.tab',
  'modernize.slot1',
  'modernize.slot2',
  'modernize.shipRow1',
  'modernize.shipRow2',
  'modernize.start',
  'modernize.confirm',
]

let busyUntil = 0
let manualRun = false

function isBusy() {
  return Date.now() < busyUntil
}

function takeLock() {
  busyUntil = Date.now() + BUSY_STALE_MS
}

function releaseLock() {
  busyUntil = 0
}

/** Single click primitive; every click parks the cursor afterwards (`cursor.test.js` invariant). */
async function tap(point, label) {
  bridge.assertNotStopped()
  if (!point || !Number.isFinite(point.gx) || !Number.isFinite(point.gy)) {
    throw new Error(`近代化改修坐标缺失：${label}`)
  }
  await bridge.clickGameDirect(point.gx, point.gy, { source: label, force: true, manual: manualRun })
  await bridge.hoverAway().catch(() => {})
  return point
}

function anchorOf(name) {
  const anchors = uiAnchors.load()
  return anchors[name] || null
}

async function pressAnchor(name, label) {
  const anchor = anchorOf(name)
  if (!anchor) throw new Error(`近代化改修锚点未校准：${name}`)
  return tap({ gx: anchor.gx, gy: anchor.gy }, label || name)
}

/** Check which `modernize.*` and `remodel.*` anchors are calibrated. */
function readiness(options = {}) {
  const anchors = uiAnchors.load()
  const required = REQUIRED_BASE.slice()
  const deckId = Number(options.deckId) || 0
  if (deckId >= 1 && deckId <= 4) {
    const key = `remodel.deck${deckId}`
    if (!required.includes(key)) required.push(key)
  }
  const shipIdx = Number(options.shipIndex)
  if (Number.isInteger(shipIdx) && shipIdx >= 0 && shipIdx < 6) {
    const key = `remodel.ship${shipIdx + 1}`
    if (!required.includes(key)) required.push(key)
  }
  const missing = required.filter(name => !anchors[name])
  const pagerReady = Boolean(
    (anchors['modernize.pager1'] && anchors['modernize.pager5']) ||
      (anchors['remodel.pager1'] && anchors['remodel.pager5']),
  )
  return {
    ok: missing.length === 0,
    missing,
    canPage: pagerReady,
  }
}

/** Derive 0-based fodder slot center (0..4) from `modernize.slot1` and `modernize.slot2`. */
function fodderSlotPoint(slotIndex, anchors = uiAnchors.load()) {
  const s1 = anchors['modernize.slot1']
  const s2 = anchors['modernize.slot2']
  if (!s1 || !s2) return null
  const pitch = Math.max(24, Math.round(s2.gy - s1.gy))
  return {
    gx: s1.gx,
    gy: s1.gy + Number(slotIndex) * pitch,
  }
}

/** Derive 0-based row center (0..9) in the fodder picker from `modernize.shipRow1` and `modernize.shipRow2`. */
function fodderRowPoint(rowInPage, anchors = uiAnchors.load()) {
  const r1 = anchors['modernize.shipRow1']
  const r2 = anchors['modernize.shipRow2']
  if (!r1 || !r2) return null
  const pitch = Math.max(20, Math.round(r2.gy - r1.gy))
  return {
    gx: r1.gx,
    gy: r1.gy + Number(rowInPage) * pitch,
  }
}

/** Mean brightness of an image, 0–255. */
function meanLuminance(image) {
  if (!image || !image.data || !image.data.length) return 0
  let sum = 0
  let count = 0
  for (let i = 0; i < image.data.length; i += 4) {
    sum += 0.299 * image.data[i] + 0.587 * image.data[i + 1] + 0.114 * image.data[i + 2]
    count += 1
  }
  return count ? sum / count : 0
}

/**
 * Is the fodder list open right now?
 *
 * Only the *next* empty slot carries a 「選択」 button; the ＋ marks of the slots behind it are not
 * clickable and pressing one does nothing at all.  A flow that assumes the list opened then presses
 * a row coordinate on the 近代化改修 panel itself, and carries on to 開始 with fewer fodder than it
 * planned.  So the list is confirmed before anything is pressed into it.
 *
 * The pager sits where `modernize.pager1` was captured: a light beige strip while the list is up,
 * and a dark button (キャンセル) when it is not.  Brightness alone separates the two, so this needs
 * no extra anchor and no template of a row — row contents change with the roster.
 *
 * @returns {Promise<boolean|null>} null when it cannot be told (no pager anchor, no frame)
 */
async function fodderPickerOpen() {
  const pager = anchorOf('modernize.pager1') || anchorOf('modernize.pager5')
  if (!pager) return null
  const frame = await uiAnchors.grabFrame(bridge).catch(() => null)
  if (!frame) return null
  const patch = uiAnchors.cropPatch(frame, pager.gx, pager.gy, pager.w || 32, pager.h || 30)
  return meanLuminance(patch) > 140
}

/** Wait for the list to appear; `null` means "cannot tell", which is not a failure. */
async function waitForFodderPicker(timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    // eslint-disable-next-line no-await-in-loop
    const open = await fodderPickerOpen()
    if (open !== false) return open
    if (Date.now() >= deadline) return false
    // eslint-disable-next-line no-await-in-loop
    await pacing.pause(250)
  }
}

/** Derive 5-cell pager geometry for the fodder list (`modernize.pager*` or fallback `remodel.pager*`). */
function pagerLayout(anchors = uiAnchors.load()) {
  const p1 = anchors['modernize.pager1'] || anchors['remodel.pager1']
  const p5 = anchors['modernize.pager5'] || anchors['remodel.pager5']
  if (!p1 || !p5) return null
  const xs = []
  for (let i = 0; i < 5; i += 1) {
    xs.push(Math.round(p1.gx + ((p5.gx - p1.gx) * i) / 4))
  }
  const y = Math.round((p1.gy + p5.gy) / 2)
  const cellH = Math.max(24, Math.round(((p1.h || 30) + (p5.h || 30)) / 2))
  const cellHalfW = Math.max(12, Math.round(((p1.w || 32) + (p5.w || 32)) / 4))
  return {
    xs,
    y,
    cellHalfW,
    cellTop: Math.round(y - cellH / 2),
    cellH,
  }
}

/**
 * Which page and row is this fodder on, in the list the picker is showing right now?
 *
 * The client's answer comes first: `gameFilter.fodderOrder()` returns the very array the list view
 * draws from, so the row is exact.  Guessing the order from the roster is what went wrong before —
 * the sort is by level and the ties are broken by rules of the plugin's own, and a five-fodder run
 * that guessed consumed 満潮/曙/敷波/多摩/千歳 while the plan named 長良/多摩/満潮/黒潮/如月.
 *
 * The two fallbacks are kept for a client whose scene graph cannot be read: the filtered list puts
 * the wanted ship on row 1 by construction, and the model's own sort is the last resort.
 *
 * @returns {Promise<{ok: boolean, page?: number, row?: number, via?: string, reason?: string}>}
 */
async function fodderPlacement(fid, fodder, context) {
  const filter = require('./game-filter')
  let client = await filter.fodderOrder().catch(() => null)
  if (context.requireLive) {
    for (let n = 0; n < 5 && !(client?.ok && client.ids?.includes(Number(fid))); n++) {
      await pacing.pause(300)
      client = await filter.fodderOrder().catch(() => null)
    }
    if (!client?.ok || !Array.isArray(client.ids) || !client.ids.length) {
      return { ok: false, reason: '未读到当前素材列表，已停止选船' }
    }
  }
  if (client && client.ok && Array.isArray(client.ids) && client.ids.length) {
    const at = client.ids.indexOf(Number(fid))
    if (at < 0) return { ok: false, reason: `素材列表里没有 ${fodder.name}（#${fid}），已停止` }
    return { ok: true, page: Math.floor(at / ROWS_PER_PAGE) + 1, row: at % ROWS_PER_PAGE, via: 'client' }
  }
  if (context.filteredMatch) return { ok: true, page: 1, row: 0, via: 'filter' }
  const list = modernizePlan
    .inGameFodderList(context.all, context.targetId)
    .filter(ship => !context.used.includes(ship.id))
  const at = list.findIndex(ship => ship.id === Number(fid))
  if (at < 0) return { ok: false, reason: `在素材列表中找不到 ${fodder.name} (#${fid})` }
  return { ok: true, page: Math.floor(at / ROWS_PER_PAGE) + 1, row: at % ROWS_PER_PAGE, via: 'model' }
}

async function goToFodderPage(page) {
  const layout = pagerLayout()
  if (page <= 1 && !layout) return { ok: true, assumed: 'page1' }
  if (!layout) {
    return { ok: false, reason: `素材位于第 ${page} 页，但未校准 modernize.pager1/5 或 remodel.pager1/5` }
  }
  const pager = require('./formation-pager')
  for (let guard = 0; guard < 35; guard += 1) {
    const frame = await uiAnchors.grabFrame(bridge).catch(() => null)
    if (!frame) {
      if (page === 1) return { ok: true, assumed: 'page1' }
      return { ok: false, reason: '抓不到游戏画面' }
    }
    const bar = pager.readPager(frame, layout)
    if (!bar || !bar.leftPage) {
      if (page === 1) return { ok: true, assumed: 'page1' }
      await pacing.pause(700)
      continue
    }
    if (bar.currentPage === page) return { ok: true }
    const xs = bar.xs || layout.xs
    const slot = pager.slotForPage(bar, page, { ...layout, xs })
    if (slot < 0) {
      const forward = page > bar.currentPage
      const step = forward ? xs.length - 1 : 0
      await tap({ gx: xs[step], gy: layout.y }, `素材翻页 → 第 ${bar.leftPage + step} 页`)
      await pacing.pause(1000)
      continue
    }
    await tap({ gx: xs[slot], gy: layout.y }, `点素材页码 → 第 ${page} 页`)
    await pacing.pause(1000)
  }
  return { ok: false, reason: `没能翻到素材第 ${page} 页` }
}

/** Verify that every fodder ship in `fodderIds` is still safe to consume right now. */
function assertFodderStillSafe(fodderIds, targetId, maxLv) {
  const all = modernizePlan.listAllShips()
  const byId = new Map(all.map(s => [s.id, s]))
  for (const id of fodderIds) {
    const ship = byId.get(Number(id))
    if (!ship) return { ok: false, reason: `素材舰 #${id} 已不存在` }
    if (ship.id === Number(targetId)) return { ok: false, reason: `素材列表异常包含目标舰娘` }
    if (ship.locked) return { ok: false, reason: `拒绝消耗已上锁舰娘 ${ship.name}` }
    if (ship.lockedEquip) return { ok: false, reason: `拒绝消耗携带锁定装备的 ${ship.name}` }
    if (ship.deckId > 0) return { ok: false, reason: `素材 ${ship.name} 已进入第 ${ship.deckId} 舰队` }
    if (ship.docked) return { ok: false, reason: `素材 ${ship.name} 正在入渠` }
    if (maxLv > 0 && ship.lv > maxLv) return { ok: false, reason: `素材 ${ship.name} Lv${ship.lv} 高于上限 Lv${maxLv}` }
  }
  return { ok: true, all }
}

async function waitForPowerupResult(targetId, fodderIds, packetWaiter, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const packet = packetWaiter.packet
    // The server's answer is the proof: `api_req_kaisou/powerup` with api_result 1 comes back only
    // when the powerup went through.  poi's ship store is *not* refreshed by that response —
    // measured, the fodder were still listed as owned afterwards — so waiting for them to vanish
    // reported a failure on a run that had succeeded, and left the result banner on screen.
    if (packet && packet.body && Number(packet.body.api_result) === 1) {
      return { ok: true, packet }
    }
    const ships = poi.getShips() || {}
    const consumedAll = fodderIds.every(id => !ships[id] && !ships[String(id)])
    if (consumedAll && ships[targetId]) {
      return { ok: true, packet }
    }
    // eslint-disable-next-line no-await-in-loop
    await sleep(300)
  }
  return { ok: false, packet: packetWaiter.packet }
}

async function waitSelection(gameFilter, matches) {
  let view
  for (let n = 0; n < 6; n++) {
    if (n) await pacing.pause(300)
    view = await gameFilter.remodelSelection().catch(() => null)
    if (view?.ok && matches(view)) return view
  }
  log.warn(`改修界面未就绪，其他舰列表=${!!view?.other} 页=${view?.page ?? '?'} 选中=${view?.selected ?? '?'} 目标=${view?.target ?? '?'} 素材=${view?.fodder?.join(',') ?? '?'}`)
  return null
}

function otherList(view) {
  return view?.ok && view.other && view.size === 10 && Array.isArray(view.ids) &&
    Array.isArray(view.rows) && Array.isArray(view.pages) && Number.isInteger(view.page) &&
    view.page >= 0 && view.page * view.size < view.ids.length &&
    view.ids.slice(view.page * view.size, (view.page + 1) * view.size)
      .every((id, i) => id > 0 && view.rows[i] === id)
}

// Coordinates in 1200x720 game space. 他 uses its own ten-row list and three-number
// mini pager. Never infer the order from level or name, including after paging.
async function selectOtherShip(target, gameFilter, view) {
  if (!view?.other) {
    await tap(anchorOf('remodel.other') || { gx: 402, gy: 175 }, '近代化：舰队外「他」')
    await pacing.pause(900)
  }
  const visited = new Set()
  while (true) {
    if (!otherList(view)) view = await waitSelection(gameFilter, v => otherList(v) && !visited.has(v.page))
    if (!view) {
      return { ok: false, reason: '未能读取改装「他」列表，已停止' }
    }
    const at = view.ids.indexOf(target.id)
    if (at < 0) return { ok: false, reason: target.name + ' 不在「他」列表中' }
    const delta = Math.floor(at / view.size) - view.page
    if (!delta) {
      const row = at % view.size
      if (view.rows[row] !== target.id) return { ok: false, reason: '「他」列表与显示行不符' }
      if (view.selected === target.id) return { ok: true }
      await tap({ gx: 315, gy: 220 + 45 * row }, '近代化：选择舰队外 ' + target.name)
      await pacing.pause(950)
      const selected = await waitSelection(gameFilter, v => v.other && v.selected === target.id)
      if (selected) return { ok: true }
      return { ok: false, reason: '未选中目标舰娘 #' + target.id + '，已停止' }
    }
    if (visited.has(view.page) || visited.size >= Math.ceil(view.ids.length / view.size)) {
      return { ok: false, reason: '「他」列表翻页未生效，已停止' }
    }
    visited.add(view.page)
    const dest = view.page + delta + 1
    const index = view.pages.includes(dest) ? view.pages.indexOf(dest)
      : view.pages.indexOf(view.page + 1 + Math.sign(delta))
    const gx = Math.abs(delta) >= 3 ? (delta > 0 ? 422 : 209) : index >= 0 ? 256 + 60 * index : 0
    if (!gx) return { ok: false, reason: '无法确认「他」列表页码' }
    await tap({ gx, gy: 672 }, '近代化：「他」列表翻页')
    await pacing.pause(650)
    view = null
  }
}

async function verifyOtherBatch(target, ids, gameFilter) {
  const live = modernizePlan.listAllShips().find(s => s.id === target.id)
  if (!live || live.deckId || live.sailing || live.docked || !live.canModernize) return false
  // Slot order does not affect consumption. Require the exact same unique instances.
  return Boolean(await waitSelection(gameFilter, view =>
    view.selected === target.id && view.target === target.id &&
    Array.isArray(view.fodder) && view.fodder.length === ids.length &&
    ids.every(id => view.fodder.includes(id))))
}

/**
 * Execute one 近代化改修 batch.
 *
 * @param {object} [planInput] optional precomputed plan from `modernizePlan.planNextAction()`
 * @param {{manual?: boolean, useFilter?: boolean}} [options]
 * @returns {Promise<{ok: boolean, target?: object, consumed?: number, gained?: object, powerupFlag?: number, reason?: string}>}
 */
async function runModernize(planInput, options = {}) {
  if (isBusy()) return { ok: false, reason: '近代化改修流程已在执行' }
  const liveCfg = require('./settings').settings.get()
  if (liveCfg.master && require('./factory-flow').ownsClient(liveCfg)) {
    return { ok: false, reason: '工厂日常进行中，暂停近代化改修，保留待解体舰娘' }
  }
  const cfg = { ...(liveCfg.modernize || {}), ...(options.config || {}) }
  if (!liveCfg.master && !options.manual) return { ok: false, reason: '总开关已关闭，未执行' }

  const plan =
    planInput && planInput.ok && planInput.target && Array.isArray(planInput.batch) && planInput.batch.length
      ? planInput
      : modernizePlan.planNextAction(cfg)

  if (!plan || !plan.ok) {
    return { ok: false, reason: (plan && plan.reason) || '没有可执行的目标或素材舰' }
  }

  const target = modernizePlan.listAllShips().find(s => s.id === Number(plan.target.id))
  if (!target || !target.canModernize) {
    return { ok: false, reason: '目标舰娘已满改修或不在母港' }
  }
  if (target.sailing || target.docked) {
    return { ok: false, reason: `${target.name} 当前正在远征或入渠，无法改修` }
  }

  const fodderIds = plan.batch.map(f => Number(f.id)).filter(n => n > 0)
  if (!fodderIds.length || fodderIds.length > 5 || new Set(fodderIds).size !== plan.batch.length) {
    return { ok: false, reason: '改修素材编号重复或数量异常，已停止' }
  }
  const maxLv = cfg.maxFodderLevel !== undefined ? Math.max(1, Number(cfg.maxFodderLevel) || 1) : 1
  const safetyCheck = assertFodderStillSafe(fodderIds, target.id, maxLv)
  if (!safetyCheck.ok) return { ok: false, reason: safetyCheck.reason }

  manualRun = Boolean(options.manual)
  takeLock()
  const gameFilter = require('./game-filter')
  let useFilter = false
  let offResponse = null
  let recover = false
  const recoverPort = () => require('./expedition-flow').returnToPort(2, { verifiedOnly: true, manual: manualRun })

  try {
    const caps = readiness({ deckId: target.deckId, shipIndex: target.slotIndex })
    if (!caps.ok) {
      return {
        ok: false,
        missing: caps.missing,
        reason: `缺少近代化改修锚点（请在「设置 → 画面校准」校准）：${caps.missing.join('、')}`,
      }
    }

    if (options.useFilter !== false) {
      useFilter = await gameFilter.beginForModernize(fodderIds, {
        label: `近代化素材(${target.name})`,
      })
    }

    const entered = await remodelFlow.goToRemodel()
    if (!entered.ok) return { ok: false, reason: entered.reason }

    if (target.deckId > 0) {
      await pressAnchor('remodel.deck' + target.deckId, '近代化：切到第 ' + target.deckId + ' 舰队')
      await pacing.pause(1000)
      await pressAnchor('remodel.ship' + (target.slotIndex + 1), '近代化：选择 ' + target.name)
      await pacing.pause(1100)
    } else {
      recover = true
      let initial = await gameFilter.remodelSelection().catch(() => null)
      if (initial?.ok && initial.target > 0) {
        recover = false
        if (!(await recoverPort()).ok) return { ok: false, reason: '上次改修页面未退出，请手动返回母港' }
        const reopened = await remodelFlow.goToRemodel()
        if (!reopened.ok) return reopened
        initial = await gameFilter.remodelSelection().catch(() => null)
        if (initial?.target > 0) return { ok: false, reason: '改修页面仍有未退出的目标，已停止' }
        recover = true
      }
      const selected = await selectOtherShip(target, gameFilter, initial)
      if (!selected.ok) return selected
    }
    await pressAnchor('modernize.tab', '切换到「近代化改修」')
    await pacing.pause(1100)

    if (!target.deckId && !(await verifyOtherBatch(target, [], gameFilter))) {
      return { ok: false, reason: '未确认舰队外改修目标，停止选择素材' }
    }

    const beforeStats = {
      firepower: target.stats.firepower.added,
      torpedo: target.stats.torpedo.added,
      antiAir: target.stats.antiAir.added,
      armor: target.stats.armor.added,
    }

    for (let k = 0; k < fodderIds.length; k += 1) {
      const fid = fodderIds[k]
      const fodder = safetyCheck.all.find(s => s.id === fid)
      const slotPt = fodderSlotPoint(k)
      if (!slotPt) return { ok: false, reason: '未校准 modernize.slot1 / modernize.slot2' }

      const remainingIds = fodderIds.slice(k)
      if (useFilter) {
        await gameFilter.beginForModernize(remainingIds, {
          exclude: fodderIds.slice(0, k),
          label: `近代化素材(${target.name})`,
        })
      }

      await tap(slotPt, `近代化：选择第 ${k + 1} 素材槽`)
      await pacing.pause(1100)

      const pickerOpen = await waitForFodderPicker()
      if (pickerOpen === false) {
        return {
          ok: false,
          reason: `第 ${k + 1} 个素材槽没有打开选船列表（该槽已满或不是下一个可选的槽），已停止`,
        }
      }

      let filteredMatch = false
      if (useFilter) {
        const st = await gameFilter.status().catch(() => null)
        const meta = st && st.ok ? st.shipMeta : null
        filteredMatch = Boolean(
          meta &&
            meta.mode === 'fodder' &&
            meta.shown > 0 &&
            Array.isArray(meta.ids) &&
            Number(meta.ids[0]) === fid,
        )
      }

      const spot = await fodderPlacement(fid, fodder, {
        requireLive: !target.deckId,
        filteredMatch,
        all: safetyCheck.all,
        targetId: target.id,
        used: fodderIds.slice(0, k),
      })
      if (!spot.ok) return { ok: false, reason: spot.reason }

      const paged = await goToFodderPage(spot.page)
      if (!paged.ok) return { ok: false, reason: paged.reason }
      const rowPt = fodderRowPoint(spot.row)
      if (!rowPt) return { ok: false, reason: '未校准 modernize.shipRow1 / modernize.shipRow2' }
      await tap(rowPt, `近代化：选素材 ${fodder.name} Lv${fodder.lv}（第 ${spot.page} 页第 ${spot.row + 1} 行）`)

      await pacing.pause(800)
      // This client closes the list as soon as a row is pressed, so there is nothing to confirm.
      // Press 決定 only on a client that draws one and has had it calibrated.
      if (anchorOf('modernize.shipConfirm')) {
        await pressAnchor('modernize.shipConfirm', '近代化：确认素材舰')
        await pacing.pause(1000)
      }
      if (!target.deckId && !(await verifyOtherBatch(target, fodderIds.slice(0, k + 1), gameFilter))) {
        return { ok: false, reason: `第 ${k + 1} 艘素材核对失败，预期 #${fid}，已停止` }
      }
    }

    const preConfirm = assertFodderStillSafe(fodderIds, target.id, maxLv)
    if (!preConfirm.ok) return { ok: false, reason: preConfirm.reason }

    if (!target.deckId && !(await verifyOtherBatch(target, fodderIds, gameFilter))) {
      return { ok: false, reason: '改修目标或素材实例不符，取消改修' }
    }

    const waiter = { packet: null }
    offResponse = poi.onResponse(detail => {
      const p = String((detail && detail.path) || '')
      if (p.endsWith('api_req_kaisou/powerup')) waiter.packet = detail
    })

    recover = false
    await pressAnchor('modernize.start', '点击「近代化改修開始」')
    await pacing.pause(1000)
    if (!target.deckId && !(await verifyOtherBatch(target, fodderIds, gameFilter))) {
      return { ok: false, reason: '改修确认时目标或素材已变化，未提交' }
    }
    const finalCheck = assertFodderStillSafe(fodderIds, target.id, maxLv)
    if (!finalCheck.ok) return { ok: false, reason: finalCheck.reason }
    await pressAnchor('modernize.confirm', '确认执行近代化改修')

    const settled = await waitForPowerupResult(target.id, fodderIds, waiter, 15000)
    if (!settled.ok) {
      return { ok: false, reason: '等待近代化改修响应超时，未确认素材消耗' }
    }

    // Dismiss the result banner / animation and return cleanly to port.
    await pacing.pause(2200)
    await tap(DEFAULT_RESULT_TAP, '关闭近代化改修结果')
    await pacing.pause(1200)

    const home = await require('./expedition-flow')
      .returnToPort(3, { manual: manualRun })
      .catch(err => ({ ok: false, reason: err && err.message }))
    if (!home.ok) {
      log.warn(`近代化改修完成，但没能回到母港：${home.reason || home.via || '未知原因'}`)
    }
    // The powerup response does not touch poi's ship store, so the new stat values only arrive with
    // the port packet that going home fetches.  Reading before that reported "no gain at all" for a
    // run that had gained plenty.
    await pacing.pause(600)

    const afterShip = modernizePlan.listAllShips().find(s => s.id === target.id)
    const gained = {
      firepower: afterShip ? Math.max(0, afterShip.stats.firepower.added - beforeStats.firepower) : 0,
      torpedo: afterShip ? Math.max(0, afterShip.stats.torpedo.added - beforeStats.torpedo) : 0,
      antiAir: afterShip ? Math.max(0, afterShip.stats.antiAir.added - beforeStats.antiAir) : 0,
      armor: afterShip ? Math.max(0, afterShip.stats.armor.added - beforeStats.armor) : 0,
    }
    const gainParts = modernizePlan.STAT_DEFS.filter(d => gained[d.key] > 0).map(d => `${d.label}+${gained[d.key]}`)
    const powerupFlag =
      settled.packet && settled.packet.body && settled.packet.body.api_data
        ? Number(settled.packet.body.api_data.api_powerup_flag)
        : gainParts.length
          ? 1
          : 0

    log.info(
      `近代化改修完成：${target.name}（消耗 ${fodderIds.length} 艘，` +
        `${gainParts.length ? gainParts.join('、') : powerupFlag === 0 ? '未触发成功加成' : '已确认'}）`,
    )

    return {
      ok: true,
      target: afterShip || target,
      consumed: fodderIds.length,
      fodderIds,
      gained,
      powerupFlag,
      home,
    }
  } finally {
    if (typeof offResponse === 'function') offResponse()
    if (recover && (manualRun || require('./settings').settings.get().master)) {
      await recoverPort().catch(() => {})
    }
    if (useFilter) await gameFilter.endApply().catch(() => {})
    releaseLock()
    manualRun = false
  }
}

module.exports = {
  ROWS_PER_PAGE,
  REQUIRED_BASE,
  isBusy,
  readiness,
  fodderSlotPoint,
  fodderRowPoint,
  fodderPickerOpen,
  pagerLayout,
  assertFodderStillSafe,
  runModernize,
}

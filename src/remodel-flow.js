'use strict'

/**
 * Automatic equipment mounting on the 改装 (Remodel) screen.
 *
 * Driven by calibrated `remodel.*` UI anchors in `src/ui-anchors.js` and
 * verified directly against `poi`'s live ship/equipment store (`api_get_member/ship3`,
 * `api_req_kaisou/slotset`, `api_req_kaisou/unsetslot_all`, `api_req_kaisou/slot_deprive`).
 *
 * Every click goes through one `tap()` helper that parks the cursor afterwards, and
 * row targeting is self-correcting: if clicking row N equips a different item than the
 * assumed picker order predicted, the observed item reveals the row offset for a retry.
 */

const bridge = require('./bridge')
const poi = require('./poi')
const domain = require('./domain')
const equipment = require('./equipment')
const equipPlan = require('./equip-plan')
const uiAnchors = require('./ui-anchors')
const pacing = require('./pacing')
const { log } = require('./log')
const { sleep } = require('./util')

const EQUIP_ROWS_PER_PAGE = 10
const BUSY_STALE_MS = 180000

const REQUIRED_BASE = [
  'port.remodel',
  'remodel.deck1',
  'remodel.ship1',
  'remodel.slot1',
  'remodel.slot2',
  'remodel.slot3',
  'remodel.equipRow1',
  'remodel.equipRow2',
  'remodel.equipConfirm',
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

/** Single click primitive; always parks the pointer away from animated UI buttons. */
async function tap(point, label) {
  bridge.assertNotStopped()
  if (!point || !Number.isFinite(point.gx) || !Number.isFinite(point.gy)) {
    throw new Error(`改装坐标缺失：${label}`)
  }
  await bridge.clickGameDirect(point.gx, point.gy, { source: label, force: true, manual: manualRun })
  await bridge.hoverAway().catch(() => {})
  return point
}

function anchorOf(name) {
  const anchors = uiAnchors.load()
  return anchors[name] || null
}

/** Verify (optional) and click a calibrated anchor through `tap()`. */
async function pressAnchor(name, label, options = {}) {
  const anchor = anchorOf(name)
  if (!anchor) throw new Error(`改装锚点未校准：${name}`)
  let target = { gx: anchor.gx, gy: anchor.gy }
  if (options.verify) {
    const check = await uiAnchors.verify(bridge, name, { local: true }).catch(() => ({ ok: false }))
    if (check.ok && check.gx !== undefined && check.gy !== undefined) {
      target = { gx: check.gx, gy: check.gy }
    } else if (options.strict) {
      throw new Error(`改装画面与锚点 ${name} 不符（匹配 ${check.score || 0}）`)
    }
  }
  return tap(target, label || name)
}

/**
 * Is the picker currently in 「他艦装備中」 mode?
 *
 * The calibrated anchor is a patch of the button in its *default* (free-list) state,
 * so a match means the filter is OFF and a miss means it is ON.  Verified against the
 * list length: matched → the free list (67 pages), missed → other-ship equipment
 * (38 pages).  Reading it beats tracking presses, because the button keeps its state
 * between slots and a blind press toggles it the wrong way.
 */
async function isShowEquippedOn() {
  const hit = await uiAnchors
    .verify(bridge, 'remodel.showEquipped', { local: true })
    .catch(() => ({ ok: false }))
  return !(hit && hit.ok)
}

/**
 * Put the picker into the wanted 「他艦装備中」 state.
 *
 * Off lists only free equipment, on lists only equipment held by other ships; the two
 * are never mixed.  Reads the state first, presses only on a mismatch, and confirms the
 * press landed (retrying once) so a dropped click cannot leave the wrong list open.
 */
async function setShowEquipped(on) {
  const want = Boolean(on)
  // Without the anchor the filter cannot be read or switched; the picker opens on the
  // free list, so a plain equip still works.  The deprive path checks `canDeprive`
  // before it gets here, so a missing anchor there fails with a clear reason instead.
  if (!anchorOf('remodel.showEquipped')) return
  if ((await isShowEquippedOn()) === want) return
  await pressAnchor('remodel.showEquipped', want ? '切换显示他艦装備' : '关闭他艦装備')
  await pacing.pause(900)
  if ((await isShowEquippedOn()) !== want) {
    await pressAnchor('remodel.showEquipped', want ? '切换显示他艦装備' : '关闭他艦装備')
    await pacing.pause(900)
  }
}

/** Check which required / optional `remodel.*` anchors are calibrated. */
function readiness(options = {}) {
  const anchors = uiAnchors.load()
  const required = REQUIRED_BASE.slice()
  const deckId = Number(options.deckId) || 0
  if (deckId >= 1 && deckId <= 4) {
    const key = `remodel.deck${deckId}`
    if (!required.includes(key)) required.push(key)
  }
  for (const idx of options.shipIndices || []) {
    if (idx >= 0 && idx < 6) {
      const key = `remodel.ship${idx + 1}`
      if (!required.includes(key)) required.push(key)
    }
  }
  for (const slot of options.slotIndices || []) {
    if (slot >= 0 && slot < 5) {
      const key = `remodel.slot${slot + 1}`
      if (!required.includes(key)) required.push(key)
    }
  }
  const missing = required.filter(name => !anchors[name])
  return {
    ok: missing.length === 0,
    missing,
    canPage: Boolean(anchors['remodel.pager1'] && anchors['remodel.pager5']),
    canUnsetAll: Boolean(anchors['remodel.unsetAll']),
    canRemove: Boolean(anchors['remodel.equipRemove']),
    canDeprive: Boolean(anchors['remodel.showEquipped'] && anchors['remodel.depriveConfirm']),
  }
}

/** Row centre for a 0-based row in the current equipment picker page. */
function equipRowPoint(rowInPage, anchors = uiAnchors.load()) {
  const row1 = anchors['remodel.equipRow1']
  const row2 = anchors['remodel.equipRow2']
  if (!row1 || !row2) return null
  const pitch = Math.max(20, Math.round(row2.gy - row1.gy))
  return {
    gx: row1.gx,
    gy: row1.gy + rowInPage * pitch,
  }
}

/** Derive the 5-cell pager geometry from `remodel.pager1` and `remodel.pager5`. */
function pagerLayout(anchors = uiAnchors.load()) {
  const p1 = anchors['remodel.pager1']
  const p5 = anchors['remodel.pager5']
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

async function detectRemodelScreen() {
  const { apiScreen } = require('./expedition-flow')
  if (apiScreen().screen === 'remodel') return { screen: 'remodel', via: 'api' }
  if (uiAnchors.ready('remodel.deck1')) {
    const hit = await uiAnchors.verify(bridge, 'remodel.deck1', { local: true }).catch(() => ({ ok: false }))
    if (hit.ok) return { screen: 'remodel', via: 'anchor', score: hit.score }
  }
  return { screen: 'unknown' }
}

/** Navigate from the port into the 改装 screen. */
async function goToRemodel(maxSteps = 3) {
  const expeditionFlow = require('./expedition-flow')
  for (let i = 0; i < maxSteps; i += 1) {
    const state = await detectRemodelScreen()
    if (state.screen === 'remodel') return { ok: true }
    if (i === 0) {
      await expeditionFlow.clearPortOverlays({ manual: manualRun }).catch(() => {})
    }
    await pressAnchor('port.remodel', '母港「改装」')
    await pacing.pause(2400)
  }
  const finalState = await detectRemodelScreen()
  if (finalState.screen === 'remodel') return { ok: true }
  return { ok: false, reason: '没有进入改装界面（未收到 api_get_member/ship3）' }
}

async function goToEquipPage(page) {
  if (page <= 1) {
    const layout = pagerLayout()
    if (!layout) return { ok: true, assumed: 'page1' }
  }
  const layout = pagerLayout()
  if (!layout) {
    return { ok: false, reason: `装备位于第 ${page} 页，但未校准 remodel.pager1 / remodel.pager5` }
  }
  const pager = require('./formation-pager')
  // A landing craft can sit 30+ pages in (type 24 comes late), and each pass advances
  // at most one screenful, so the old limit of six passes could never reach it.
  for (let guard = 0; guard < 40; guard += 1) {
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
    // Click the cell positions the frame actually shows: the fixed layout drifts once page numbers
    // reach two digits, which made "next page" jump an unpredictable number of pages and left the
    // target unreachable. `readPager` returns the measured centres in `bar.xs`.
    const xs = bar.xs || layout.xs
    const slot = pager.slotForPage(bar, page, { ...layout, xs })
    if (slot < 0) {
      const forward = page > bar.currentPage
      const step = forward ? xs.length - 1 : 0
      await tap({ gx: xs[step], gy: layout.y }, `装备翻页 → 第 ${bar.leftPage + step} 页`)
      await pacing.pause(1100)
      continue
    }
    await tap({ gx: xs[slot], gy: layout.y }, `点装备页码 → 第 ${page} 页`)
    await pacing.pause(1100)
  }
  return { ok: false, reason: `没能翻到装备第 ${page} 页` }
}

function readShipSlot(shipId, slotIndex) {
  const ships = poi.getShips() || {}
  const ship = ships[shipId] || ships[String(shipId)]
  if (!ship || !Array.isArray(ship.api_slot)) return null
  const instanceId = Math.max(0, Number(ship.api_slot[slotIndex]) || 0)
  if (!instanceId) return { instanceId: 0, masterId: 0, level: 0, alv: 0 }
  const equips = poi.getStore('info.equips') || {}
  const inst = equips[instanceId] || equips[String(instanceId)]
  return {
    instanceId,
    masterId: inst ? Math.max(0, Number(inst.api_slotitem_id) || 0) : 0,
    level: inst ? Number(inst.api_level) || 0 : 0,
    alv: inst ? Number(inst.api_alv) || 0 : 0,
  }
}

async function waitForSlotChange(shipId, slotIndex, previousInstanceId, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs
  let last = readShipSlot(shipId, slotIndex)
  while (Date.now() < deadline) {
    last = readShipSlot(shipId, slotIndex)
    if (last && last.instanceId !== Number(previousInstanceId || 0)) {
      return { ok: true, observed: last }
    }
    // eslint-disable-next-line no-await-in-loop
    await sleep(300)
  }
  return { ok: false, observed: last }
}

async function waitForAllCleared(shipId, slotCount, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    let empty = true
    for (let i = 0; i < slotCount; i += 1) {
      const slot = readShipSlot(shipId, i)
      if (slot && slot.instanceId > 0) {
        empty = false
        break
      }
    }
    if (empty) return { ok: true }
    // eslint-disable-next-line no-await-in-loop
    await sleep(300)
  }
  return { ok: false }
}

function liveShipObject(shipId) {
  const candidate = domain.candidateShips().find(s => Number(s.id) === Number(shipId))
  if (candidate) return candidate
  const raw = (poi.getShips() || {})[shipId] || (poi.getShips() || {})[String(shipId)]
  if (!raw) return null
  const master = domain.shipMaster(raw.api_ship_id) || {}
  const typeMaster = domain.shipTypeMaster(master.api_stype) || {}
  return {
    id: Number(raw.api_id),
    name: master.api_name || `#${shipId}`,
    displayName: master.api_name || `#${shipId}`,
    api_stype: Number(master.api_stype) || 0,
    api_slot: raw.api_slot || [],
    slotCount: Number(raw.api_slotnum) || (raw.api_slot || []).length || 4,
    equipType: typeMaster.api_equip_type || null,
  }
}

/** Equip one slot of the currently selected ship on the 改装 screen. */
async function equipOneSlot(ship, slotPlan, caps, options = {}) {
  const slotIndex = slotPlan.slot
  const current = readShipSlot(ship.id, slotIndex)
  const previousInstanceId = current ? current.instanceId : 0

  if (slotPlan.action === 'remove') {
    if (!previousInstanceId) return { ok: true, skipped: true }
    if (!caps.canRemove) {
      if (options.ignoreEmptyWithoutRemove) {
        log.warn(`改装：第 ${slotIndex + 1} 槽未卸下（未校准 remodel.equipRemove）`)
        return { ok: true, skipped: true }
      }
      return { ok: false, reason: `第 ${slotIndex + 1} 槽需要卸下装备，但未校准 remodel.equipRemove` }
    }
    await pressAnchor(`remodel.slot${slotIndex + 1}`, `改装：第 ${slotIndex + 1} 装备槽`)
    await pacing.pause(1100)
    await pressAnchor('remodel.equipRemove', `卸下第 ${slotIndex + 1} 槽装备`)
    await pacing.pause(1100)
    const waited = await waitForSlotChange(ship.id, slotIndex, previousInstanceId)
    if (!waited.ok || waited.observed.instanceId !== 0) {
      return { ok: false, reason: `第 ${slotIndex + 1} 槽卸下未生效` }
    }
    return { ok: true }
  }

  if (current && current.masterId === slotPlan.masterId) {
    return { ok: true, already: true }
  }

  const useDeprive = Number(slotPlan.fromShip) > 0
  if (useDeprive && !caps.canDeprive) {
    return {
      ok: false,
      reason: `装备「${slotPlan.name || slotPlan.masterId}」目前在闲置舰娘 #${slotPlan.fromShip} 身上，需要校准 remodel.showEquipped 和 remodel.depriveConfirm`,
    }
  }

  const inv = equipment.inventory({ forDeck: 0 })
  // One row per physical instance, matching the picker: it does not group identical
  // equipment, so a stacked model shifted every target row.
  const rows = equipPlan.pickerRowsForShip(ship, inv, { includeEquipped: useDeprive, stack: false })
  const target = equipPlan.findPickerTarget(rows, slotPlan)
  if (target < 0) {
    return { ok: false, reason: `在可用装备列表里找不到「${slotPlan.name || `#${slotPlan.masterId}`}」` }
  }

  const attempt = async index => {
    const before = readShipSlot(ship.id, slotIndex)
    const prevId = before ? before.instanceId : 0
    const page = Math.floor(index / EQUIP_ROWS_PER_PAGE) + 1
    const rowInPage = index % EQUIP_ROWS_PER_PAGE
    const rowPt = equipRowPoint(rowInPage)
    if (!rowPt) return { ok: false, reason: '未校准 remodel.equipRow1 / remodel.equipRow2' }

    await pressAnchor(`remodel.slot${slotIndex + 1}`, `改装：打开第 ${slotIndex + 1} 装备槽`)
    await pacing.pause(1200)

    // Match the picker's list to the row model: free-only for a plain equip, other-ship
    // equipment only when the item has to be taken off another ship.
    await setShowEquipped(useDeprive)

    const paged = await goToEquipPage(page)
    if (!paged.ok) return { ok: false, reason: paged.reason }

    await tap(rowPt, `选装备第 ${rowInPage + 1} 行（第 ${page} 页）`)
    await pacing.pause(800)
    await pressAnchor('remodel.equipConfirm', '确认装備')
    await pacing.pause(1000)

    if (useDeprive) {
      await pressAnchor('remodel.depriveConfirm', '确认跨船拆装')
      await pacing.pause(1000)
    }

    const waited = await waitForSlotChange(ship.id, slotIndex, prevId, 8000)
    return { ok: waited.ok, observed: waited.observed }
  }

  // Click, read back, and correct from the instance that actually landed.  The picker
  // order can differ from the model by a few rows (data snapshot, mountability gaps), so
  // one correction is not always enough; iterate a bounded number of times, and treat
  // "no progress" as a failure instead of looping.
  let targetIndex = target
  let observed = null
  for (let round = 0; round < 3; round += 1) {
    // eslint-disable-next-line no-await-in-loop
    const res = await attempt(targetIndex)
    if (res.reason) return { ok: false, reason: res.reason }
    observed = res.observed
    if (res.ok && observed && observed.masterId === slotPlan.masterId) {
      return { ok: true, row: targetIndex }
    }
    // The equipped instance id is unique, so it pins the row the game actually used even
    // when several rows share a name (the old name+level lookup returned the first copy
    // and produced a wrong offset).
    const actualIndex =
      observed && observed.instanceId
        ? rows.findIndex(row => row.instanceIds && row.instanceIds.includes(Number(observed.instanceId)))
        : observed && observed.masterId
          ? equipPlan.findObservedRowIndex(rows, observed)
          : -1
    if (actualIndex < 0) break
    const offset = actualIndex - targetIndex
    const next = targetIndex - offset
    if (next === targetIndex || next < 0 || next >= rows.length) break
    log.info(`改装：装备列表顺序偏移 ${offset}，改用第 ${next + 1} 项重试`)
    targetIndex = next
  }
  return {
    ok: false,
    reason: `第 ${slotIndex + 1} 槽换装失败（预期 #${slotPlan.masterId}，实际 #${(observed && observed.masterId) || 0}）`,
  }
}

/**
 * Apply a desired equipment loadout to the ships currently in `deckId`.
 *
 * @param {number} deckId 1..4
 * @param {Array<Array<number|object>|null>} desiredEquips per-slot desired equipment
 * @param {object} [options] `{ manual?: boolean, byInstance?: boolean, allowStripIdle?: boolean }`
 * @returns {Promise<{ok: boolean, changed: number, skipped?: boolean, warnings?: string[], reason?: string, home?: object}>}
 */
async function applyDeckEquipment(deckId, desiredEquips, options = {}) {
  if (isBusy()) return { ok: false, reason: '改装换装流程已在执行' }
  const id = Number(deckId)
  if (!id || id < 1 || id > 4) return { ok: false, reason: `无效舰队 ${deckId}` }
  if (!equipPlan.hasManagedEquips(desiredEquips)) {
    return { ok: true, changed: 0, skipped: true, home: { ok: true, via: 'no-equips' } }
  }

  const live = require('./settings').settings.get()
  if (!live.master && !options.manual) return { ok: false, reason: '总开关已关闭，未执行' }

  const deck = domain.getDeck(id)
  if (!deck) return { ok: false, reason: `找不到第 ${id} 舰队` }
  const ships = (deck.api_ship || []).map(n => Math.max(0, Number(n) || 0)).slice(0, 6)
  const equipsMap = poi.getStore('info.equips') || {}
  const inv = equipment.inventory({ forDeck: id })

  const plan = equipPlan.planDeckLoadout({
    deckId: id,
    ships,
    desiredEquips,
    shipLookup: liveShipObject,
    inventory: inv,
    equipsMap,
    options: {
      byInstance: Boolean(options.byInstance),
      allowStripIdle: options.allowStripIdle !== false,
    },
  })

  for (const warn of plan.warnings) log.warn(`[自动换装] ${warn}`)
  if (!plan.needsChange) {
    return {
      ok: true,
      changed: 0,
      skipped: true,
      warnings: plan.warnings,
      home: { ok: true, via: 'already-matched' },
    }
  }

  const changedSteps = plan.steps.filter(s => s.changed)
  const neededShips = changedSteps.map(s => s.slotIndex)
  const neededSlots = []
  for (const s of changedSteps) {
    for (const p of s.slots) {
      if (p.action === 'equip' || p.action === 'remove') neededSlots.push(p.slot)
    }
  }
  const caps = readiness({ deckId: id, shipIndices: neededShips, slotIndices: neededSlots })
  if (!caps.ok) {
    return {
      ok: false,
      missing: caps.missing,
      warnings: plan.warnings,
      reason: `缺少改装锚点（请在「设置 → 画面校准」校准）：${caps.missing.join('、')}`,
    }
  }

  takeLock()
  manualRun = Boolean(options.manual)
  let changed = 0
  try {
    const entered = await goToRemodel()
    if (!entered.ok) return { ok: false, changed, reason: entered.reason, warnings: plan.warnings }

    await pressAnchor(`remodel.deck${id}`, `改装：切到第 ${id} 舰队`)
    await pacing.pause(1100)

    for (const step of changedSteps) {
      await pressAnchor(`remodel.ship${step.slotIndex + 1}`, `改装：选择第 ${step.slotIndex + 1} 号位 ${step.shipName}`)
      await pacing.pause(1200)

      const ship = liveShipObject(step.shipId)
      if (!ship) return { ok: false, changed, reason: `找不到舰娘 #${step.shipId}`, warnings: plan.warnings }

      if (step.useUnsetAll && caps.canUnsetAll) {
        const hasAny = Array.from({ length: step.slotCount }, (_, idx) => readShipSlot(ship.id, idx))
          .some(slot => slot && slot.instanceId > 0)
        if (hasAny) {
          await pressAnchor('remodel.unsetAll', `改装：全解除 ${step.shipName}`)
          await pacing.pause(1100)
          const cleared = await waitForAllCleared(ship.id, step.slotCount, 6000)
          if (!cleared.ok) {
            log.warn(`改装：${step.shipName} 全解除未立即生效，继续逐槽覆盖`)
          }
        }
      }

      for (const slotPlan of step.slots) {
        if (slotPlan.action === 'keep' || slotPlan.action === 'missing') continue
        // eslint-disable-next-line no-await-in-loop
        const res = await equipOneSlot(ship, slotPlan, caps, options)
        if (!res.ok) {
          return { ok: false, changed, reason: `${step.shipName} ${res.reason}`, warnings: plan.warnings }
        }
        if (!res.already && !res.skipped) changed += 1
      }
      log.info(`改装完成：${step.shipName}`)
    }

    const home = await require('./expedition-flow')
      .returnToPort()
      .catch(err => ({ ok: false, reason: err && err.message }))
    if (!home.ok) {
      log.warn(`换装完成，但没能回到母港：${home.reason || home.via || '未知原因'}`)
    }
    return { ok: true, changed, warnings: plan.warnings, home }
  } finally {
    releaseLock()
    manualRun = false
  }
}

module.exports = {
  EQUIP_ROWS_PER_PAGE,
  REQUIRED_BASE,
  isBusy,
  readiness,
  equipRowPoint,
  pagerLayout,
  detectRemodelScreen,
  goToRemodel,
  applyDeckEquipment,
}

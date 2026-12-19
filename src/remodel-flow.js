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
async function tap(point, label, manual = manualRun) {
  bridge.assertNotStopped()
  if (!point || !Number.isFinite(point.gx) || !Number.isFinite(point.gy)) {
    throw new Error(`改装坐标缺失：${label}`)
  }
  await bridge.clickGameDirect(point.gx, point.gy, { source: label, force: true, manual })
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
    const check = await uiAnchors
      .verify(bridge, name, { local: true, marginX: options.marginX, marginY: options.marginY })
      .catch(() => ({ ok: false }))
    if (check.ok && check.gx !== undefined && check.gy !== undefined) {
      target = { gx: check.gx, gy: check.gy }
    } else if (options.strict) {
      throw new Error(`改装画面与锚点 ${name} 不符（匹配 ${check.score || 0}）`)
    }
  }
  return tap(target, label || name)
}

/**
 * Press the × at the left of the equipment slot list, which takes every item off the ship.
 *
 * Its height is not fixed: the × hangs at the bottom of the slot list, so a 6-slot ship draws it
 * about a hundred pixels lower than a 3-slot one.  A recorded coordinate therefore only fits the
 * ship it was recorded on, and a hard-coded one put the press in the middle of a slot row instead —
 * measured, the press landed on the equipment list and opened a 変更確認 dialog for the wrong item.
 *
 * So the × is *found*, not assumed: the anchor holds a patch of the glyph and the search window is
 * tall enough to cover every slot count.  The recorded coordinate is only the centre of that
 * window.  When nothing is equipped the client does not draw the × at all — callers check that
 * first, and a miss here is reported rather than clicked blind.
 *
 * @returns {Promise<{ok: boolean, gx?: number, gy?: number, reason?: string}>}
 */
async function clearAllEquipment(label) {
  if (uiAnchors.ready('remodel.clearAll')) {
    const hit = await uiAnchors
      .verify(bridge, 'remodel.clearAll', { local: true, marginX: 30, marginY: 220 })
      .catch(() => ({ ok: false }))
    if (hit.ok) {
      await tap({ gx: hit.gx, gy: hit.gy }, label)
      return { ok: true, gx: hit.gx, gy: hit.gy, score: hit.score }
    }
  }
  return { ok: false, reason: '未识别到全解除按钮，跳过清空' }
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
    canUnsetAll: Boolean(anchors['remodel.clearAll']),
    canRemove: Boolean(anchors['remodel.equipRemove']),
    canDeprive: Boolean(anchors['remodel.showEquipped'] && anchors['remodel.depriveConfirm']),
  }
}

/**
 * Where the × of one equipment slot sits.
 *
 * The × is drawn on the slot row itself, at the right end of the 艦船ステータス panel, and every
 * row uses the same column — so the row pitch of the slot anchors is all that is needed.  The
 * calibrated `remodel.equipRemove` is the × of slot 1 and doubles as the column.
 */
function slotRemovePoint(slotIndex, anchors = uiAnchors.load()) {
  const base = anchors['remodel.equipRemove']
  if (!base) return null
  const s1 = anchors['remodel.slot1']
  const s2 = anchors['remodel.slot2']
  const pitch = s1 && s2 ? Math.max(20, Math.round(s2.gy - s1.gy)) : 46
  return { gx: base.gx, gy: base.gy + Number(slotIndex) * pitch }
}

/**
 * Row centre for a 0-based row in the current equipment picker page.
 */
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

// ship3 can arrive at port and the deck-number tab is not unique to 改装.
// Check the port buttons together on one frame before trusting any scene object.
async function detectRemodelScreen({ requireSelector = false } = {}) {
  const frame = await uiAnchors.grabFrame(bridge).catch(() => null)
  if (!frame) return { screen: 'unknown' }
  const check = name => uiAnchors.verify(bridge, name, { frame, local: true }).catch(() => null)
  const sortie = await check('port.sortie')
  const button = await check('port.remodel')
  if (sortie?.ok || button?.ok) {
    return sortie?.ok && button?.ok ? { screen: 'port', button } : { screen: 'unknown' }
  }
  const filter = require('./game-filter')
  const selection = await filter.remodelSelection().catch(() => null)
  if (selection?.ok) return { screen: 'remodel', via: 'selector', selection }
  if (!requireSelector) {
    const page = await filter.screen().catch(() => null)
    if (page?.ok && page.overlay === 'remodel') return { screen: 'remodel', via: 'scene' }
  }
  return { screen: 'unknown' }
}

async function goToRemodel(maxSteps = 3, options = {}) {
  const expedition = require('./expedition-flow')
  const manual = options.manual ?? manualRun
  let state = await detectRemodelScreen(options)
  if (state.screen === 'remodel') return { ok: true, selection: state.selection }
  if (state.screen !== 'port') {
    const home = await expedition.returnToPort(maxSteps, { manual, verifiedOnly: true })
    if (!home.ok) return { ok: false, reason: '未确认母港或改装页面，停止导航' }
    state = await detectRemodelScreen(options)
  }
  if (state.screen !== 'port') return { ok: false, reason: '未同时识别母港「出撃」和「改装」，未点击' }
  await tap(state.button, '母港「改装」', manual)
  await pacing.pause(1500)
  // Poll through the transition without pressing the port button a second time.
  for (let i = 0; i < 8; i++) {
    state = await detectRemodelScreen(options)
    if (state.screen === 'remodel') return { ok: true, selection: state.selection }
    await pacing.pause(350)
  }
  return { ok: false, reason: '点击「改装」后未确认选船界面，已停止' }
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

// The open expansion is a separate gold-rimmed circle on the ship portrait.
// Require both the live roster flag and this visible control, never the unlock dialog.
const expansionPoint = { gx: 1132, gy: 480 }
function expansionVisible(frame) {
  if (!frame || frame.width !== 1200 || frame.height !== 720 || !frame.data) return false
  let hits = 0
  for (let i = 0; i < 32; i += 1) {
    const angle = i * Math.PI / 16
    const at = r => 4 * (1200 * Math.round(expansionPoint.gy + r * Math.sin(angle)) +
      Math.round(expansionPoint.gx + r * Math.cos(angle)))
    const outer = at(25)
    const pixels = frame.data
    if (pixels[outer] < 200 || pixels[outer + 1] < 180 || pixels[outer + 2] < 160) continue
    for (let r = 20; r <= 23; r += 1) {
      const k = at(r)
      if (pixels[k] > 110 && pixels[k] - pixels[k + 2] > 32 && pixels[k + 1] - pixels[k + 2] > 22) {
        hits++
        break
      }
    }
  }
  return hits >= 16
}

function readShipSlot(shipId, slotIndex) {
  const ships = poi.getShips() || {}
  const ship = ships[shipId] || ships[String(shipId)]
  if (!ship || !Array.isArray(ship.api_slot)) return null
  if (slotIndex === 6 && !equipment.expansionOpen(ship)) return null
  const instanceId = Math.max(0, Number(slotIndex === 6 ? ship.api_slot_ex : ship.api_slot[slotIndex]) || 0)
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

function normalSlotContains(shipId, instanceId) {
  const id = Number(instanceId) || 0
  if (id <= 0) return false
  const ships = poi.getShips() || {}
  const ship = ships[shipId] || ships[String(shipId)]
  if (!ship || !Array.isArray(ship.api_slot)) return false
  return ship.api_slot.some(slotId => Number(slotId) === id)
}

/**
 * Order slot operations so normal-slot removals run from highest slot downward before equips.
 *
 * Removing an earlier slot in KanColle compacts later slots upward; removing bottom-to-top
 * avoids shifting subsequent targets, and keeps slot indices aligned.
 */
function orderedStepSlots(slots, shipId) {
  const removes = []
  const equips = []
  const expansion = []
  for (const s of slots || []) {
    if (!s || s.action === 'keep' || s.action === 'missing') continue
    if (s.slot === 6) expansion.push(s)
    else if (s.action === 'remove') removes.push(s)
    else equips.push(s)
  }
  removes.sort((a, b) => b.slot - a.slot)
  equips.sort((a, b) => a.slot - b.slot)
  const ordinary = slots.filter(p => p && p.slot !== 6)
  const current = ordinary.map(p => readShipSlot(shipId, p.slot)?.instanceId || 0)
  if (!equips.some(p => current.includes(p.instanceId))) return [...removes, ...equips, ...expansion]

  // Release equipment by replacing its source first. A direct swap has no free
  // source, so remove one item and account for the game's left compaction.
  const actions = []
  const release = slot => {
    actions.push({ slot, action: 'remove', expected: current[slot] })
    current.splice(slot, 1)
    current.push(0)
  }
  for (const p of removes) if (current[p.slot]) release(p.slot)
  for (let i = 0; i < ordinary.length * 3; i++) {
    const pending = ordinary.filter(p => p.instanceId && p.instanceId !== current[p.slot])
    if (!pending.length) return [...actions, ...expansion]
    const empty = current.indexOf(0)
    const next = pending.find(p => !current.includes(p.instanceId) && (empty < 0 || p.slot <= empty))
    if (next) {
      actions.push({ ...next, action: 'equip' })
      current[next.slot] = next.instanceId
    } else {
      const source = Math.max(...pending.map(p => current.indexOf(p.instanceId)))
      if (source < 0) break
      release(source)
    }
  }
  throw new Error('无法安全安排同舰装备换位')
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
    api_slot_ex: raw.api_slot_ex,
    api_ship_id: raw.api_ship_id,
    api_ctype: master.api_ctype,
    slotCount: Number(raw.api_slotnum) || (raw.api_slot || []).length || 4,
    equipType: typeMaster.api_equip_type || null,
  }
}

/** Equip one slot of the currently selected ship on the 改装 screen. */
async function equipOneSlot(ship, slotPlan, caps, options = {}) {
  if (domain.dockedShipIds().has(ship.id)) return { ok: false, repairBlocked: true, reason: '入渠中，暂停换装' }
  const slotIndex = slotPlan.slot
  const expansion = slotIndex === 6
  const current = readShipSlot(ship.id, slotIndex)
  if (expansion && (!current || !options.useFilter || slotPlan.action !== 'equip'))
    return { ok: false, reason: '无法确认已开孔或实例筛选未就绪，不操作增设' }
  const previousInstanceId = current ? current.instanceId : 0

  if (slotPlan.action === 'remove') {
    if (slotPlan.expected && previousInstanceId !== slotPlan.expected)
      return { ok: false, reason: '同舰换位前装备已变化，停止卸下' }
    if (!previousInstanceId) return { ok: true, skipped: true }
    if (!caps.canRemove) {
      if (options.ignoreEmptyWithoutRemove) {
        log.warn(`改装：第 ${slotIndex + 1} 槽未卸下（未校准 remodel.equipRemove）`)
        return { ok: true, skipped: true }
      }
      return { ok: false, reason: `第 ${slotIndex + 1} 槽需要卸下装备，但未校准 remodel.equipRemove` }
    }
    // The × sits on the slot row, and the drawer that `remodel.slot{n}` opens covers it — so the
    // drawer stays shut here.  Measured: opening it first put the press on the equipment list and
    // opened a 変更確認 dialog offering the wrong item.
    const removePoint = slotRemovePoint(slotIndex)
    if (!removePoint) return { ok: false, reason: '未校准 remodel.equipRemove' }
    await tap(removePoint, `卸下第 ${slotIndex + 1} 槽装备`)
    await pacing.pause(1100)
    const waited = await waitForSlotChange(ship.id, slotIndex, previousInstanceId, options.slotWaitMs || 8000)
    // Removing a normal slot compacts later occupied slots upward (e.g. slot 4 moves into slot 3),
    // so `observed.instanceId` may be the shifted item rather than 0.  Verify the old item is gone.
    const removed = expansion
      ? waited.ok && waited.observed && waited.observed.instanceId === 0
      : waited.ok && !normalSlotContains(ship.id, previousInstanceId)
    if (!removed) {
      return { ok: false, reason: `第 ${slotIndex + 1} 槽卸下未生效` }
    }
    return { ok: true }
  }

  if (current && current.masterId === slotPlan.masterId &&
      (!options.useFilter || current.instanceId === slotPlan.instanceId)) {
    return { ok: true, already: true }
  }

  const inv = equipment.inventory({ forDeck: 0 })
  const selected = inv.find(item => item.instanceId === slotPlan.instanceId)
  // `forDeck: 0` counts every fleet, so a teammate's item reads as unavailable.  The planner is
  // allowed to take one when that teammate's own target loadout no longer needs it, and it names
  // the donor in `fromShip` — honour exactly that, nothing wider.
  const fromTeammate = Boolean(selected) && Number(slotPlan.fromShip) > 0 &&
    Number(selected.holder) === Number(slotPlan.fromShip) &&
    Array.isArray(options.deckMembers) && options.deckMembers.map(Number).includes(Number(selected.holder))
  if (!selected || (!selected.available && !fromTeammate) || selected.masterId !== slotPlan.masterId) {
    return { ok: false, reason: '目标装备已被舰队占用或不可用，停止换装' }
  }
  const useDeprive = selected.holder > 0
  if (useDeprive && !caps.canDeprive) {
    return {
      ok: false,
      reason: `装备「${slotPlan.name || slotPlan.masterId}」目前在${fromTeammate ? '同队舰娘' : '闲置舰娘'} #${slotPlan.fromShip} 身上，需要校准 remodel.showEquipped 和 remodel.depriveConfirm`,
    }
  }

  // One row per physical instance, matching the picker: it does not group identical
  // equipment, so a stacked model shifted every target row.
  const rows = equipPlan.pickerRowsForShip(ship, inv, { includeEquipped: useDeprive, stack: false })
  const target = expansion ? 0 : equipPlan.findPickerTarget(rows, slotPlan)
  if (target < 0) {
    return { ok: false, reason: `在可用装备列表里找不到「${slotPlan.name || `#${slotPlan.masterId}`}」` }
  }

  const attempt = async index => {
    const before = readShipSlot(ship.id, slotIndex)
    const prevId = before ? before.instanceId : 0
    let page = Math.floor(index / EQUIP_ROWS_PER_PAGE) + 1
    let rowInPage = index % EQUIP_ROWS_PER_PAGE
    if (!equipRowPoint(rowInPage)) return { ok: false, reason: '未校准 remodel.equipRow1 / remodel.equipRow2' }

    if (expansion) {
      const frame = await uiAnchors.grabFrame(bridge)
      const deck = domain.getDeck(options.deckId)
      if (!expansionVisible(frame) || Number(deck?.api_ship?.[options.shipIndex]) !== ship.id ||
          !equipment.expansionOpen((poi.getShips() || {})[ship.id])) {
        return { ok: false, reason: '未确认已开孔的补强增设槽，停止换装' }
      }
      await tap(expansionPoint, '改装：已开孔的补强增设槽')
    } else {
      await pressAnchor(`remodel.slot${slotIndex + 1}`, `改装：打开第 ${slotIndex + 1} 装备槽`)
    }
    await pacing.pause(1200)

    // A master id may match several copies, including one just mounted on a teammate.
    // Only a single verified physical instance is safe to click in the filtered picker.
    let filtered = false
    if (options.useFilter) {
      // eslint-disable-next-line global-require
      const st = await require('./game-filter')
        .status()
        .catch(() => null)
      const meta = st && st.ok ? st.equipMeta : null
      filtered = Boolean(meta && meta.memShipId === Number(ship.id) && meta.slotIndex === (expansion ? -1 : slotIndex) &&
        meta.shown === 1 && meta.instanceId === slotPlan.instanceId)
      if (!filtered) return { ok: false, reason: '筛选结果未唯一匹配装备实例 #' + slotPlan.instanceId + '，停止换装' }
      page = 1
      rowInPage = 0
    }

    if (!filtered) {
      if (useDeprive) return { ok: false, reason: '未能确认跨船装备实例，停止换装' }
      // Only warehouse equipment is safe on the unfiltered path.
      await setShowEquipped(useDeprive)

      const paged = await goToEquipPage(page)
      if (!paged.ok) return { ok: false, reason: paged.reason }
    }

    const holder = equipment.equippedMap().get(slotPlan.instanceId) || 0
    if (holder !== selected.holder || (holder && domain.dockedShipIds().has(holder))) {
      return { ok: false, reason: '装备持有者已变化或入渠，停止换装' }
    }
    if (fromTeammate) {
      // Re-allocate after opening the picker. Never take a copy now needed by its donor.
      const live = domain.getDeck(options.deckId)?.api_ship || []
      if (!filtered || holder === ship.id || options.deckMembers.some((id, i) => id !== Math.max(0, Number(live[i]) || 0))) {
        return { ok: false, reason: '无法确认同队装备来源，停止换装' }
      }
      const fresh = previewLoadout(options.deckId, options.deckMembers, options.desiredEquips, options)
      const donor = fresh.plan.steps.find(step => step.shipId === holder)
      const recipient = fresh.plan.steps.find(step => step.shipId === ship.id)
      if (!donor?.changed || !recipient?.slots.some(p => p.action === 'equip' && p.slot === slotPlan.slot &&
        p.instanceId === slotPlan.instanceId && p.fromShip === holder)) {
        return { ok: false, reason: '同队装备分配已变化，停止换装' }
      }
    } else if (holder && !equipment.available().some(e => e.instanceId === slotPlan.instanceId)) {
      return { ok: false, reason: '装备持有者已编入舰队，停止换装' }
    }
    const rowPt = equipRowPoint(rowInPage)
    await tap(rowPt, `选装备第 ${rowInPage + 1} 行（第 ${page} 页）${filtered ? '·筛选' : ''}`)
    await pacing.pause(800)
    await pressAnchor('remodel.equipConfirm', '确认装備')
    await pacing.pause(1000)

    if (useDeprive) {
      await pressAnchor('remodel.depriveConfirm', '确认跨船拆装')
      await pacing.pause(1000)
    }

    const waited = await waitForSlotChange(ship.id, slotIndex, prevId, options.slotWaitMs || 8000)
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
    if (options.useFilter && (!res.ok || !observed || observed.instanceId !== slotPlan.instanceId)) {
      return { ok: false, reason: '换装结果与指定装备实例不符，停止换装' }
    }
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
const DEFAULT_EQUIP_RETRIES = 3

// Count physical copies across the entire port, including unavailable ones.
// Only simulate release of a unique item on a docked, unassigned ship.
function uniqueDockedItems(inventory, ships) {
  const counts = new Map()
  const docked = domain.dockedShipIds()
  for (const item of inventory) counts.set(item.masterId, (counts.get(item.masterId) || 0) + 1)
  return inventory.filter(item => counts.get(item.masterId) === 1 && docked.has(item.holder) &&
    !item.onFleetShip && !ships.includes(item.holder))
}

// Read-only preflight shared by cached quest plans and the actual picker.
function previewLoadout(id, ships, desiredEquips, options = {}) {
  const equipsMap = poi.getStore('info.equips') || {}
  const inv = equipment.inventory({ forDeck: id })

  const possible = options.repairUniqueHolders && options.allowStripIdle !== false
    ? uniqueDockedItems(inv, ships) : []
  const unlock = new Set(possible.map(item => item.instanceId))
  const plan = equipPlan.planDeckLoadout({
    deckId: id,
    ships,
    desiredEquips,
    shipLookup: liveShipObject,
    inventory: unlock.size ? inv.map(item => unlock.has(item.instanceId) ? { ...item, available: true } : item) : inv,
    equipsMap,
    options: {
      byInstance: Boolean(options.byInstance),
      allowStripIdle: options.allowStripIdle !== false,
    },
  })

  const changedSteps = plan.steps.filter(s => s.changed)
  const donors = new Map()
  for (const step of changedSteps) {
    for (const slot of step.slots) {
      if (slot.action !== 'equip' || !unlock.has(slot.instanceId)) continue
      if (!donors.has(slot.fromShip)) donors.set(slot.fromShip, [])
      donors.get(slot.fromShip).push(slot)
    }
  }
  return { plan, changedSteps, donors }
}

/**
 * Single attempt of applying desired equipment to `deckId`.
 * Separated from `applyDeckEquipment` so failed passes can retry from the live post-failure
 * slot state without double-applying slots that already succeeded.
 */
async function applyDeckEquipmentOnce(deckId, desiredEquips, options = {}) {
  if (isBusy()) return { ok: false, nonRetryable: true, reason: '改装换装流程已在执行' }
  const id = Number(deckId)
  if (!id || id < 1 || id > 4) return { ok: false, nonRetryable: true, reason: `无效舰队 ${deckId}` }
  if (!equipPlan.hasManagedEquips(desiredEquips)) {
    return { ok: true, changed: 0, skipped: true, home: { ok: true, via: 'no-equips' } }
  }

  const live = require('./settings').settings.get()
  if (!live.master && !options.manual) return { ok: false, nonRetryable: true, reason: '总开关已关闭，未执行' }

  const deck = domain.getDeck(id)
  if (!deck) return { ok: false, nonRetryable: true, reason: `找不到第 ${id} 舰队` }
  const ships = (deck.api_ship || []).map(n => Math.max(0, Number(n) || 0)).slice(0, 6)
  const { plan, changedSteps, donors } = previewLoadout(id, ships, desiredEquips, options)
  for (const warn of plan.warnings) log.warn(`[自动换装] ${warn}`)
  if (plan.missingCount) {
    return { ok: false, nonRetryable: true, changed: 0, warnings: plan.warnings, reason: plan.warnings.join('；') }
  }
  if (!plan.needsChange) {
    return {
      ok: true,
      changed: 0,
      skipped: true,
      warnings: plan.warnings,
      home: { ok: true, via: 'already-matched' },
    }
  }

  const neededShips = changedSteps.map(s => s.slotIndex)
  const neededSlots = []
  for (const s of changedSteps) {
    for (const p of s.slots) {
      if (p.action === 'equip' || p.action === 'remove') neededSlots.push(p.slot)
    }
  }
  const caps = readiness({ deckId: id, shipIndices: neededShips, slotIndices: neededSlots })
  if (donors.size && (!caps.canDeprive || options.useFilter === false)) {
    return { ok: false, nonRetryable: true, reason: '跨舰换装需要实例筛选和拆装确认锚点，未使用高速修复桶' }
  }
  if (!caps.ok) {
    return {
      ok: false,
      nonRetryable: true,
      missing: caps.missing,
      warnings: plan.warnings,
      reason: `缺少改装锚点（请在「设置 → 画面校准」校准）：${caps.missing.join('、')}`,
    }
  }

  takeLock()
  manualRun = Boolean(options.manual)
  let changed = 0
  // The equipment half of the plan goes to the game page before the first slot is opened, so each
  // picker lists only the item that slot needs — one row, one page, no 他艦装備中 toggle.
  const gameFilter = require('./game-filter')
  const allocated = []
  for (const step of plan.steps) {
    const slots = []
    for (const p of step.slots) slots[p.slot] = p
    allocated[step.slotIndex] = slots
  }
  let useFilter = false
  try {
    const docked = domain.dockedShipIds()
    const repairing = changedSteps.filter(step => docked.has(step.shipId))
    for (const [shipId, slots] of donors) {
      const shipName = liveShipObject(shipId)?.name || '#' + shipId
      log.info(`[自动换装] 唯一装备 ${slots.map(s => s.name).join('、')} 在入渠中的 ${shipName}，准备高速修复`)
      repairing.push({
        shipId, shipName,
        checkDonor() {
          const cfg = require('./settings').settings.get()
          if (!cfg.master || (options.current ? !options.current() :
            !cfg.questChain.enabled || cfg.questChain.session !== live.questChain.session)) return false
          const fresh = domain.getDeck(id)?.api_ship
          if (!fresh || ships.some((n, i) => n && Number(fresh[i]) !== n)) return false
          const unique = uniqueDockedItems(equipment.inventory({ forDeck: id }), ships)
          return slots.every(s => unique.some(item => item.holder === shipId &&
            item.masterId === s.masterId && item.instanceId === s.instanceId))
        },
      })
    }
    if (repairing.length) {
      const repair = await require('./dock-flow').finishForEquipment(id, repairing, { manual: manualRun })
      if (!repair.ok) return { ...repair, changed, repairBlocked: true }
      const freshDeck = domain.getDeck(id)
      const remaining = domain.dockedShipIds()
      if (!poi.getDockStatus().length || [...donors.keys()].some(shipId => remaining.has(shipId)) || changedSteps.some(step =>
        remaining.has(step.shipId) || Number(freshDeck?.api_ship?.[step.slotIndex]) !== step.shipId)) {
        return { ok: false, changed, repairBlocked: true, reason: '修复后舰队位置或出渠状态未确认，暂停换装' }
      }
      // Never send a speculative allocation to the picker. Rebuild it after
      // returning to port, without allowing a second donor repair pass.
      if (donors.size) return { replanAfterRepair: true }
    }
    if (options.useFilter !== false) useFilter = await gameFilter.beginForApply(id, ships, allocated)
    if (!useFilter && changedSteps.some(step => step.slots.some(p => p.action === 'equip' && (p.slot === 6 || p.fromShip)))) {
      return { ok: false, changed, reason: '实例筛选未就绪，不能安全换装增设或跨舰装备' }
    }
    const entered = await goToRemodel()
    if (!entered.ok) return { ok: false, changed, reason: entered.reason, warnings: plan.warnings }

    await pressAnchor(`remodel.deck${id}`, `改装：切到第 ${id} 舰队`)
    await pacing.pause(1100)

    for (const step of changedSteps) {
      if (domain.dockedShipIds().has(step.shipId) ||
          Number(domain.getDeck(id)?.api_ship?.[step.slotIndex]) !== step.shipId) {
        return { ok: false, changed, repairBlocked: true, reason: step.shipName + ' 已入渠或位置变化，暂停换装' }
      }
      await pressAnchor(`remodel.ship${step.slotIndex + 1}`, `改装：选择第 ${step.slotIndex + 1} 号位 ${step.shipName}`)
      await pacing.pause(1200)

      const ship = liveShipObject(step.shipId)
      if (!ship) return { ok: false, changed, reason: `找不到舰娘 #${step.shipId}`, warnings: plan.warnings }

      if (domain.dockedShipIds().has(step.shipId)) {
        return { ok: false, changed, repairBlocked: true, reason: step.shipName + ' 入渠中，无法换装' }
      }
      if (step.useUnsetAll && caps.canUnsetAll) {
        const hasAny = Array.from({ length: step.slotCount }, (_, idx) => readShipSlot(ship.id, idx))
          .some(slot => slot && slot.instanceId > 0)
        if (hasAny) {
          // Clear first, then mount: an empty slot list is the one state the picker cannot get
          // wrong, and it is what the player does by hand.  The × only exists while something is
          // equipped, which is what `hasAny` above is for.
          const clearedBy = await clearAllEquipment(`改装：清空 ${step.shipName} 的装备`)
          await pacing.pause(1100)
          if (!clearedBy.ok) {
            log.warn(`改装：${step.shipName} 清空装备失败（${clearedBy.reason}），继续逐槽覆盖`)
          } else {
            const cleared = await waitForAllCleared(ship.id, step.slotCount, 6000)
            if (!cleared.ok) {
              log.warn(`改装：${step.shipName} 全解除未立即生效，继续逐槽覆盖`)
            }
          }
        }
      }

      for (const slotPlan of orderedStepSlots(step.slots, ship.id)) {
        if (slotPlan.action === 'keep' || slotPlan.action === 'missing') continue
        // eslint-disable-next-line no-await-in-loop
        // `useFilter` is decided here, not by the caller: the plan was pushed above and the slot
        // picker's answer is what decides the row.  Forgetting to pass it made every slot fall
        // through to the paging path with the filter plainly on — measured, 40 presses of the
        // pager looking for page 39 of a list that had one item on page 1.
        const res = await equipOneSlot(ship, slotPlan, caps, { ...options, desiredEquips, useFilter, deckMembers: ships, deckId: id, shipIndex: step.slotIndex })
        if (!res.ok) {
          return { ok: false, changed, repairBlocked: res.repairBlocked, reason: `${step.shipName} ${res.reason}`, warnings: plan.warnings }
        }
        if (!res.already && !res.skipped) changed += 1
      }
      log.info(`改装完成：${step.shipName}`)
    }

    const home = await require('./expedition-flow')
      .returnToPort(3, { manual: manualRun })
      .catch(err => ({ ok: false, reason: err && err.message }))
    if (!home.ok) {
      log.warn(`换装完成，但没能回到母港：${home.reason || home.via || '未知原因'}`)
    }
    // Removing a teammate's item can shift later slots that were originally marked keep.
    if (changedSteps.some(step => step.slots.some(p => p.fromShip && ships.includes(p.fromShip))) &&
        previewLoadout(id, ships, desiredEquips, options).plan.needsChange) {
      return { ok: false, changed, reason: '同队调拨后装备格有变化，重新规划换装' }
    }
    return { ok: true, changed, warnings: plan.warnings, home }
  } finally {
    if (useFilter) await gameFilter.endApply().catch(() => {})
    releaseLock()
    manualRun = false
  }
}

/**
 * Apply a desired equipment loadout to the ships currently in `deckId`.
 * Retries up to `options.retries` (default 3) times on transient failures before failing.
 *
 * @param {number} deckId 1..4
 * @param {Array<Array<number|object>|null>} desiredEquips per-slot desired equipment
 * @param {object} [options] `{ manual?: boolean, byInstance?: boolean, allowStripIdle?: boolean, retries?: number }`
 * @returns {Promise<{ok: boolean, changed: number, skipped?: boolean, warnings?: string[], reason?: string, home?: object}>}
 */
async function applyDeckEquipment(deckId, desiredEquips, options = {}) {
  const maxRetries = options.retries === undefined ? DEFAULT_EQUIP_RETRIES : Math.max(0, Number(options.retries) || 0)
  let totalChanged = 0
  let last = { ok: false, reason: '换装失败' }

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    let res
    try {
      // eslint-disable-next-line no-await-in-loop
      res = await applyDeckEquipmentOnce(deckId, desiredEquips, options)
      if (res.replanAfterRepair) {
        options = { ...options, repairUniqueHolders: false }
        res = await applyDeckEquipmentOnce(deckId, desiredEquips, options)
      }
    } catch (err) {
      const message = err && err.message ? err.message : String(err)
      if (/紧急停止|总开关/.test(message)) throw err
      res = { ok: false, changed: 0, reason: message }
    }
    totalChanged += Number(res && res.changed) || 0
    if (res && res.ok) {
      return { ...res, changed: totalChanged, attempts: attempt + 1 }
    }
    last = res || last
    if (last.nonRetryable || last.repairBlocked) {
      return { ...last, changed: totalChanged, attempts: attempt + 1 }
    }
    if (attempt < maxRetries) {
      log.warn(`[自动换装] 第 ${deckId} 舰队换装失败（${last.reason || '未知原因'}），进行第 ${attempt + 1}/${maxRetries} 次重试`)
      // eslint-disable-next-line no-await-in-loop
      await pacing.pause(1200)
    }
  }

  log.error(`[自动换装] 第 ${deckId} 舰队连续重试 ${maxRetries} 次仍失败：${last.reason || '未知原因'}`)
  return { ...last, changed: totalChanged, attempts: maxRetries + 1 }
}

module.exports = {
  expansionVisible,
  EQUIP_ROWS_PER_PAGE,
  REQUIRED_BASE,
  isBusy,
  readiness,
  equipRowPoint,
  pagerLayout,
  detectRemodelScreen,
  goToRemodel,
  previewLoadout,
  applyDeckEquipment,
}

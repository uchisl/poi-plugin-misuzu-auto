'use strict'

/**
 * The in-game page filter, injected into the client's `/kcs2` frame.
 *
 * 編成's ship picker and 改装's equipment list are both built from a filter the game applies
 * itself — `TaskChoiceShip._filter` for the ships, `RemodelSlotTask._genFilterAndSortSlotItems`
 * for the equipment.  Wrapping those two methods is all it takes to have the client lay the list
 * out with only what a plan needs: no game request, no API call, nothing for the server to see.
 *
 * The function below is serialised with `Function.prototype.toString()` and evaluated inside the
 * game page, so it must not reference anything from this module's scope.  Everything it needs
 * arrives in `payload`; everything it exposes hangs off `window.__kanauto_filter`.
 *
 * Payload:
 *   {
 *     version: 'kanauto-1',            // bump to force a re-install after a code change
 *     enabled: boolean,
 *     ships: [{ rosterId, masterId, name, slot, equips: [mstId, ...] }],
 *   }
 *
 * `equips` is indexed by slot: 0..5 are the four… six visible slots, 6 is 補強増設.
 */

/* eslint-disable no-var, vars-on-top, prefer-arrow-callback, object-shorthand */
function gameFilterRuntime(payload) {
  var W = window
  var D = document
  if (!W || !D) return { ok: false, reason: 'no-window' }

  var VER = (payload && payload.version) || 'kanauto-1'

  /**
   * The canvas the game renders into.  poi's shell page has none, and neither does the DMM wrapper
   * frame, so this doubles as "am I in the right frame?".
   */
  function findCanvas() {
    try {
      var list = D.querySelectorAll('canvas')
      var best = null
      var bestArea = 0
      for (var i = 0; i < list.length; i += 1) {
        var c = list[i]
        if (!c || typeof c.getBoundingClientRect !== 'function') continue
        var r = c.getBoundingClientRect()
        var area = (r.width || 0) * (r.height || 0)
        if (area > bestArea && r.width > 120 && r.height > 80) {
          bestArea = area
          best = c
        }
      }
      return best
    } catch (_e) {
      return null
    }
  }

  if (!W.PIXI || !findCanvas()) return { ok: false, reason: 'not-game-frame' }

  // Same runtime already installed: hand it the new plan instead of stacking a second copy.
  var existing = W.__kanauto_filter
  if (existing && existing.version === VER && typeof existing.setPlan === 'function') {
    return existing.setPlan(payload)
  }
  if (existing && typeof existing.dispose === 'function') {
    try {
      existing.dispose()
    } catch (_eDispose) {}
  }

  var state = {
    enabled: Boolean(payload && payload.enabled),
    ships: [],
    fodderIds: [],
    label: '',
    // Roster ids the client will refuse if pressed: the ships already in the deck being edited.
    // The picker's own list leaves them out, but this filter rebuilds the list from the raw roster,
    // so they have to be dropped here — otherwise row 1 of a filtered list is the ship that was
    // just placed in slot 1, and pressing it composes the same ship twice.
    exclude: {},
    stage: null,
    ctx: { TaskChoiceShip: null, ShipChoiceView: null, RemodelSlotTasks: [], SlotItemLists: [] },
    shipTask: null,
    shipView: null,
    equipTask: null,
    equipList: null,
    shipMeta: null,
    equipMeta: null,
    badge: null,
    timer: 0,
    disposed: false,
    foreign: { state: null, wasEnabled: null },
  }

  // ------------------------------------------------ coexistence with another filter
  //
  // 「关闭大脑」 (poi-plugin-brainoff) wraps the very same two methods, and it re-wraps them from a
  // 2 s poll whenever its marker is missing — so if both filters were left on they would each undo
  // the other every couple of seconds and the list would flicker between two plans.
  //
  // Two filters cannot coexist, and the player just switched *this* one on, so this one wins: the
  // other plugin's switch is held off while ours is filtering, and handed back the moment ours is
  // turned off.  Its wrapper stays installed and, switched off, is a pass-through to ours.
  var FOREIGN_STATE = '__cb_plan_filter_state'

  function foreignState() {
    var st = W[FOREIGN_STATE]
    if (!st || typeof st !== 'object' || typeof st.enabled !== 'boolean') return null
    return st
  }

  function suspendForeign() {
    var st = foreignState()
    if (!st) return
    if (state.foreign.state === st && state.foreign.wasEnabled !== null) return
    state.foreign.state = st
    state.foreign.wasEnabled = st.enabled
    if (st.enabled) {
      st.enabled = false
      logOnce('检测到「关闭大脑」也在筛选列表，已暂时关闭它的筛选（关闭本功能时自动恢复）')
    }
  }

  function restoreForeign() {
    var held = state.foreign
    if (!held.state || held.wasEnabled === null) return
    try {
      held.state.enabled = held.wasEnabled
    } catch (_e) {}
    held.state = null
    held.wasEnabled = null
  }

  var logged = {}
  function logOnce(message) {
    if (logged[message]) return
    logged[message] = 1
    try {
      console.info('[misuzu-auto] ' + message)
    } catch (_e) {}
  }

  // ------------------------------------------------------------------ plan

  function normalizeShips(raw) {
    var out = []
    if (!Array.isArray(raw)) return out
    for (var i = 0; i < raw.length; i += 1) {
      var s = raw[i] || {}
      var rosterId = Number(s.rosterId) || 0
      if (!rosterId) continue
      var equips = []
      if (Array.isArray(s.equips)) {
        for (var j = 0; j < s.equips.length; j += 1) equips.push(Number(s.equips[j]) || 0)
      }
      out.push({
        rosterId: rosterId,
        masterId: Number(s.masterId) || 0,
        name: String(s.name || ''),
        slot: Number(s.slot) || out.length + 1,
        equips: equips,
        equipInstances: Array.isArray(s.equipInstances) ? s.equipInstances.slice(0, 7) : [],
      })
    }
    return out
  }

  function normalizeIds(raw) {
    var out = []
    if (!Array.isArray(raw)) return out
    for (var i = 0; i < raw.length; i += 1) {
      var id = Number(raw[i]) || 0
      if (id > 0 && out.indexOf(id) < 0) out.push(id)
    }
    return out
  }

  function hasPlan() {
    return state.ships.length > 0 || state.fodderIds.length > 0
  }

  /** Roster ids the plan may not offer, as a lookup the filter can test cheaply. */
  function excludeSet(raw) {
    var out = {}
    if (!Array.isArray(raw)) return out
    for (var i = 0; i < raw.length; i += 1) {
      var id = Number(raw[i]) || 0
      if (id > 0) out[id] = 1
    }
    return out
  }

  function countKeys(map) {
    var n = 0
    for (var key in map) {
      if (Object.prototype.hasOwnProperty.call(map, key)) n += 1
    }
    return n
  }

  /**
   * Index in the plan of the ship a picker row stands for, or -1.
   *
   * Roster id first (it is exact), master id only for a plan entry that has no roster id — matching
   * on master id alone would treat every 吹雪 as the planned one.
   */
  function findPlanIndex(rosterId, masterId) {
    var mem = Number(rosterId) || 0
    var mst = Number(masterId) || 0
    var i
    if (mem > 0) {
      for (i = 0; i < state.ships.length; i += 1) {
        if (state.ships[i].rosterId === mem) return i
      }
    }
    if (mst > 0) {
      for (i = 0; i < state.ships.length; i += 1) {
        if (!state.ships[i].rosterId && state.ships[i].masterId === mst) return i
      }
    }
    return -1
  }

  // ------------------------------------------------------- record accessors
  // The client's records are not one stable shape: the raw API object, a model wrapper, or a
  // projection.  Every one of them carries the ids under at least one of these names.

  function shipMemId(ship) {
    if (!ship) return 0
    return Number(ship.memID || ship.memId || (ship._o && ship._o.api_id) || 0)
  }

  function shipMstId(ship) {
    if (!ship) return 0
    return Number(ship.mstID || ship.mstId || (ship._o && ship._o.api_ship_id) || 0)
  }

  function slotMemId(slot) {
    if (!slot) return 0
    return Number(slot.memID || slot.memId || slot.api_id || (slot._o && slot._o.api_id) || 0)
  }

  function slotMstId(slot) {
    if (!slot) return 0
    return Number(slot.mstID || slot.mstId || slot.api_slotitem_id || (slot._o && slot._o.api_slotitem_id) || 0)
  }

  // ------------------------------------------------------------- structure

  function isShipTaskClass(cls) {
    return Boolean(
      cls &&
        typeof cls === 'function' &&
        cls.prototype &&
        typeof cls.prototype._filter === 'function' &&
        typeof cls.prototype.start === 'function',
    )
  }

  function isShipViewNode(node) {
    return Boolean(
      node &&
        typeof node === 'object' &&
        !node._destroyed &&
        typeof node.getFilterStatus === 'function' &&
        typeof node.onClickSelectAll === 'function',
    )
  }

  function isRemodelTaskClass(cls) {
    return Boolean(
      cls &&
        typeof cls === 'function' &&
        cls.prototype &&
        typeof cls.prototype._genFilterAndSortSlotItems === 'function' &&
        typeof cls.prototype._getSource === 'function',
    )
  }

  function isSlotItemListNode(node) {
    return Boolean(
      node &&
        typeof node === 'object' &&
        !node._destroyed &&
        node._slotItemFilterView &&
        node._changeListSwitch &&
        typeof node._updateLayout === 'function',
    )
  }

  /**
   * The function underneath every wrapper, ours and other plugins'.
   *
   * Another plugin may already have wrapped the same method (「关闭大脑」 does exactly that).  Its
   * wrapper filters to *its* plan, so calling through it would intersect two unrelated plans and
   * usually leave an empty list.  Unwrapping to the original and filtering that keeps this filter
   * authoritative while the other plugin stays installed.
   */
  function baseOf(fn) {
    var cur = fn
    var guard = 0
    while (cur && (cur.__kanauto_orig || cur.__cb_orig) && guard < 8) {
      cur = cur.__kanauto_orig || cur.__cb_orig
      guard += 1
    }
    return cur || fn
  }

  function findShipTaskOn(obj) {
    if (!obj || typeof obj !== 'object') return null
    if (obj.taskChangeShip && obj.taskChangeShip.taskChoiceShip) return obj.taskChangeShip.taskChoiceShip
    if (obj._taskChoiceShip && isShipTaskClass(obj._taskChoiceShip.constructor)) return obj._taskChoiceShip
    if (obj.taskChoiceShip && isShipTaskClass(obj.taskChoiceShip.constructor)) return obj.taskChoiceShip
    return null
  }

  function findAncestorShipTask(node) {
    var p = node
    for (var d = 0; p && d < 6; d += 1, p = p.parent) {
      var direct = findShipTaskOn(p)
      if (direct) return direct
      try {
        var keys = Object.keys(p)
        for (var k = 0; k < keys.length; k += 1) {
          var v = p[keys[k]]
          if (v && typeof v === 'object' && v.shipChoiceView && v.constructor && isShipTaskClass(v.constructor)) {
            return v
          }
        }
      } catch (_e) {}
    }
    return null
  }

  function findAncestorEquipTask(node) {
    var p = node
    for (var d = 0; p && d < 6; d += 1, p = p.parent) {
      if (p._taskChoiceSlotItem) return p._taskChoiceSlotItem
    }
    return null
  }

  // ----------------------------------------------------------- ship filter

  function installShipHooks() {
    var cls = state.ctx.TaskChoiceShip
    if (!isShipTaskClass(cls)) return false
    var proto = cls.prototype

    if (typeof proto._filter === 'function' && proto._filter.__kanauto_ver !== VER) {
      var origFilter = baseOf(proto._filter)
      var wrappedFilter = function () {
        var base = origFilter.apply(this, arguments)
        if (state.disposed || !state.enabled || !hasPlan()) return base
        // `_filter(allShips, …)` — the first argument is the untouched roster, which is what a
        // plan should be matched against.  Without it fall back to whatever came back.
        var source = null
        if (arguments.length > 0 && Array.isArray(arguments[0]) && arguments[0].length > 0) source = arguments[0]
        else if (Array.isArray(base)) source = base
        if (!source || !source.length) return base

        var useFodder = state.fodderIds.length > 0 && (!state.ships.length || screen().remodel)
        var hits = []
        var ids = []
        for (var i = 0; i < source.length; i += 1) {
          var mem = shipMemId(source[i])
          // Already in this deck: the client will not accept it a second time, so it must not
          // take a row.  Row 1 of the filtered list has to be the first ship that can actually
          // be placed, or the caller presses a ship it already has.
          if (mem && state.exclude[mem]) continue
          var at = useFodder ? state.fodderIds.indexOf(mem) : findPlanIndex(mem, shipMstId(source[i]))
          if (at >= 0) hits.push({ ship: source[i], at: at, seq: i })
        }
        // Plan order, so row 1 is slot 1 — that is the whole point: the caller can address a
        // ship by its position in the plan instead of hunting for its row.
        hits.sort(function (a, b) {
          return a.at - b.at || a.seq - b.seq
        })
        var out = []
        for (var k = 0; k < hits.length; k += 1) {
          out.push(hits[k].ship)
          ids.push(shipMemId(hits[k].ship))
        }
        var meta = { total: source.length, shown: out.length, excluded: countKeys(state.exclude) }
        if (useFodder) {
          meta.mode = 'fodder'
          meta.ids = ids
        }
        state.shipMeta = meta
        return out
      }
      wrappedFilter.__kanauto_ver = VER
      wrappedFilter.__kanauto_orig = origFilter
      proto._filter = wrappedFilter
    }

    if (typeof proto.start === 'function' && proto.start.__kanauto_ver !== VER) {
      var origStart = baseOf(proto.start)
      var wrappedStart = function () {
        var wasHooked = Boolean(state.ctx.TaskChoiceShip)
        var res = origStart.apply(this, arguments)
        if (!state.disposed && this && this.shipChoiceView && !this.shipChoiceView._destroyed) {
          state.shipTask = this
          state.shipView = this.shipChoiceView
          onScreenChange(wasHooked)
        }
        return res
      }
      wrappedStart.__kanauto_ver = VER
      wrappedStart.__kanauto_orig = origStart
      proto.start = wrappedStart
    }

    if (typeof proto.hide === 'function' && proto.hide.__kanauto_ver !== VER) {
      var origHide = baseOf(proto.hide)
      var wrappedHide = function () {
        if (state.shipTask === this || (state.shipView && state.shipView === this.shipChoiceView)) {
          state.shipTask = null
          state.shipView = null
          state.shipMeta = null
          syncBadge()
        }
        return origHide.apply(this, arguments)
      }
      wrappedHide.__kanauto_ver = VER
      wrappedHide.__kanauto_orig = origHide
      proto.hide = wrappedHide
    }
    return true
  }

  /** Re-run the picker's own filter so a change of plan or of switch takes effect at once. */
  function refilterShips() {
    var view = state.shipView
    if (!view || view._destroyed) return
    var task = state.shipTask || view.__kanauto_task || null
    try {
      if (typeof view.onClickFilter === 'function') {
        view.onClickFilter()
      } else if (task && typeof task._onFilter === 'function' && typeof view.getOnFilter === 'function') {
        var status = typeof view.getEventFilterStatus === 'function' ? view.getEventFilterStatus() : 0
        task._onFilter(view.getOnFilter(), status)
      }
      // A shorter list means fewer pages; without this the picker stays on a page that no longer
      // exists and renders an empty grid.
      if (task && Array.isArray(task.ships) && typeof task._calcPageCount === 'function') {
        var pages = Math.max(1, task._calcPageCount(task.ships.length))
        if (typeof task._pageIndex === 'number' && task._pageIndex >= pages) {
          if (typeof task._onChangePage === 'function') task._onChangePage(0)
          else task._pageIndex = 0
        }
      }
    } catch (_e) {}
  }

  // --------------------------------------------------------- equip filter

  /**
   * Which ship and slot the 改装 picker is currently open for, plus that slot's plan targets.
   *
   * `slotIndex === -1` is 補強増設, which lives at index 6 of the plan's `equips`.
   */
  function equipContext(task) {
    if (!task) return null
    var memShipId = 0
    var slotIndex = null
    if (task.__kanauto_ctx && Number(task.__kanauto_ctx.memShipId) > 0) {
      memShipId = Number(task.__kanauto_ctx.memShipId)
      slotIndex = Number(task.__kanauto_ctx.slotIndex)
    } else if (Number(task._mem_ship_id) > 0) {
      memShipId = Number(task._mem_ship_id)
      slotIndex = Number(task._slot_index)
    }
    if (!memShipId) return null
    var at = findPlanIndex(memShipId, 0)
    if (at < 0) return null
    var plan = state.ships[at]
    var idx = slotIndex === null || isNaN(slotIndex) ? 0 : slotIndex
    var targets = []
    if (Array.isArray(plan.equips)) {
      if (idx < 0) {
        targets = plan.equips.slice(6)
      } else if (Array.isArray(plan.equips)) {
        var one = plan.equips[idx]
        if (one) targets = [one]
      }
    }
    targets = targets.filter(function (n) {
      return Number(n) > 0
    })
    return { memShipId: memShipId, slotIndex: idx, plan: plan, targets: targets }
  }

  function installEquipHooks() {
    var list = state.ctx.RemodelSlotTasks
    for (var i = 0; i < list.length; i += 1) {
      var cls = list[i]
      if (!cls || !cls.prototype) continue
      var proto = cls.prototype

      if (typeof proto.initialize === 'function' && proto.initialize.__kanauto_ver !== VER) {
        var origInit = baseOf(proto.initialize)
        var wrappedInit = function (memShipId, slotIndex) {
          // Recorded before the original runs: it builds the list, and the list is what we filter.
          this.__kanauto_ctx = { memShipId: Number(memShipId || 0), slotIndex: Number(slotIndex) }
          var res = origInit.apply(this, arguments)
          if (!state.disposed && this._slotitemlist && !this._slotitemlist._destroyed) {
            state.equipTask = this
            state.equipList = this._slotitemlist
            onScreenChange(true)
          }
          return res
        }
        wrappedInit.__kanauto_ver = VER
        wrappedInit.__kanauto_orig = origInit
        proto.initialize = wrappedInit
      }

      if (typeof proto._start === 'function' && proto._start.__kanauto_ver !== VER) {
        var origStart = baseOf(proto._start)
        var wrappedStart = function () {
          var res = origStart.apply(this, arguments)
          if (!state.disposed && this._slotitemlist && !this._slotitemlist._destroyed) {
            state.equipTask = this
            state.equipList = this._slotitemlist
            onScreenChange(true)
          }
          return res
        }
        wrappedStart.__kanauto_ver = VER
        wrappedStart.__kanauto_orig = origStart
        proto._start = wrappedStart
      }

      if (typeof proto._endTask === 'function' && proto._endTask.__kanauto_ver !== VER) {
        var origEnd = baseOf(proto._endTask)
        var wrappedEnd = function () {
          if (state.equipTask === this) {
            state.equipTask = null
            state.equipList = null
            state.equipMeta = null
            syncBadge()
          }
          return origEnd.apply(this, arguments)
        }
        wrappedEnd.__kanauto_ver = VER
        wrappedEnd.__kanauto_orig = origEnd
        proto._endTask = wrappedEnd
      }

      if (typeof proto._genFilterAndSortSlotItems === 'function' && proto._genFilterAndSortSlotItems.__kanauto_ver !== VER) {
        var origGen = baseOf(proto._genFilterAndSortSlotItems)
        var wrappedGen = function () {
          var base = origGen.apply(this, arguments)
          if (state.disposed || !state.enabled || !hasPlan()) return base
          state.equipMeta = null
          var ctx = equipContext(this)
          if (!ctx || !ctx.targets.length) return base

          // Mode 0 is 倉庫 (unissued), mode 1 is other ships.  Both are asked for so an item that
          // is only mounted elsewhere can still be found, and 倉庫 comes first because taking a
          // free item never costs another ship its equipment.
          var free = []
          var other = []
          try {
            var r0 = origGen.call(this, 0, 0, 0)
            if (Array.isArray(r0)) free = r0
          } catch (_e0) {}
          try {
            var r1 = origGen.call(this, 1, 0, 0)
            if (Array.isArray(r1)) other = r1
          } catch (_e1) {}
          var pool = free.concat(other)
          if (!pool.length) pool = Array.isArray(base) ? base : []
          var wantedInstance = Number(ctx.plan.equipInstances[ctx.slotIndex < 0 ? 6 : ctx.slotIndex]) || 0

          var out = []
          var seen = {}
          for (var i = 0; i < pool.length; i += 1) {
            var entry = pool[i]
            var item = entry && entry.item ? entry.item : entry
            var mst = slotMstId(item)
            if (!mst || ctx.targets.indexOf(mst) < 0) continue
            var mem = slotMemId(item)
            if (wantedInstance && mem !== wantedInstance) continue
            if (mem > 0) {
              if (seen[mem]) continue
              seen[mem] = 1
            }
            out.push(entry)
          }
          state.equipMeta = {
            memShipId: ctx.memShipId,
            slotIndex: ctx.slotIndex,
            targets: ctx.targets.length,
            shown: out.length,
          }
          if (wantedInstance && out.length === 1) state.equipMeta.instanceId = wantedInstance
          // An empty list is the honest answer when nothing matches: showing the whole inventory
          // instead would invite exactly the wrong pick.
          return out
        }
        wrappedGen.__kanauto_ver = VER
        wrappedGen.__kanauto_orig = origGen
        proto._genFilterAndSortSlotItems = wrappedGen
      }
    }
    return list.length > 0
  }

  function refilterEquips() {
    var task = state.equipTask
    if (!task || !task._slotitemlist || task._slotitemlist._destroyed) return
    if (typeof task._genFilterAndSortSlotItems !== 'function') return
    try {
      var mem = task._memory && typeof task._memory === 'object' ? task._memory : null
      var items = mem
        ? task._genFilterAndSortSlotItems(mem.mode, mem.filter, mem.filter_detail)
        : task._genFilterAndSortSlotItems()
      task._sourceSlotItems = items
      if (typeof task._slotitemlist.update === 'function') task._slotitemlist.update(items, mem)
    } catch (_e) {}
  }

  // -------------------------------------------------------------- discovery

  // Read the actual 改装 selector, including the rows currently drawn on 他.
  // The first row is selected automatically on each page change.
  function remodelId(ship) {
    var id = typeof ship === 'object' && ship
      ? shipMemId(ship) || ship.memShipId || ship.mem_ship_id || ship.api_id
      : ship
    return Number.isSafeInteger(Number(id)) && Number(id) > 0 ? Number(id) : 0
  }

  // The confirmation overlay can detach the selector from the visible stage.
  // Hold the live task only for this transition, never a copy of the selected ids.
  var pendingPowerup = null
  function powerupSelection(task, view) {
    return {
      ok: true,
      selected: Number(view.mem_ship_id) || 0,
      target: task ? Number(task.memShipId) || 0 : 0,
      fodder: task && Array.isArray(task.targetShips) ? task.targetShips
        .filter(function (ship) { return ship != null && ship !== 0 && ship !== -1 })
        .map(remodelId) : null,
    }
  }

  function remodelSelection(phase) {
    var confirming = phase === 'confirm'
    if (!confirming) pendingPowerup = null
    if (confirming && (!pendingPowerup || pendingPowerup.until < Date.now())) {
      pendingPowerup = null
      return { ok: false, reason: 'expired-powerup' }
    }
    var stack = [state.stage]
    for (var i = 0; stack.length && i < 4000; i += 1) {
      var node = stack.pop()
      if (!node || node._destroyed || node.worldVisible === false) continue
      var view = node._selectShipView
      if (view && !view._destroyed && typeof node._onClickKindaika === 'function') {
        var list = view._otherShipList
        var pager = view._miniPager
        var task = node._taskKindaika
        if (task && task._destroyed) task = null
        var other = view._deck_id == null && list && list.parent === view
        if (confirming && (pendingPowerup.node !== node || pendingPowerup.task !== task || pendingPowerup.view !== view)) {
          pendingPowerup = null
          return { ok: false, reason: 'different-powerup' }
        }
        // Capture/IPC stalls can exceed 30s. Only retain the same live objects,
        // never extend the deadline on a confirmation read or reuse old IDs.
        if (phase === 'prepare' && task) pendingPowerup = { node: node, task: task, view: view, until: Date.now() + 90000 }
        var snapshot = powerupSelection(task, view)
        if (phase) return snapshot
        snapshot.other = Boolean(other)
        if (other && pager && Array.isArray(view._otherShips) && Array.isArray(list.otherShipListItems)) {
          snapshot.ids = view._otherShips.map(remodelId)
          snapshot.page = view._pageIndex
          snapshot.size = list.ITEM_COUNT
          snapshot.rows = list.otherShipListItems.map(function (item) {
            return item && item.visible !== false ? remodelId(item) : 0
          })
          snapshot.pages = [0, 1, 2].map(function (n) {
            var text = pager['textChange_' + n]
            return text && text.visible !== false ? Number(text.text) : 0
          })
        }
        return snapshot
      }
      if (Array.isArray(node.children)) {
        for (var j = 0; j < node.children.length; j += 1) stack.push(node.children[j])
      }
    }
    if (confirming) {
      var ref = pendingPowerup
      if (!ref.node._destroyed && !ref.task._destroyed && !ref.view._destroyed &&
          ref.node._taskKindaika === ref.task && ref.node._selectShipView === ref.view) {
        return powerupSelection(ref.task, ref.view)
      }
    }
    return { ok: false, reason: 'no-remodel-selector' }
  }

  // Keep the client's row indices and click handlers intact. Hide only
  // identified rows in the active drawer, never the underlying roster.
  var hiddenFodder = []
  function restoreFodder() {
    hiddenFodder.forEach(function (row) {
      if (!row._destroyed) row.visible = true
    })
    hiddenFodder = []
  }

  function filterFodderRows(layout, ids) {
    if (!layout || !(layout.pitch > 0)) return null
    var rows = new Array(10).fill(0)
    var stack = [state.stage]
    var found = []
    for (var count = 0; stack.length && count < 4000; count++) {
      var node = stack.pop()
      if (!node || node._destroyed || node.worldVisible === false || node.visible === false) continue
      if (Array.isArray(node.children)) {
        for (var j = 0; j < node.children.length; j++) stack.push(node.children[j])
      }
      if (typeof node.getBounds !== 'function') continue
      var id = remodelId(node) || remodelId(node.ship) || remodelId(node._ship) ||
        remodelId(node.shipModel) || remodelId(node._shipModel) || remodelId(node._memShipId)
      if (!id || ids.indexOf(id) < 0) continue
      // A name or portrait may carry the id while its parent owns the row's hit area.
      var b = node.getBounds()
      for (var level = 0; level < 3 && b && (b.x > layout.x || b.x + b.width < layout.x); level++) {
        if (!node.parent || typeof node.parent.getBounds !== 'function') break
        node = node.parent
        b = node.getBounds()
      }
      if (!b || b.x > layout.x || b.x + b.width < layout.x || b.height > layout.pitch * 1.5) continue
      var i = Math.round((b.y + b.height / 2 - layout.y) / layout.pitch)
      var y = layout.y + i * layout.pitch
      if (i < 0 || i >= 10 || b.y > y || b.y + b.height < y) continue
      rows[i] = rows[i] && rows[i] !== id ? -1 : id
      found.push({ node: node, id: id })
    }
    if (!found.length) return null
    if (state.enabled && state.fodderIds.length && rows.indexOf(-1) < 0) {
      found.forEach(function (entry) {
        if (entry.node.visible === false || (state.fodderIds.indexOf(entry.id) >= 0 && !state.exclude[entry.id])) return
        hiddenFodder.push(entry.node)
        entry.node.visible = false
      })
    }
    return rows
  }

  /**
   * The 近代化改修 fodder list, in the order the picker is drawing it.
   *
   * The 改装 screen's powerup tab has a ship-choice task of its own — `taskKindaika.taskShipChoice`,
   * a different class from the 編成 picker's `TaskChoiceShip`: it has no `_filter`, it builds
   * `targets` and hands them to the list view, which draws them ten to a page.  Reading that array
   * is enough to address a row exactly, and it changes nothing on screen.
   *
   * This matters because the order is not reproducible from the roster.  Sorting by level leaves
   * ties, and the client breaks them by rules of its own: a five-fodder run that guessed consumed
   * 満潮/曙/敷波/多摩/千歳 while the plan named 長良/多摩/満潮/黒潮/如月.
   */
  function fodderOrder(layout) {
    restoreFodder()
    // Closing 改装 may detach the task without destroying it. Only trust the current stage.
    var task = findKindaikaTask()
    var choice = task && task.taskShipChoice
    if (!choice || choice._destroyed || !Array.isArray(choice.targets)) return { ok: false, reason: 'no-fodder-list' }
    var ids = []
    var names = []
    for (var i = 0; i < choice.targets.length; i += 1) {
      ids.push(remodelId(choice.targets[i]))
      names.push(shipMstId(choice.targets[i]))
    }
    return { ok: true, count: ids.length, ids: ids, mstIds: names, rows: filterFodderRows(layout, ids) }
  }

  function findKindaikaTask() {
    var stack = [state.stage]
    var visited = 0
    while (stack.length > 0 && visited < 4000) {
      var node = stack.pop()
      if (!node || typeof node !== 'object' || node._destroyed || node.worldVisible === false) continue
      visited += 1
      if (node._taskKindaika && !node._taskKindaika._destroyed && node._taskKindaika.taskShipChoice) return node._taskKindaika
      if (Array.isArray(node.children)) {
        for (var i = 0; i < node.children.length; i += 1) stack.push(node.children[i])
      }
    }
    return null
  }

  function onShipView(task, view) {
    if (!view || view._destroyed) return
    if (view.constructor && !state.ctx.ShipChoiceView) state.ctx.ShipChoiceView = view.constructor
    var hooked = false
    if (task && task.constructor && isShipTaskClass(task.constructor)) {
      if (!state.ctx.TaskChoiceShip) state.ctx.TaskChoiceShip = task.constructor
      hooked = installShipHooks()
    }
    state.shipTask = task || null
    state.shipView = view
    onScreenChange(hooked)
  }

  function onEquipList(task, list) {
    if (!list || list._destroyed) return
    if (list.constructor) addSlotItemList(list.constructor)
    var hooked = false
    if (task && task.constructor && isRemodelTaskClass(task.constructor)) {
      addRemodelTask(task.constructor)
      hooked = installEquipHooks()
    }
    if (task) {
      state.equipTask = task
      state.equipList = list
    }
    onScreenChange(hooked)
  }

  function addRemodelTask(cls) {
    if (!isRemodelTaskClass(cls)) return
    if (state.ctx.RemodelSlotTasks.indexOf(cls) === -1) state.ctx.RemodelSlotTasks.push(cls)
  }

  function addSlotItemList(cls) {
    if (!cls || typeof cls !== 'function') return
    if (state.ctx.SlotItemLists.indexOf(cls) === -1) state.ctx.SlotItemLists.push(cls)
  }

  /**
   * A drawer opened before the hook was installed has already built its list, so the filter has
   * never run.  One deferred refilter puts it right without touching the click that opened it.
   */
  function onScreenChange(hookedNow) {
    syncBadge()
    if (hookedNow && state.enabled && hasPlan() && typeof W.setTimeout === 'function') {
      W.setTimeout(function () {
        if (state.disposed || !state.enabled) return
        refilterShips()
        refilterEquips()
        syncBadge()
      }, 30)
    }
  }

  function discover(node, parent) {
    if (!node || typeof node !== 'object' || node._destroyed) return
    if (isShipViewNode(node)) {
      onShipView(findAncestorShipTask(parent) || node.__kanauto_task || null, node)
      return
    }
    if (isSlotItemListNode(node)) {
      onEquipList(findAncestorEquipTask(parent), node)
      return
    }
    var foundTask = findShipTaskOn(node)
    if (foundTask && foundTask.shipChoiceView && !foundTask.shipChoiceView._destroyed) {
      onShipView(foundTask, foundTask.shipChoiceView)
    }
    if (node._taskChoiceSlotItem && node._taskChoiceSlotItem._slotitemlist) {
      onEquipList(node._taskChoiceSlotItem, node._taskChoiceSlotItem._slotitemlist)
    }
  }

  function scanStage() {
    var stage = state.stage
    if (!stage || !Array.isArray(stage.children)) return
    var stack = [{ node: stage, parent: null, depth: 0 }]
    var visited = 0
    while (stack.length > 0 && visited < 800) {
      var cur = stack.pop()
      var node = cur.node
      if (!node || typeof node !== 'object' || node._destroyed) continue
      visited += 1
      discover(node, cur.parent)
      if (cur.depth < 12 && Array.isArray(node.children) && node.children.length > 0) {
        for (var i = 0; i < node.children.length; i += 1) {
          stack.push({ node: node.children[i], parent: node, depth: cur.depth + 1 })
        }
      }
    }
  }

  /**
   * Which screen the client is showing, read from its own scene graph.
   *
   * This exists because the screens are otherwise unrecognisable: 編成 has no artwork unique
   * enough to template-match (the bottom bar is shared with other screens and the ship cards look
   * like any other card), and the packet that announces it is sent once, when the screen is
   * *opened*.  A run that starts while the player is already sitting on 編成 therefore has no
   * signal at all: measured, the navigation loop pressed 「編成」 at the port's coordinate (which on
   * 編成 is a ship card), nothing happened, and the flow gave up with 「没有进入编成界面」 while the
   * screen it wanted was the one it was on.
   *
   * The overlay views are unmistakable instead, and the properties used here are ones the client
   * never renames — the same assumption the filter itself already relies on:
   *   編成  owns `deckLayer` and the ship-change handler `_onClickShipChange`
   *   改装  owns the 近代化改修 / 改造 handlers and the slot writer `_changeSlotItem`
   *
   * `worldVisible` is the filter for "is this overlay actually on screen": the port keeps its
   * furniture layer and its ring menu alive (and `visible`) behind every sub-screen, so presence
   * alone would report two screens at once.
   */
  function screen() {
    var stage = state.stage
    if (!stage || !Array.isArray(stage.children)) return { ok: false, reason: 'no-stage' }
    var found = { organize: false, remodel: false }
    var stack = [stage]
    var visited = 0
    while (stack.length > 0 && visited < 1500) {
      var node = stack.pop()
      if (!node || typeof node !== 'object' || node._destroyed) continue
      visited += 1
      if (node.worldVisible !== false) {
        if (!found.organize && node.deckLayer && typeof node._onClickShipChange === 'function') {
          found.organize = true
        } else if (
          !found.remodel &&
          typeof node._onClickKindaika === 'function' &&
          typeof node._changeSlotItem === 'function'
        ) {
          found.remodel = true
        }
        if (found.organize && found.remodel) break
      }
      if (Array.isArray(node.children)) {
        for (var i = 0; i < node.children.length; i += 1) stack.push(node.children[i])
      }
    }
    return {
      ok: true,
      overlay: found.organize ? 'organize' : found.remodel ? 'remodel' : '',
      organize: found.organize,
      remodel: found.remodel,
    }
  }

  function installPixiHooks() {
    var PIXI = W.PIXI
    if (!PIXI) return

    // 1) the stage, captured from the renderer: the cheapest reliable way to reach the scene graph
    // The wrapper closes over THIS runtime's `state`, so a re-install (same VER, e.g. after
    // `dispose()` deleted the old runtime) must wrap again — checking only the version left the
    // old, disposed wrapper in place and the new `state.stage` stayed null forever, which made
    // `screen()` answer "no-stage" and 编成 undetectable for the rest of the page's life.
    var renderers = [PIXI.WebGLRenderer, PIXI.CanvasRenderer, PIXI.Renderer]
    for (var i = 0; i < renderers.length; i += 1) {
      var R = renderers[i]
      if (!R || !R.prototype || typeof R.prototype.render !== 'function') continue
      if (R.prototype.render.__kanauto_state === state) continue
      var origRender = baseOf(R.prototype.render)
      var wrappedRender = (function (orig) {
        return function (displayObject) {
          if (!state.disposed && !state.stage && displayObject && Array.isArray(displayObject.children)) {
            state.stage = displayObject
          }
          return orig.apply(this, arguments)
        }
      })(origRender)
      wrappedRender.__kanauto_ver = VER
      wrappedRender.__kanauto_state = state
      wrappedRender.__kanauto_orig = origRender
      R.prototype.render = wrappedRender
    }

    // 2) every node that joins the scene passes through addChild, which is how a drawer opened
    //    later than this script is still found
    if (PIXI.Container && PIXI.Container.prototype && typeof PIXI.Container.prototype.addChild === 'function') {
      if (PIXI.Container.prototype.addChild.__kanauto_state !== state) {
        var origAdd = baseOf(PIXI.Container.prototype.addChild)
        var wrappedAdd = function () {
          var res = origAdd.apply(this, arguments)
          if (!state.disposed) {
            for (var a = 0; a < arguments.length; a += 1) {
              try {
                discover(arguments[a], this)
              } catch (_e) {}
            }
          }
          return res
        }
        wrappedAdd.__kanauto_ver = VER
        wrappedAdd.__kanauto_state = state
        wrappedAdd.__kanauto_orig = origAdd
        PIXI.Container.prototype.addChild = wrappedAdd
      }
    }
  }

  // ------------------------------------------------------------------ badge

  function badgeText() {
    if (!state.enabled) return ''
    if (!hasPlan()) return '筛选：无方案'
    if (state.equipTask) {
      var ctx = equipContext(state.equipTask)
      if (ctx) {
        var label = ctx.slotIndex < 0 ? '增设' : '格' + (ctx.slotIndex + 1)
        var name = ctx.plan.name || '#' + ctx.memShipId
        return '筛选：' + name + ' ' + label + ' → ' + ctx.targets.length + ' 件'
      }
      return ''
    }
    if (state.shipView) {
      if (state.label) {
        var cnt = state.fodderIds.length || state.ships.length
        return '筛选：' + state.label + '（' + cnt + ' 舰）'
      }
      return '筛选：' + state.ships.length + ' 舰（方案顺序）'
    }
    return ''
  }

  function ensureBadge() {
    if (state.badge) return state.badge
    try {
      var el = D.createElement('div')
      el.id = '__kanauto_filter_badge'
      el.setAttribute('style', [
        'position:fixed',
        'z-index:2147483000',
        'padding:2px 8px',
        'border-radius:9px',
        'background:rgba(12,18,26,.72)',
        'color:#e8f2ff',
        'font:12px/1.6 "Microsoft YaHei",system-ui,sans-serif',
        'letter-spacing:.02em',
        'pointer-events:none',
        'user-select:none',
        'white-space:nowrap',
        'box-shadow:0 1px 4px rgba(0,0,0,.35)',
      ].join(';'))
      D.body.appendChild(el)
      state.badge = el
      return el
    } catch (_e) {
      return null
    }
  }

  /**
   * Kept out of the way: bottom-left of the canvas, non-interactive.
   *
   * It deliberately cannot be clicked.  Every stray press this plugin has ever caused came from
   * something sitting on top of a game control, and a status line is not worth another one — the
   * switch lives in the poi panel.
   */
  function syncBadge() {
    var text = badgeText()
    if (!text) {
      if (state.badge && state.badge.parentNode) state.badge.parentNode.removeChild(state.badge)
      state.badge = null
      return
    }
    var el = ensureBadge()
    if (!el) return
    if (el.textContent !== text) el.textContent = text
    var canvas = findCanvas()
    if (!canvas) return
    var r = canvas.getBoundingClientRect()
    // 96 px in from the left: the bottom-left corner itself is the client's own date and clock.
    el.style.left = Math.round(r.left + 96) + 'px'
    el.style.top = Math.round(r.top + r.height - 28) + 'px'
  }

  // --------------------------------------------------------------- lifecycle

  function refilter() {
    pendingPowerup = null
    restoreFodder()
    // Held off *before* the lists are rebuilt, so the rebuild that follows already sees the other
    // filter switched off and lands on our plan.
    if (state.enabled && hasPlan()) suspendForeign()
    else restoreForeign()
    refilterShips()
    refilterEquips()
    syncBadge()
  }

  function status() {
    return {
      ok: true,
      version: VER,
      enabled: state.enabled,
      plan: state.ships.length,
      exclude: countKeys(state.exclude),
      screen: state.equipList ? 'equip' : state.shipView ? 'ship' : '',
      shipHook: Boolean(state.ctx.TaskChoiceShip),
      equipHooks: state.ctx.RemodelSlotTasks.length,
      shipMeta: state.shipMeta,
      equipMeta: state.equipMeta,
      badge: badgeText(),
    }
  }

  function setPlan(next) {
    state.equipMeta = null
    state.ships = normalizeShips(next && next.ships)
    state.fodderIds = normalizeIds(next && next.fodderIds)
    state.label = String((next && next.label) || '')
    state.exclude = excludeSet(next && next.exclude)
    if (next && typeof next.enabled === 'boolean') state.enabled = next.enabled
    installShipHooks()
    installEquipHooks()
    refilter()
    return status()
  }

  function dispose() {
    pendingPowerup = null
    restoreFodder()
    state.disposed = true
    restoreForeign()
    if (state.timer) {
      try {
        W.clearInterval(state.timer)
      } catch (_e) {}
      state.timer = 0
    }
    if (state.badge && state.badge.parentNode) state.badge.parentNode.removeChild(state.badge)
    state.badge = null
    var proto = state.ctx.TaskChoiceShip && state.ctx.TaskChoiceShip.prototype
    if (proto && proto._filter && proto._filter.__kanauto_ver === VER) proto._filter = proto._filter.__kanauto_orig
    var list = state.ctx.RemodelSlotTasks
    for (var i = 0; i < list.length; i += 1) {
      var p = list[i] && list[i].prototype
      if (p && p._genFilterAndSortSlotItems && p._genFilterAndSortSlotItems.__kanauto_ver === VER) {
        p._genFilterAndSortSlotItems = p._genFilterAndSortSlotItems.__kanauto_orig
      }
    }
    // Put the PIXI hooks back when they are still ours (a re-install wraps again with its own state).
    var PIXI = W.PIXI
    if (PIXI) {
      var renderers = [PIXI.WebGLRenderer, PIXI.CanvasRenderer, PIXI.Renderer]
      for (var ri = 0; ri < renderers.length; ri += 1) {
        var RR = renderers[ri]
        if (RR && RR.prototype && RR.prototype.render && RR.prototype.render.__kanauto_state === state) {
          RR.prototype.render = RR.prototype.render.__kanauto_orig || baseOf(RR.prototype.render)
        }
      }
      if (PIXI.Container && PIXI.Container.prototype && PIXI.Container.prototype.addChild &&
          PIXI.Container.prototype.addChild.__kanauto_state === state) {
        PIXI.Container.prototype.addChild = PIXI.Container.prototype.addChild.__kanauto_orig || baseOf(PIXI.Container.prototype.addChild)
      }
    }
    try {
      delete W.__kanauto_filter
    } catch (_e) {
      W.__kanauto_filter = null
    }
  }

  W.__kanauto_filter = {
    version: VER,
    setPlan: setPlan,
    setEnabled: function (on) {
      state.enabled = Boolean(on)
      refilter()
      return status()
    },
    status: status,
    screen: screen,
    remodelSelection: remodelSelection,
    fodderOrder: fodderOrder,
    rescan: function () {
      scanStage()
      return status()
    },
    dispose: dispose,
  }

  installPixiHooks()
  setPlan(payload)

  // A drawer that was already open when this script arrived is found by walking the stage; one that
  // opens later is found by the addChild hook.  The interval is only a safety net for the first
  // case, and it also keeps the badge glued to the canvas while the window is resized.
  try {
    state.timer = W.setInterval(function () {
      if (state.disposed) return
      if (!state.shipView && !state.equipTask) scanStage()
      syncBadge()
    }, 900)
  } catch (_e) {}

  return status()
}

module.exports = { gameFilterRuntime }

'use strict'

/**
 * Shared per-fleet draft.
 *
 * The expedition page computes a composition plan; the fleet editor renders it.
 * They are separate tabs with their own local state, so the hand-off goes
 * through this small store: the expedition page writes a draft for a deck, the
 * fleet editor picks it up (and can tell the user where it came from).
 *
 * Draft shape: `{ ships: number[6], equips: number[][], source: string }`
 * where `ships` holds roster ids and `equips[i]` holds equipment master ids for
 * the i-th ship.
 */

const { Emitter } = require('./util')

class FleetDraftStore {
  constructor() {
    this.emitter = new Emitter()
    this.byDeck = {}
  }

  subscribe(fn) {
    return this.emitter.subscribe(fn)
  }

  /** Store a draft for one deck and notify listeners. */
  setDeck(deckId, draft) {
    const id = Number(deckId)
    if (!id) return null
    const ships = new Array(6).fill(0)
    for (let i = 0; i < 6; i += 1) ships[i] = Math.max(0, Number((draft.ships || [])[i]) || 0)
    const equips = Array.from({ length: 6 }, (_, i) => {
      const list = (draft.equips || [])[i]
      return Array.isArray(list) ? list.map(n => Math.max(0, Number(n) || 0)).filter(Boolean) : []
    })
    const entry = { ships, equips, source: String(draft.source || ''), at: Date.now() }
    this.byDeck[id] = entry
    this.emitter.emit(id, entry)
    return entry
  }

  getDeck(deckId) {
    return this.byDeck[Number(deckId)] || null
  }

  clearDeck(deckId) {
    const id = Number(deckId)
    if (!this.byDeck[id]) return
    delete this.byDeck[id]
    this.emitter.emit(id, null)
  }

  /** Build a draft from a composition plan (`fleet.plan()` result). */
  static fromPlan(plan, source) {
    const ships = new Array(6).fill(0)
    const equips = Array.from({ length: 6 }, () => [])
    ;(plan.picks || []).forEach((pick, index) => {
      if (index >= 6) return
      ships[index] = Number(pick.shipId) || 0
      equips[index] = (pick.equipment || [])
        .filter(item => item && item.masterId && item.type !== 'empty' && item.type !== 'missing')
        .map(item => Number(item.masterId))
    })
    return { ships, equips, source: source || '' }
  }
}

const fleetDraft = new FleetDraftStore()

module.exports = { fleetDraft, FleetDraftStore }

'use strict'

/**
 * The area grid of the sortie screen: seven world tabs, four maps each.
 *
 * Measured on the client.  The row of tabs sits along the bottom of the 海域選択 screen at y≈670, and
 * the order they are *drawn* in is not the order they are numbered:
 *
 *   left → right :  1-x   2-x   3-x   7-x   4-x   5-x   6-x
 *
 * 7-1 shipped after 6-1, so its tab was appended in the middle rather than at the end.  Reading the
 * row as "1,2,3,4,5,6,7" therefore picks the wrong world from the fourth position on — which is the
 * kind of mistake that sends a fleet to a map nobody asked for, so the mapping is explicit here and
 * pinned by a test.
 *
 * Inside a world the four maps keep the layout the rest of the module already uses, so `mapPoint` in
 * `sortie-ui` still applies.
 */

/** The tab row: `{world, gx}` in drawing order, left to right. */
const WORLD_TABS = [
  { world: 1, gx: 225, gy: 670 },
  { world: 2, gx: 320, gy: 670 },
  { world: 3, gx: 415, gy: 670 },
  { world: 7, gx: 510, gy: 670 },
  { world: 4, gx: 605, gy: 670 },
  { world: 5, gx: 700, gy: 670 },
  { world: 6, gx: 800, gy: 670 },
]

/** Maps per world on the first grid, and the page-turn button for the rest. */
const MAPS_FIRST_PAGE = 4
const MAPS_PER_PAGE = 3

/**
 * The point for world `world`'s tab.
 *
 * @param {number} world 1-7
 * @returns {{gx: number, gy: number}|null}
 */
function worldTab(world) {
  const found = WORLD_TABS.find(tab => tab.world === Number(world))
  return found ? { gx: found.gx, gy: found.gy } : null
}

/**
 * Which worlds exist, in drawing order.
 *
 * @returns {number[]}
 */
function worlds() {
  return WORLD_TABS.map(tab => tab.world)
}

/**
 * Where the map numbers sit inside a world.
 *
 * Same grid the module already used: the first page holds four maps in a 2x2 block, later pages hold
 * three in a column.  Kept here so a caller can compute a route without also knowing the pixel layout.
 *
 * @param {number} mapNo 1-based map number inside the world (1-4 for most worlds, up to 6)
 * @returns {{page: number, slot: number}}
 */
function mapSlot(mapNo) {
  const n = Number(mapNo)
  if (!Number.isFinite(n) || n < 1) return { page: 0, slot: -1 }
  if (n <= MAPS_FIRST_PAGE) return { page: 1, slot: n - 1 }
  const later = n - MAPS_FIRST_PAGE - 1
  return { page: Math.floor(later / MAPS_PER_PAGE) + 2, slot: later % MAPS_PER_PAGE }
}

/**
 * Does this world need the page-turn arrow?
 *
 * Worlds 1-6 hold more than four maps on some of their nodes, but 7-x is the newest and only ever got
 * four — and the client draws no page-turn triangle there at all.  Pressing where it would be lands on
 * whatever is underneath, so the flow has to know not to try.
 *
 * @param {number} world
 * @returns {boolean}
 */
function hasPageTurn(world) {
  return Number(world) !== 7
}

module.exports = {
  WORLD_TABS,
  MAPS_FIRST_PAGE,
  MAPS_PER_PAGE,
  worldTab,
  worlds,
  mapSlot,
  hasPageTurn,
}

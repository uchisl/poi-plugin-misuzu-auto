'use strict'

/**
 * Expedition sea areas (the tabs along the top of the expedition screen).
 *
 * Neither the game API nor `poi-plugin-ezexped` exposes which area an expedition
 * belongs to: ezexped only knows `id / norm / gs / resupply / dlc`.  So the areas
 * are derived from the numbering, which follows the sea areas in blocks of eight:
 *
 *   1–8   鎮守府海域      9–16   南西諸島海域    17–24  北方海域
 *   25–32 西方海域        33–40  南方海域        41–48  中部海域
 *
 * The letter coded expeditions reuse the same areas: the leading letter matches
 * the block (A = area 1, B = area 2, D = area 4 …), so A1–A6 live in 鎮守府海域
 * next to expeditions 1–8.
 *
 * Because this is a derivation and not authoritative data, `areasFor()` returns
 * the guessed area *first* and every other area after it: the dispatch flow tries
 * them in order, so a wrong guess only costs a few extra clicks instead of a
 * failure.
 */

const AREAS = [
  { key: 'area1', name: '鎮守府海域', ids: [1, 2, 3, 4, 5, 6, 7, 8], letters: [100, 105] },
  { key: 'area2', name: '南西諸島海域', ids: [9, 10, 11, 12, 13, 14, 15, 16], letters: [110, 115] },
  { key: 'area3', name: '北方海域', ids: [17, 18, 19, 20, 21, 22, 23, 24], letters: null },
  { key: 'area4', name: '西方海域', ids: [25, 26, 27, 28, 29, 30, 31, 32], letters: [131, 133] },
  { key: 'area5', name: '南方海域', ids: [33, 34, 35, 36, 37, 38, 39, 40], letters: null },
  { key: 'area6', name: '中部海域', ids: [41, 42, 43, 44, 45, 46, 47, 48], letters: [141, 142] },
]

/** Which area does this expedition id belong to? */
function areaOf(missionId) {
  const id = Number(missionId) || 0
  for (const area of AREAS) {
    if (area.ids.includes(id)) return area
    if (area.letters && id >= area.letters[0] && id <= area.letters[1]) return area
  }
  return null
}

/**
 * Areas to try, best guess first.
 *
 * The first entry is the derived area (or none when unknown), the rest are all
 * other areas so the flow can fall back to a scan.
 */
function areasFor(missionId) {
  const guessed = areaOf(missionId)
  const rest = AREAS.filter(area => area !== guessed)
  return guessed ? [guessed, ...rest] : [...AREAS]
}

/** Human readable label, e.g. `鎮守府海域` or `未知海域`. */
function areaName(missionId) {
  const area = areaOf(missionId)
  return area ? area.name : '未知海域'
}

/** Anchor name for an area tab (calibrated per area in the panel). */
function areaAnchor(areaKey) {
  return `expedition.${areaKey}`
}

module.exports = { AREAS, areaOf, areasFor, areaName, areaAnchor }

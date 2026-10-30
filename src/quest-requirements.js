'use strict'

/**
 * Built-in completion requirements for the daily and weekly quests that need more than "just sortie".
 *
 * Most quests are finished by doing the thing they are about, and this plugin does that thing anyway:
 * Bd1 is "win once anywhere", Dd1 is "three expeditions" — nothing to check.  A handful are not like
 * that.  They want a boss victory in a particular area, or one specific expedition, so accepting them
 * while the plugin is configured for something else just parks a quest in one of the six slots until
 * it expires.
 *
 * These eight are the complete set, read off the quest descriptions the client ships:
 *
 *   Bd7  226  南西諸島海域（2-1～2-5）ボス 5 勝        → 出击2-x
 *   Bw6  229  西方海域（4-1～4-5）ボス 12 勝           → 出击4-x
 *   Bw7  241  3-3 か 3-4 か 3-5 ボス 5 勝              → 出击3-3|3-4|3-5
 *   Bw8  242  4-4 ボスに B 勝利以上                    → 出击4-4
 *   Bw9  243  5-2 ボスに S 勝利 2 回                   → 出击5-2
 *   Bw10 261  1-5 ボスに A 勝利以上 3 回               → 出击1-5
 *   Dw2  410  東京急行 / 東京急行(弐) 成功             → 远征37|38
 *   Dw3  411  同上、7 回                               → 远征37|38
 *
 * 東京急行 is expedition 37 and 東京急行(弐) is 38, from `const.$missions`.
 *
 * Everything else — the count quests, あ号作戦's four-part counter, the ones that only appear on
 * certain dates — needs no condition: they progress wherever the plugin is already going.
 */
const REQUIREMENTS = new Map([
  [226, ['出击2-x']],
  [229, ['出击4-x']],
  [241, ['出击3-3|3-4|3-5']],
  [242, ['出击4-4']],
  [243, ['出击5-2']],
  [261, ['出击1-5']],
  [410, ['远征37|38']],
  [411, ['远征37|38']],
])

/**
 * The player's own lines override the built-in ones, and `450: 任意` clears an entry.
 *
 * Overrides matter because the built-in table is a snapshot of the quest data: when the game adds a
 * quest of this kind the table will not know it, and when it changes a requirement the table will be
 * wrong.  The panel is the way to fix both without shipping a new build.
 *
 * @param {Map<number, string[]>} custom
 * @returns {Map<number, string[]>}
 */
function merge(custom) {
  const out = new Map(REQUIREMENTS)
  if (custom instanceof Map) {
    for (const [no, conds] of custom) out.set(Number(no), conds)
  }
  return out
}

/** Quest numbers this table has an opinion about. */
function covered() {
  return [...REQUIREMENTS.keys()]
}

module.exports = { REQUIREMENTS, merge, covered }

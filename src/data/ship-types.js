'use strict'

/**
 * Ship type table.
 *
 * Names follow the kcwiki 舰船缩写 convention "中文（英文）", e.g.
 * 驱逐舰（DD）, so the plugin speaks the same language as the wiki and the
 * community guides.  Source:
 * https://zh.kcwiki.cn/wiki/攻略常用资料/基础知识#舰船缩写
 *
 * `stype` is the game's `api_stype` value, which is what `const.$shipTypes`
 * and every API payload use.
 */

const SHIP_TYPES = [
  { stype: 1, abbr: 'DE', name: '海防舰' },
  { stype: 2, abbr: 'DD', name: '驱逐舰' },
  { stype: 3, abbr: 'CL', name: '轻巡洋舰' },
  { stype: 4, abbr: 'CLT', name: '重雷装巡洋舰' },
  { stype: 5, abbr: 'CA', name: '重巡洋舰' },
  { stype: 6, abbr: 'CAV', name: '航空巡洋舰' },
  { stype: 7, abbr: 'CVL', name: '轻空母' },
  { stype: 8, abbr: 'BB', name: '战舰' },
  { stype: 9, abbr: 'BB', name: '战舰' },
  { stype: 10, abbr: 'BBV', name: '航空战舰' },
  { stype: 11, abbr: 'CV', name: '正规空母' },
  { stype: 12, abbr: 'BB', name: '超弩级战舰' },
  { stype: 13, abbr: 'SS', name: '潜水艇' },
  { stype: 14, abbr: 'SSV', name: '潜水空母' },
  { stype: 15, abbr: 'AO', name: '补给舰' },
  { stype: 16, abbr: 'AV', name: '水上机母舰' },
  { stype: 17, abbr: 'LHA', name: '扬陆舰' },
  { stype: 18, abbr: 'CVB', name: '装甲空母' },
  { stype: 19, abbr: 'AR', name: '工作舰' },
  { stype: 20, abbr: 'AS', name: '潜水母舰' },
  { stype: 21, abbr: 'CT', name: '练习巡洋舰' },
  { stype: 22, abbr: 'AO', name: '补给舰' },
]

const byStype = new Map(SHIP_TYPES.map(item => [item.stype, item]))

/** `2` -> `驱逐舰（DD）`; unknown types degrade to a readable placeholder. */
function label(stype) {
  const item = byStype.get(Number(stype))
  if (!item) return `舰种${stype}`
  return `${item.name}（${item.abbr}）`
}

/** `2` -> `DD` (short form for tight table cells). */
function abbr(stype) {
  const item = byStype.get(Number(stype))
  return item ? item.abbr : `T${stype}`
}

/** `2` -> `驱逐舰` (no abbreviation). */
function name(stype) {
  const item = byStype.get(Number(stype))
  return item ? item.name : `舰种${stype}`
}

/** Resolve an abbreviation back to every stype that uses it. */
function stypesOf(abbrText) {
  const key = String(abbrText || '').toUpperCase()
  return SHIP_TYPES.filter(item => item.abbr === key).map(item => item.stype)
}

module.exports = { SHIP_TYPES, label, abbr, name, stypesOf, byStype }

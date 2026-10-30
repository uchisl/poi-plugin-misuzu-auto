'use strict'

/**
 * Quest completion conditions, written by the player and checked against the live configuration.
 *
 * A quest is only worth one of the six slots if the thing that finishes it is something this plugin
 * will actually do.  The client does not say what a quest needs — it sends a counter and a
 * description, nothing machine-readable — so the player states the condition in the panel and this
 * module decides whether the current setup satisfies it.
 *
 * Syntax, one quest per line:
 *
 *   410: 远征110
 *   411: 远征110
 *   433: 远征110, 出击1-5
 *   302: 演习
 *
 * The part after the colon is one or more conditions separated by commas; all of them must hold.
 * A quest with no entry has no condition and is accepted as before.
 *
 * Condition kinds:
 *
 *   远征N        some fleet must be assigned expedition N right now
 *   远征N|M      either one counts — 东京急行 is 37 or 38 depending on the variant
 *   出击W-M      the sortie must be configured for that world and map (e.g. 出击1-5)
 *   出击W-x      any map in that world — 2-x covers 2-1 to 2-5
 *   补给         resupply — always true, the plugin resupplies before every sortie
 *   入渠 / 修理   docking — always true for the same reason
 *   演习         exercises — always false, the plugin never does them
 *   工厂 / 建造 / 开发 / 改修  — always false, not automated
 *   任意 / always — no requirement
 */

/** Split the setting into `Map<questNo, string[]>`. */
function parse(text) {
  const out = new Map()
  if (typeof text !== 'string' || !text.trim()) return out
  for (const rawLine of text.split(/[\n;]+/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    // a full-width colon is what a Chinese IME produces by default, so it has to work as well
    const at = line.search(/[:：]/)
    if (at < 0) continue
    const no = Number(line.slice(0, at).replace(/[^0-9]/g, ''))
    if (!Number.isFinite(no) || no <= 0) continue
    const conds = line
      .slice(at + 1)
      .split(/[,，、]+/)
      .map(part => part.trim())
      .filter(Boolean)
    if (conds.length) out.set(no, conds)
  }
  return out
}

/** The expeditions some fleet is assigned to right now. */
function assignedMissions(config) {
  const assign = (config && config.expedition && config.expedition.assign) || {}
  const out = new Set()
  for (const key of Object.keys(assign)) {
    const n = Number(assign[key])
    if (Number.isFinite(n) && n > 0) out.add(n)
  }
  return out
}

/** `1-5` for world 1, map index 4. */
function currentMap(config) {
  const sortie = (config && config.sortie) || {}
  const world = Number(sortie.world) || 1
  const index = Number(sortie.mapIndex) || 0
  return `${world}-${index + 1}`
}

/**
 * Does one condition hold?
 *
 * @returns {{ok: boolean, why: string}}
 */
function checkOne(condition, config) {
  const text = String(condition == null ? '' : condition).trim()
  if (!text) return { ok: true, why: '' }

  if (/^(always|任意|无)$/i.test(text)) return { ok: true, why: '无条件' }

  // `a|b|c` — any one of them satisfies the condition.  Handled before anything else so it works for
  // every kind, not just expeditions: 241 wants a boss victory in 3-3, 3-4 *or* 3-5, and 远征37|38
  // covers both variants of 東京急行.
  const parts = text.split('|').map(part => part.trim()).filter(Boolean)
  if (parts.length > 1) {
    // The prefix is written once and shared: `出击3-3|3-4|3-5` means three sortie conditions, not a
    // sortie and two bare coordinates.  Without this the later branches were unparseable, which
    // silently turned a three-map condition into a single-map one.
    const prefix = (parts[0].match(/^(?:出击|出擊|sortie|远征|遠征|expedition)\s*[:=]?\s*/i) || [''])[0]
    const expanded = parts.map((part, index) => {
      if (index === 0 || !prefix) return part
      // only attach the prefix when the branch has none of its own
      return /^(?:出击|出擊|sortie|远征|遠征|expedition)\s*[:=]?\s*/i.test(part) ? part : prefix + part
    })
    const results = expanded.map(part => checkOne(part, config))
    const goodAt = results.findIndex(result => result.ok)
    if (goodAt >= 0) {
      return { ok: true, why: `任一满足：${results[goodAt].why || expanded[goodAt]}` }
    }
    return { ok: false, why: `都不满足（${expanded.join(' / ')}）` }
  }

  const exp = text.match(/^(?:远征|遠征|expedition)\s*[:=]?\s*(\d+)$/i)
  if (exp) {
    const want = Number(exp[1])
    const have = assignedMissions(config)
    const ok = have.has(want)
    return {
      ok,
      why: ok ? `远征 ${want} 已派遣` : `远征 ${want} 未派遣（当前 ${[...have].join('/') || '无'}）`,
    }
  }

  // 出击2-x — any map in that world counts.  Bd7 wants a boss victory somewhere in 2-1..2-5 and Bw6
  // somewhere in 4-1..4-5, so pinning one map would be wrong most of the time.
  const anyMap = text.match(/^(?:出击|出擊|sortie)\s*[:=]?\s*(\d+)\s*[-－ー]\s*[xｘX*＊]$/)
  if (anyMap) {
    const wantWorld = Number(anyMap[1])
    const have = currentMap(config)
    const ok = Number(have.split('-')[0]) === wantWorld
    return {
      ok,
      why: ok ? `出击 ${wantWorld}-x 已配置（当前 ${have}）` : `出击 ${wantWorld}-x 与当前 ${have} 不符`,
    }
  }

  const map = text.match(/^(?:出击|出擊|sortie)\s*[:=]?\s*(\d+)\s*[-－ー]\s*(\d+)$/i)
  if (map) {
    const want = `${Number(map[1])}-${Number(map[2])}`
    const have = currentMap(config)
    const ok = want === have
    return { ok, why: ok ? `出击 ${want} 已配置` : `出击 ${want} 与当前 ${have} 不符` }
  }

  // the plugin always resupplies and docks before a sortie, so these are satisfied by construction
  if (/^(补给|補給|入渠|修理|resupply|dock|repair)$/i.test(text)) {
    return { ok: true, why: '出击前会自动补给与入渠' }
  }

  // and it never does these
  if (/^(演习|演習|工厂|工廠|建造|开发|開發|改修|exercise|factory)$/i.test(text)) {
    return { ok: false, why: '插件不做这一类' }
  }

  // An unknown word counts as unsatisfied.  Skipping a quest costs one slot; accepting one that can
  // never be finished costs the same slot until it expires, and produces a misleading "done" log.
  return { ok: false, why: `不认识的条件「${text}」` }
}

/**
 * May this quest be accepted?
 *
 * A quest with no stated condition is allowed, which keeps the whole feature optional.
 *
 * @returns {{ok: boolean, why: string}}
 */
function allowQuest(questNo, table, config) {
  const conds = table instanceof Map ? table.get(Number(questNo)) : null
  if (!conds || !conds.length) return { ok: true, why: '' }
  for (const cond of conds) {
    const result = checkOne(cond, config)
    if (!result.ok) return result
  }
  return { ok: true, why: '' }
}

module.exports = { parse, checkOne, allowQuest, assignedMissions, currentMap }

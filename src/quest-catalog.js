'use strict'

const path = require('path')
const { log } = require('./log')
const questData = require('./quest-data')
const types = 'X DE DD CL CLT CA CAV CVL FBB BB BBV CV X SS SSV AP AV LHA CVB AR AS CT AO'.split(' ')
let catalog

function load() {
  if (catalog) return catalog
  try {
    const root = path.join(process.env.APPDATA, 'poi/plugins/node_modules/poi-plugin-quest-planner')
    const data = require(path.join(root, 'data/quests.json'))
    const domain = require(path.join(root, 'domain'))
    const indexes = domain.catalogIndexes(data.catalogs)
    const quests = Object.values(data.quests).map(raw => ({
      no: Number(raw.id), code: raw.code || String(raw.id), title: raw.name, raw,
      choice: Boolean(raw.rewards.choices.length || raw.rewards.unresolved.length),
    }))
    catalog = { quests, domain, indexes, ships: data.catalogs.ships }
  } catch (err) {
    log.warn('未读取任务资料，仅使用内置任务和数字编号：' + err.message)
    catalog = { quests: [] }
  }
  return catalog
}

const defaults = [
  { no: 261, code: 'Bw10', title: '海上运输路', map: '1-5', rank: 'A', args: ['--max-ships', '4', '--obj', 'bossA'] },
  { no: 249, code: 'Bm1', title: '第五战队', map: '2-5', rank: 'S', args: ['--require-group', '妙高|那智|羽黒>=3'] },
  { no: 256, code: 'Bm2', title: '潜水舰队', map: '6-1', rank: 'S', args: ['--require-stype', 'SS+SSV>=3'] },
]

function lookup(no) {
  return defaults.find(q => q.no === no) || load().quests.find(q => q.no === no) ||
    { no, code: String(no), title: '#' + no, choice: true }
}

function orderTokens(value) {
  return String(value || '').trim().split(/[\s,，、→]+/).filter(Boolean)
}

function questNumber(token) {
  if (/^#?[1-9]\d{0,6}$/.test(token)) return Number(token.replace('#', ''))
  const code = token.toLowerCase()
  if (code === 'bd4') return 211
  if (code === 'bd6') return 212
  if (code === 'cd1') return 303
  if (code === 'cd2') return 304
  if (code === 'cw1') return 302
  if (code === 'bd7') return 226 // Also available without quest-planner.
  if (code === 'gd1') return 702
  if (code === 'gw1') return 703
  const matches = item => item.code.toLowerCase() === code
  return (defaults.find(matches) || load().quests.find(matches))?.no
}

function parseOrder(value) {
  const tokens = orderTokens(value)
  if (!tokens.length) throw new Error('请添加任务')
  const items = tokens.map(token => {
    const no = questNumber(token)
    if (!no) throw new Error('未知任务代号：' + token + '，也可输入游戏任务号')
    return lookup(no)
  })
  if (new Set(items.map(q => q.no)).size !== items.length) throw new Error('任务编号重复')
  return items
}

function fleets(expr) {
  if (!expr) return []
  if (expr.op === 'all') return expr.children.flatMap(fleets)
  if (expr.op === 'predicate' && expr.predicate.kind === 'fleet') return [expr.predicate]
  throw new Error('含有无法自动核对的编成或其他条件')
}

function testSelector(selector, ship) {
  const { domain, indexes } = load()
  if (!domain && Object.keys(selector).every(key => key === 'masterIds')) {
    return !selector.masterIds?.length || selector.masterIds.includes(Number(ship.api_ship_id))
  }
  return domain.selectorMatchesShip(selector, ship, ship.master, indexes)
}

function names(selector) {
  const families = new Set()
  for (const s of load().ships) {
    const ship = { api_ship_id: s.masterId, api_lv: 180, master: { api_stype: s.typeId, api_ctype: s.classId } }
    if (testSelector(selector, ship)) families.add(s.familyId)
  }
  const list = load().ships.filter(s => families.has(s.masterId)).map(s => s.names.ja_jp)
  if (!list.length) throw new Error('无法解析指定舰娘')
  return list
}

function typeList(selector) {
  if (!selector.typeIds?.length || ['familyIds', 'classIds', 'masterIds', 'groupIds'].some(k => selector[k]?.length)) return null
  const list = selector.typeIds.map(id => types[id])
  if (list.some(t => !t || t === 'X')) throw new Error('未知舰种限制')
  return list
}

function compile(predicates, rank) {
  const args = rank === 'S' ? [] : ['--obj', 'bossA']
  const stypes = new Set()
  const groups = new Set()
  let flag, min = 1, max = 6
  for (const f of predicates) {
    const positions = f.positions || []
    const required = [...positions, ...(f.groups || [])]
    min = Math.max(min, f.size?.min || 1, f.distinct === false ? 1 :
      positions.length + f.groups.reduce((n, g) => n + (g.min || 0), 0))
    max = Math.min(max, f.size?.max || 6)
    for (const pos of positions) {
      if (pos.role !== 'flagship') throw new Error('有指定僚舰顺位')
      const list = typeList(pos.selector)
      flag = list ? ['--flag', list.join(',')] : ['--require-flag-ship', names(pos.selector).join(',')]
    }
    for (const g of f.groups) {
      const list = typeList(g.selector)
      if (list) {
        let count = g.min || 0
        if (count && f.distinct !== false && positions.some(p => typeList(p.selector)?.every(t => list.includes(t)))) count++
        if (count) stypes.add(list.join('+') + '>=' + count)
        if (g.max != null) stypes.add(list.join('+') + '<=' + g.max)
      } else if (g.min && Object.values(g.selector).some(v => v?.length || v?.min)) {
        groups.add(names(g.selector).join('|') + '>=' + g.min)
      }
    }
    for (const selector of f.forbidden || []) {
      const list = typeList(selector)
      if (list) stypes.add(list.join('+') + '=0')
    }
    if (f.allowOnlyListed && required.every(g => typeList(g.selector))) {
      const allowed = [...new Set(required.flatMap(g => typeList(g.selector)))]
      stypes.add(allowed.join('+') + '>=' + max)
    }
  }
  if (min > max) throw new Error('舰数条件冲突')
  if (min > 1) args.push('--min-ships', String(min))
  if (max < 6) args.push('--max-ships', String(max))
  if (flag) args.push(...flag)
  if (stypes.size) args.push('--require-stype', [...stypes].join(','))
  for (const rule of groups) args.push('--require-group', rule)
  return args
}

function distinctMatches(demands, ships, matches, index = 0, used = new Set()) {
  if (index === demands.length) return true
  return ships.some((ship, slot) => {
    if (used.has(slot) || !matches(demands[index], ship, slot)) return false
    used.add(slot)
    const ok = distinctMatches(demands, ships, matches, index + 1, used)
    used.delete(slot)
    return ok
  })
}

function validFleet(predicates, ships) {
  return predicates.every(f => {
    const matches = (g, ship, i) => (!g.role || i === 0) && testSelector(g.selector, ship)
    const demands = [...f.positions, ...f.groups.flatMap(g => Array(g.min || 0).fill(g))]
    if (ships.length < f.size?.min || ships.length > f.size?.max) return false
    if (ships.some(s => f.forbidden.some(sel => testSelector(sel, s)))) return false
    if (f.allowOnlyListed && ships.some(s => ![...f.positions, ...f.groups].some(g => testSelector(g.selector, s)))) return false
    for (const g of f.groups) {
      const selected = ships.filter(s => testSelector(g.selector, s))
      const count = g.distinctBy === 'family'
        ? new Set(selected.map(s => load().indexes?.ships.get(s.api_ship_id)?.familyId || s.api_ship_id)).size
        : selected.length
      if (count < g.min || count > g.max) return false
    }
    return f.distinct === false ? demands.every(g => ships.some((s, i) => matches(g, s, i))) :
      (load().domain?.assignDistinct || distinctMatches)(demands, ships, matches)
  })
}

// Composition quests do not need a sortie. Try the narrowest ship requirements first,
// retaining the original positions in the final fleet and avoiding duplicate remodel families.
function formation(q, roster) {
  const req = q.raw.requirements
  const rules = [req.conditions, ...req.objectives.map(o => o.constraints)].flatMap(fleets)
  const f = rules[0]
  if (!f || f.positions.some(p => p.role !== 'flagship') || f.positions.length > 1 ||
      req.costs.length || req.unresolved.length) throw new Error('编成条件无法确认')
  const demands = [...f.positions, ...f.groups.flatMap(g => Array(g.min || 0).fill(g))]
  while (demands.length < f.size?.min) demands.push({ selector: {} })
  if (!demands.length || demands.length > 6) throw new Error('舰队规模无法确认')
  const pool = roster.filter(ship => !f.forbidden.some(sel => testSelector(sel, ship)))
  const choices = demands.map((g, index) => ({
    index, ships: pool.filter(ship => testSelector(g.selector, ship)),
  })).sort((a, b) => a.ships.length - b.ships.length)
  const used = new Set()
  const fleet = []
  let budget = 10000
  function visit(i) {
    if (i === choices.length) return validFleet(rules, fleet)
    const { index, ships } = choices[i]
    for (const ship of ships) {
      if (--budget < 0) return false
      const family = load().indexes.ships.get(ship.api_ship_id)?.familyId || ship.api_ship_id
      if (used.has(family)) continue
      used.add(family)
      fleet[index] = ship
      if (visit(i + 1)) return true
      used.delete(family)
    }
    return false
  }
  if (!visit(0)) throw new Error('未找到符合条件的可用舰娘')
  return { ships: fleet.map(s => Number(s.api_id)), source: q.code }
}

function stages(q) {
  if (q.map) return [q]
  if (!q.raw || q.raw.category !== 'sortie') return []
  const req = q.raw.requirements
  if (req.unresolved.length || req.costs.length || req.completion.logic !== 'all' || !req.objectives.length)
    throw new Error('任务条件不完整或包含额外消耗')
  // あ号 combines several counters shared across sorties. Only the board closes it.
  if (q.code === 'Bw1') return [{ ...q, map: '1-1', rank: 'S', args: [], count: 1 }]
  return req.objectives.map(o => {
    const ids = o.target.mapIds
    const target = o.target.enemyShipTypeIds[0]
    const kills = o.event === 'sinking' || o.event === 'battle_sink'
    const hunt = kills && ({ 7: ['CV', 21], 11: ['CV', 21], 13: ['SS', 15], 15: ['AP', 23] })[target || (q.code === 'B10' ? 11 : 0)]
    const id = ids[0] || (hunt ? hunt[1] : 11)
    if (o.target.mapNodes.length || !/^[1-7][1-6]$/.test(String(id))) throw new Error('特殊地图或指定节点')
    const map = Math.floor(id / 10) + '-' + id % 10
    const rank = hunt ? 'B' : { battle_boss_win_rank_c: 'B', battle_boss_win_rank_s: 'S', battle_boss_win_rank_a: 'A',
      battle_boss_win_rank_b: 'B', battle_boss_win: 'B', battle_win: 'B', battle: 'B', battle_rank_s: 'S' }[o.event]
    if (!rank || map === '1-6') throw new Error('无可用的 Boss 胜率模型：' + o.label)
    const predicates = [...fleets(req.conditions), ...fleets(o.constraints)]
    const args = compile(predicates, hunt ? 'S' : rank)
    if (hunt) args.push('--obj', 'kills', '--target-stype', hunt[0])
    if (map === '1-5' && !args.includes('--max-ships')) args.push('--max-ships', '4')
    // Some catalog objectives share an empty POI key. Keep independent local counts
    // even where POI has no matching counter for a particular map.
    const recordKey = o.completion.eventKey || Object.keys(q.raw.tracking?.poiGoal || {}).find(key =>
      key.startsWith(o.event + '@') && q.raw.tracking.poiGoal[key].maparea?.includes(id))
    return { ...q, map, rank, predicates, args, key: o.id + '/' + map, recordKey, count: o.count.required }
  })
}

const practiceEvents = new Set(['practice', 'practice_win', 'practice_win_a', 'practice_win_s'])
const unrestrictedPractice = new Set([301, 302, 303, 304, 311])
const sauryParticipants = [14, 15, 16, 74, 93, 94, 144, 145, 167, 208, 230, 231, 232, 233, 282, 320,
  330, 357, 407, 421, 423, 557, 627, 665, 944, 949, 961, 962, 963, 967, 968, 995, 1000, 1053, 1055, 1058, 1060]
// 秋月型 (class 54: 秋月/照月/涼月/初月/冬月/花月) plus 秋雲, 秋霜, 秋津洲 — the 2611Cw1 lineup.
const akizukiAutumn = [421, 422, 423, 532, 533, 1041, 132, 625, 445]
// 2611Cw2 (current, after the 2026-11-24 maintenance): しまね丸/熊野丸/山汐丸/Béarn/狭霧/天霧/
// 村雨/夕立/敷波/大潮/曙 as flagship.  Base masterIds only: remodelAccepted accepts the whole family.
const sauryPrep = [1003, 943, 900, 1055, 480, 479, 44, 45, 14, 96, 15]

// Exercise quests the external quest-planner catalog does not carry yet.  That catalog was last
// written on 2026-10-26 and stops at #383, so the November saury-season exercise quests have no
// entry there; without these they never appear in the 演习任务 dropdown.  The rules come from the
// quest text (same wording as poi-plugin-quest-info-2).
const builtinPractice = [
  { no: 369, code: '2611Cw3', title: '【鎮守府秋刀魚祭り】秋刀魚塩焼き演習！', choice: true,
    rules: [{ positions: [], groups: [{ selector: { masterIds: sauryParticipants }, min: 4 }],
      forbidden: [], size: {}, distinct: true }] },
  // 【期間限定任務】秋月型演習任務 2026 — 3+ ships from 秋月型 / 秋雲 / 秋霜 / 秋津洲, 3× A win.
  { no: 381, code: '2611Cw1', title: '【期間限定任務】秋月型演習任務 2026', choice: true,
    rules: [{ positions: [], groups: [{ selector: { masterIds: akizukiAutumn }, min: 3 }],
      forbidden: [], size: {}, distinct: true }] },
  // 【期間限定任務】秋刀魚祭準備演習！ — one of the listed ships as flagship, fleet of 4+ ships in
  // total (the other three are unrestricted), 3× S win.
  { no: 386, code: '2611Cw2', title: '【期間限定任務】秋刀魚祭準備演習！', choice: true,
    rules: [{ positions: [{ role: 'flagship', selector: { masterIds: sauryPrep } }],
      groups: [{ selector: {}, min: 3 }],
      forbidden: [], size: {}, distinct: true }] },
]

function practiceQuests() {
  const builtin = new Set(builtinPractice.map(q => q.no))
  const entries = load().quests.filter(q => q.raw.category === 'exercise' && !builtin.has(q.no))
  for (const no of unrestrictedPractice) {
    if (!entries.some(q => q.no === no) && !builtin.has(no)) entries.push({ no, title: `演习任务 #${no}`, choice: false })
  }
  const out = [...entries, ...builtinPractice]
  // The game's own quest list (`api_get_member/questlist`, cached in quest-data) knows every
  // exercise quest the client currently offers, including ones newer than the catalog.  It only
  // carries the number, title, category and progress — no wiki code and no structured requirements —
  // so these are listed by live title and practiceQuest() refuses them until rules are written.
  for (const q of questData.known()) {
    if (q.category !== 3 || !q.no || out.some(item => item.no === q.no)) continue
    out.push({ no: q.no, code: '', title: q.title || `演习任务 #${q.no}`, choice: true, live: true })
  }
  return out.sort((a, b) => a.no - b.no)
}

function practiceQuest(no) {
  const quest = practiceQuests().find(q => q.no === Number(no))
  if (!quest) throw new Error('未找到可核对的演习任务资料')
  if (quest.rules) return { ...quest, rules: quest.rules }
  if (!quest.raw) {
    if (unrestrictedPractice.has(quest.no)) return { ...quest, rules: [] }
    throw new Error(`演习任务 #${quest.no} 只有游戏里的标题，还没有编成规则，无法自动编队`)
  }
  const req = quest.raw.requirements
  if (req.unresolved.length || req.costs.length || req.completion.logic !== 'all' || !req.objectives.length ||
      req.objectives.some(o => !practiceEvents.has(o.event) ||
        [o.target.mapIds, o.target.mapNodes, o.target.missionIds, o.target.enemyShipTypeIds].some(target => target?.length))) {
    throw new Error('此演习任务包含无法核对的条件或额外操作')
  }
  const rules = [...fleets(req.conditions), ...req.objectives.flatMap(o => fleets(o.constraints))]
  if (rules.some(rule => rule.positions.some(pos => pos.role !== 'flagship'))) throw new Error('此任务有指定僚舰顺位')
  return { ...quest, rules }
}

module.exports = {
  load, lookup, questNumber, orderTokens, parseOrder, stages, validFleet, formation, practiceQuests, practiceQuest, testSelector,
  familyOf: ship => load().indexes?.ships.get(Number(ship.api_ship_id))?.familyId,
}

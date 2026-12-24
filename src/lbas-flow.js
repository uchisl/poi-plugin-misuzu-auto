'use strict'

const poi = require('./poi')
const screen = require('./lbas-screen')
const plan = require('./lbas-plan')
const { sleep } = require('./util')
const { log } = require('./log')

async function waitFor(read, match, label, ms = 9500) {
  const until = Date.now() + ms
  do {
    const state = await read()
    if (state && match(state)) return state
    await sleep(300)
  } while (Date.now() < until)
  throw new Error('陆航未确认' + label)
}

function bases(area) {
  return plan.roster(area, poi.getStore('info.airbase'), poi.getStore('info.equips') || {})
}

function checkStock(active, groups) {
  plan.moves(active, groups)
  plan.checkStock(active, groups, poi.getStore('info.airbase') || [], poi.getStore('info.equips') || {},
    require('./equipment').equippedMap())
}

function compatibleItem(x, move) {
  return plan.same(x, move.plane) && x.uid > 0 && (move.donor
    ? x.exchange && x.used && x.uid === move.donor.old.uid && x.owner === move.donor.rid
    : !x.used)
}

async function replace(move, io) {
  const { rid, slot } = move
  const { tap, select, wait, area } = io
  const panel = await select(rid)
  if (panel.bases.find(x => x.rid === rid)?.planes[slot] !== move.old.uid) throw new Error('待换中队已变化')
  await tap({ gx: 1116, gy: 378 + 90 * slot }, '选择第' + rid + '队第' + (slot + 1) + '中队')
  const picker = v => v.area === area && !v.confirm && v.picker?.rid === rid && v.picker.slot === slot
  let view = await wait(picker, '飞机列表')
  const visited = new Set()
  for (let i = 0; i < 40; i++) {
    const list = view.picker
    const key = list.category + '/' + list.page
    if (visited.has(key) || list.size !== 9) throw new Error('飞机列表翻页异常')
    visited.add(key)
    const index = list.items.findIndex(x => compatibleItem(x, move))
    if (index < 0) {
      const tab = list.tabs.findIndex((pt, n) => pt && ![...visited].some(k => k.startsWith(n + '/')))
      if (tab < 0) break
      await tap(list.tabs[tab], '飞机类别 ' + (tab + 1))
      view = await wait(v => picker(v) && v.picker.category === tab, '飞机类别')
      continue
    }
    const page = Math.floor(index / list.size) + 1
    if (list.page !== page) {
      const button = list.pages.find(x => x.page === page)?.at || (page > list.page && list.next)
      if (!button) throw new Error('没有找到飞机列表页码')
      await tap(button, '飞机列表第' + page + '页')
      view = await wait(v => picker(v) && v.picker.page !== list.page, '飞机翻页')
      continue
    }
    const item = list.items[index]
    if (!item.at) throw new Error('换机列表显示行不匹配')
    await tap(item.at, '选择飞机 #' + item.id)
    const v = await wait(x => x.confirm?.at, '配备确认')
    const c = v.confirm
    if (v.area !== area || c.slot !== slot || c.rid !== rid || c.uid !== item.uid || c.id !== item.id ||
        require('./equipment').equippedMap().has(c.uid) ||
        (move.donor && v.bases.find(x => x.rid === move.donor.rid)?.planes[move.donor.slot] !== c.uid) ||
        !v.picker?.items.some(x => x.uid === c.uid && compatibleItem(x, move)) ||
        v.bases.find(x => x.rid === rid)?.planes[slot] !== move.old.uid) {
      throw new Error('配备对象已变化，取消换机')
    }
    await tap(c.at, '确认配备 #' + item.id)
    await wait(x => x.ready && x.area === area &&
      x.bases.find(m => m.rid === rid)?.planes[slot] === item.uid, '配备结果', 18000)
    await waitFor(() => bases(area), rows => rows.find(b => b.rid === rid)?.planes[slot]?.uid === item.uid &&
      (!move.donor || rows.find(b => b.rid === move.donor.rid)?.planes[move.donor.slot]?.uid === move.old.uid), '换机回包')
    return
  }
  throw new Error('缺少可用飞机 #' + move.plane.id + '，不会拆用其他基地或舰娘的飞机')
}

async function prepare(map, config, click, current, groups) {
  const def = plan.spec(map)
  const area = def.area
  const targets = plan.targets(map, config, def)
  const wait = (match, name, ms) => waitFor(() => screen.read(), match, name, ms)
  const tap = async (point, what) => {
    if (!point || (current && !current())) throw new Error('陆航设置已变更或流程已停止')
    await click(point, '陆航：' + what)
    await sleep(1050)
  }
  const select = async rid => {
    let v = await wait(x => x.area === area && x.ready, '基地面板')
    if (!v.bases.some(x => x.rid === rid) || ![1, 2, 3].includes(rid)) throw new Error('基地未开放')
    if (v.rid !== rid) {
      await tap({ gx: 929 + 101 * (rid - 1), gy: 181 }, '切换第' + rid + '基地')
      v = await wait(x => x.area === area && x.ready && x.rid === rid, '基地编号')
    }
    return v
  }
  const roster = bases(area)
  const { chosen, active } = plan.actions(map, config, roster, def)
  const spots = poi.getStore('fcd.map')?.[map]?.spots
  for (const pair of targets.slice(0, active.length)) {
    for (const node of pair) {
      const pos = spots?.[node]
      if (!Array.isArray(pos) || !Number.isFinite(pos[0]) || !Number.isFinite(pos[1])) {
        throw new Error('poi 缺少陆航节点坐标 ' + node)
      }
    }
  }
  for (const b of chosen.filter(b => [1, 2].includes(b.action))) {
    if (b.planes.some(p => p.state === 2 || p.cond >= 2)) throw new Error('第' + b.rid + '队飞机转场中或疲劳')
    if (config.auto && b.action === 1) continue
    if (!plan.ready(b) && config.supply === false) throw new Error('第' + b.rid + '队需要补给')
    if (b.action === 1) plan.checkRange(def, b, targets[active.indexOf(b)])
  }
  if (config.auto) {
    plan.verifyGroups(groups, targets)
    checkStock(active, groups)
  }
  await require('./game-filter').screen()
  const grid = await wait(v => v.grid && v.area === area, '基地航空队入口')
  await tap(grid.grid, '打开基地航空队')
  const panel = await wait(x => x.area === area && x.ready, '海域和基地面板')
  if (panel.bases.length !== chosen.length || chosen.some(b => !panel.bases.some(x => x.rid === b.rid))) {
    throw new Error('陆航基地与当前海域不符')
  }
  if (config.auto) {
    for (let i = 0; ; i++) {
      const rows = bases(area)
      const move = plan.moves(active.map(b => rows.find(x => x.rid === b.rid)), groups)
      if (!move) break
      if (i >= 8) throw new Error('陆航换机超过次数上限')
      await replace(move, { tap, wait, select, area })
    }
  }
  for (const base of chosen) {
    const { rid, action } = base
    if (![1, 2].includes(action) && panel.bases.find(b => b.rid === rid)?.action === action) continue
    let v = await select(rid)
    const seen = new Set()
    while (v.tag !== action) {
      if (!v.action || seen.has(v.tag) || seen.size >= 5) throw new Error('第' + rid + '队无法切换札')
      seen.add(v.tag)
      await tap(v.action, '切换第' + rid + '队状态')
      v = await wait(x => x.area === area && x.ready && x.rid === rid && x.tag !== v.tag, '状态切换')
    }
    if (![1, 2].includes(action)) continue
    const live = () => bases(area).find(x => x.rid === rid)
    if (action === 1) plan.checkRange(def, live(), targets[active.findIndex(x => x.rid === rid)])
    if (!plan.ready(live())) {
      if (config.supply === false || !v.supply) throw new Error('第' + rid + '队需要补给')
      await tap(v.supply, '第' + rid + '队全补充')
      await waitFor(live, plan.ready, '满编回包', 14000)
      await wait(x => x.ready && x.rid === rid && !x.supply, '补充动画结束', 14000)
    }
  }
  await tap({ gx: 220, gy: 124 }, '关闭面板')
  await wait(v => v.grid && v.area === area, '回到海域列表')
  await waitFor(() => bases(area), rows => chosen.every(b => rows.find(x => x.rid === b.rid)?.action === b.action), '基地状态保存')
  const orders = active.map((b, i) => ({ rid: b.rid, targets: targets[i] }))
  log.info('陆航已就绪 ' + orders.map(x => '第' + x.rid + '队 ' + x.targets.join(' / ')).join('，'))
  return orders
}

function fleetScreen(map, deck) {
  return waitFor(() => screen.read(), v => v.mapId === Number(map.replace('-', '')) &&
    v.deck > 0 && (!deck || (v.deck === deck && Math.abs(v.start?.gx - 922) < 5 && v.start.gy > 640 && v.start.gy < 680)),
  '出击地图、舰队与出击按钮', 14000)
}

function targetPoint(view, spot) {
  if (!Array.isArray(spot)) throw new Error('poi 缺少陆航节点坐标')
  const matches = view.points.filter(p => p.no > 0 && Math.abs(p.gx - spot[0]) <= 5 &&
    Math.abs(p.gy - spot[1]) <= 5 && !p.covered)
  if (matches.length !== 1) throw new Error('陆航节点不可选或位置无法核对')
  return matches[0]
}

async function dispatch(map, orders, click, read = () => screen.read(screen.targeting),
  spots = poi.getStore('fcd.map')?.[map]?.spots, pause = sleep) {
  for (const { rid, targets } of orders) {
    const wait = (match, label) => waitFor(read, v => v.rid === rid && match(v), '第' + rid + '队' + label, 22000)
    await wait(v => v.points.length > 0, '投点界面')
    // The next unit is already in the scene while the launch animation still intercepts clicks.
    await pause(2300)
    let view = await wait(v => v.points.length > 0, '投点面板稳定')
    const goal = targets.map(node => targetPoint(view, spots?.[node]).no)
    if (view.selected.length > 2 || view.selected.some((n, i) => n !== goal[i])) throw new Error('陆航已有其他目标，停止投点')
    for (let i = view.selected.length; i < 2; i++) {
      const point = targetPoint(view, spots[targets[i]])
      if (point.no !== goal[i]) throw new Error('陆航目标编号变化')
      await click(point, '陆航第' + rid + '队第' + (i + 1) + '波 → ' + targets[i])
      await pause(1600)
      view = await wait(v => v.selected.length === i + 1 && v.selected.every((n, j) => n === goal[j]), '目标回读')
    }
    view = await wait(v => v.launch && v.selected.join() === goal.join(), '发进准备完成')
    await click(view.launch, '陆航第' + rid + '队发进 ' + targets.join('/'))
    await pause(1400)
  }
}

module.exports = { prepare, replace, waitFor, bases, compatibleItem, fleetScreen, targetPoint, dispatch, checkStock }

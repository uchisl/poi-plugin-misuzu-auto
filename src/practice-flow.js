'use strict'

const bridge = require('./bridge')
const poi = require('./poi')
const domain = require('./domain')
const anchors = require('./ui-anchors')
const expedition = require('./expedition-flow')
const formation = require('./formation-flow')
const sortie = require('./sortie-flow')
const questFlow = require('./quest-flow')
const questData = require('./quest-data')
const catalog = require('./quest-catalog')
const plan = require('./practice-plan')
const ui = require('./practice-ui')
const night = require('./night-screen')
const resultNext = require('./result-next')
const { settings } = require('./settings')
const { sleep } = require('./util')
const { log } = require('./log')

const PATH = {
  list: '/api_get_member/practice',
  detail: '/api_req_member/get_practice_enemyinfo',
  battle: '/api_req_practice/battle',
  midnight: '/api_req_practice/midnight_battle',
  result: '/api_req_practice/battle_result',
  port: '/api_port/port',
}
const STORAGE = 'practiceProgress'
let busy = false
let atBattle = false
let pendingStart = false
let awaitingAutoResult = false
let pendingReceipt = null

function confirmAutoStart() {
  pendingStart = false
  awaitingAutoResult = true
  atBattle = true
}

poi.onResponse(event => {
  const path = String(event.path || '')
  // A missed day packet must not orphan the night prompt or a direct result.
  // Only a start we clicked can grant ownership of an automatic practice.
  if (pendingStart && [PATH.battle, PATH.midnight, PATH.result].some(p => path.endsWith(p))) {
    confirmAutoStart()
    pendingReceipt = event
  } else if (path.endsWith(PATH.battle) && !awaitingAutoResult) {
    pendingReceipt = null
    atBattle = true
  }
  // The per-run observer is removed on timeout. Keep the receipt for this
  // automated battle until the lobby/port, even if it arrives after that.
  if (path.endsWith(PATH.result) && awaitingAutoResult && atBattle) {
    awaitingAutoResult = false
    pendingReceipt = event
    if (!busy) log.info('已收到迟到的演习战果，等待继续结算')
  }
  if (path.endsWith(PATH.port) || path.endsWith(PATH.list)) {
    awaitingAutoResult = false
    pendingReceipt = null
    atBattle = false
    pendingStart = false
  }
})

function battleOpen() {
  return atBattle || pendingStart
}

function readProgress() {
  return settings.readData(STORAGE)
}

function writeProgress(key, patch) {
  const progress = plan.progressAt(readProgress(), key)
  settings.writeData(STORAGE, { ...progress, ...patch })
}

function recordOpponents(key, ids) {
  const progress = plan.progressAt(readProgress(), key)
  const opponents = [...new Set([...progress.opponents, ...ids])]
  if (opponents.length !== progress.opponents.length) writeProgress(key, { opponents })
}

function completeWindow(key) {
  writeProgress(key, { completed: true })
  log.info('本时段演习已打完，等待北京时间 02:00 或 14:00 刷新')
}

function current(config, key) {
  const live = settings.get()
  if (!live.master || !live.practice.enabled || live.practice.mode !== config.mode || plan.windowAt().key !== key) return false
  if (config.mode === 'quest') {
    return Number(live.practice.questNo) === Number(config.questNo) &&
      live.practice.traineeIds.join(',') === config.traineeIds.join(',')
  }
  return live.practice.fixedShips.join(',') === config.fixedShips.join(',')
}

async function tap(point, label) {
  await bridge.clickGameDirect(point.gx, point.gy, { source: `演习：${label}`, jitter: 0 })
  await bridge.hoverAway().catch(() => {})
}

function observe() {
  const events = []
  const off = poi.onResponse(event => {
    const path = String(event.path || '')
    if (Object.values(PATH).some(ending => path.endsWith(ending))) events.push(event)
  })
  return { events, off }
}

function eventAfter(events, from, path) {
  return events.slice(from).find(event => String(event.path || '').endsWith(path))
}

async function waitEvent(events, from, path, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const event = eventAfter(events, from, path)
    if (event) return event
    await sleep(250)
  }
  throw new Error(`未收到演习响应 ${path}`)
}

async function waitControl(name) {
  for (let attempt = 0; attempt < 12; attempt++) {
    const frame = await anchors.grabFrame(bridge)
    const point = name === 'start' ? ui.startButton(frame) : ui.locate(frame, name)
    if (point) return point
    await sleep(350)
  }
  throw new Error(`未识别到演习界面控件 ${name}`)
}

async function openLobby(events) {
  const home = await expedition.returnToPort(3, { verifiedOnly: true })
  if (!home.ok) throw new Error('演习开始前未能确认返回母港')
  const supplied = await require('./resupply-flow').ensureSupplied(1)
  if (!supplied.ok) throw new Error(supplied.reason || '演习前补给失败')
  await anchors.click(bridge, 'port.sortie', { local: true, guardMs: 0 })
  const entry = await waitControl('entry')
  const from = events.length
  await tap(entry, '打开演习列表')
  const event = await waitEvent(events, from, PATH.list)
  await waitControl('list')
  const rows = plan.opponents(event.body)
  if (!rows) throw new Error('演习对手列表不完整，稍后重新读取')
  return rows
}

function roster(config) {
  const first = new Set(domain.deckShipIds(1))
  const unavailable = new Set([...domain.dockedShipIds(), ...formation.sailingShipIds()])
  const allowed = new Set((config.mode === 'quest' ? config.traineeIds : config.fixedShips).map(Number))
  for (const id of [2, 3, 4]) {
    for (const shipId of domain.deckShipIds(id)) {
      if (!allowed.has(shipId)) unavailable.add(shipId)
    }
  }
  const combined = Number(poi.getStore('sortie.combinedFlag'))
  if (combined > 0) throw new Error('请先解除联合舰队，再安排演习')
  return Object.values(poi.getShips() || {}).flatMap(ship => {
    if (!ship || unavailable.has(Number(ship.api_id)) || Number(ship.api_nowhp) <= 0) return []
    const master = domain.shipMaster(ship.api_ship_id)
    return master ? [{ ...ship, api_id: Number(ship.api_id), current: first.has(Number(ship.api_id)), master }] : []
  })
}

function plannedFleet(config, quest) {
  const available = roster(config)
  const ships = quest ? plan.trainingFleet(available, config.traineeIds || [], quest.rules, catalog)
    : plan.fixedFleet(config.fixedShips, available)
  return ships.map(ship => ship.api_id)
}

function questActive(no) {
  const live = questData.normalise(poi.getQuests()?.activeQuests?.[no])
  return live.no === no && live.state === questData.STATE.IN_PROGRESS && !questData.readyToCollect(no)
}

async function prepareFleet(config, quest, key) {
  const ids = plannedFleet(config, quest)
  if (!current(config, key)) throw new Error('演习设置或时段已变更')
  if (ids.join(',') !== domain.deckShipIds(1).join(',')) {
    const previous = domain.deckShipIds(1)
    const clearFirst = previous.length > ids.length ||
      ids.some((id, index) => previous.includes(id) && previous[index] !== id)
    const result = await formation.applyDeck(1, ids, { clearFirst })
    if (!result.ok || result.home?.ok === false || ids.join(',') !== domain.deckShipIds(1).join(',')) {
      throw new Error(result.reason || '演习编队后未能核对第一舰队')
    }
  }
  return ids.join(',')
}

async function syncQuest(quest, config, key, accept) {
  const result = await questFlow.syncTarget(quest.no, {
    accept, choice: quest.choice,
    skip: questData.acceptanceSkips(settings.get().quest.skipQuests).includes(quest.no),
    current: () => current(config, key),
  })
  if (!result.ok) throw new Error(result.reason)
  if (['claimed', 'manual', 'absent', 'excluded'].includes(result.action)) {
    const label = { claimed: '已领奖', manual: '已达成，请手动选择奖励', absent: '任务栏未列出该任务', excluded: '任务已设为跳过' }
    writeProgress(key, { settledQuest: quest.no })
    log.info(`演习任务 ${quest.code || quest.no} ${label[result.action]}`)
    return false
  }
  if (accept && result.action !== 'active') throw new Error('未确认演习任务接取成功')
  return result.action
}

async function finishBattle(events, from, config, detail) {
  let sentFormation = false
  let nightClicks = 0
  let nightStarted = false
  let resultClicks = 0
  let settling = false
  let deadline = Date.now() + 180000
  // Read receipts before checking the deadline: a slow capture or a suspended
  // renderer can otherwise hide a result already in the event queue.
  while (true) {
    const result = eventAfter(events, from, PATH.result)
    if (eventAfter(events, from, PATH.port) || eventAfter(events, from, PATH.list)) {
      if (result) return result
      throw new Error('演习已退出，未收到本场战果')
    }
    // Consume the start once. If it arrives after this loop times out, the
    // engine can resume here without sending another start or formation.
    if (pendingReceipt && !result) {
      pendingReceipt = null
      deadline = Date.now() + 180000
    }
    if (!result && !nightStarted && eventAfter(events, from, PATH.midnight)) {
      nightStarted = true
      deadline = Date.now() + 120000
    }
    if (result && !settling) {
      settling = true
      deadline = Date.now() + 60000
    }
    if (Date.now() >= deadline) break
    const frame = await anchors.grabFrame(bridge)
    // A response may have arrived during capture. Never act on a stale frame.
    if (!battleOpen() || (!result && pendingReceipt)) continue
    if (!settings.get().master || !settings.get().practice.enabled) throw new Error('演习已停用')
    if (result && ui.locate(frame, 'list') && !ui.locate(frame, 'fleet') && !ui.locate(frame, 'challenge')) {
      atBattle = false
      awaitingAutoResult = false
      pendingReceipt = null
      return result
    }
    // Formation is optional and its animation can delay the day packet.
    if (pendingStart && detail && !sentFormation && (await sortie.formationScreenShowing(frame)).ok) {
      if (!pendingStart) continue
      const enemy = detail.body?.api_deck?.api_ships || []
      const ships = enemy.flatMap(ship => {
        const master = domain.shipMaster(ship?.api_ship_id)
        return master ? [Number(master.api_stype)] : []
      })
      const allSubmarines = ships.length > 0 && ships.every(type => type === 13 || type === 14)
      const selected = await sortie.chooseFormation(allSubmarines ? 5 : 1, { timeoutMs: 5000 })
      if (!selected.ok && pendingStart) throw new Error(selected.reason)
      sentFormation = true
      continue
    }
    if (!result && !nightStarted && nightClicks < 3 && (await night.nightShowing(frame)).ok) {
      if (!battleOpen() || pendingReceipt || eventAfter(events, from, PATH.midnight)) continue
      if (pendingStart) {
        log.warn('未收到演习开战响应，已识别夜战选择界面')
        confirmAutoStart()
      }
      if (!awaitingAutoResult) throw new Error('未确认自动演习，停止选择夜战')
      const live = settings.get()
      if (!live.master || !live.practice.enabled) throw new Error('演习已停用')
      const enter = live.practice.nightBattle === true && config.nightBattle === true
      nightClicks++
      if (nightClicks > 1) log.warn('演习夜战选择界面仍在，重试选择')
      await tap(enter ? night.NIGHT_AT.enter : night.NIGHT_AT.decline, enter ? '夜战突入' : '不追击')
      deadline = Date.now() + 120000
      await sleep(2000)
      continue
    }
    const next = result && (ui.resultButton(frame) || (await resultNext.resultNextShowing(frame)).at)
    if (next && resultClicks < 8 && atBattle && settings.get().master && settings.get().practice.enabled) {
      resultClicks++
      await tap(next, '确认演习结算')
      await sleep(1500)
    } else {
      await sleep(600)
    }
  }
  if (pendingStart) throw new Error('未能确认演习已开始，收到响应后将继续处理')
  if (!settling) throw new Error(`演习${nightStarted ? '夜战' : nightClicks ? '追击选择后' : '昼战'}等待战果超时，收到战果后将继续结算`)
  throw new Error(`演习已收到战果，点击「次」${resultClicks} 次后未确认退出`)
}

async function fight(row, events, config, key, expectedFleet) {
  const from = events.length
  await tap(ui.opponentPoint(row.index), `查看第 ${row.index + 1} 位对手`)
  const detail = await waitEvent(events, from, PATH.detail)
  if (Number(detail.body?.api_member_id) !== row.id) throw new Error('演习对手与刚读取的列表不一致')
  await tap(await waitControl('challenge'), '打开演习舰队选择')
  await waitControl('fleet')
  let tabs = ui.fleetTabs(await anchors.grabFrame(bridge))
  if (!tabs) throw new Error('无法确认演习舰队标签')
  if (tabs.active !== 1) {
    await tap(tabs.first, '选择第一舰队')
    for (let attempt = 0; attempt < 5; attempt++) {
      await sleep(300)
      tabs = ui.fleetTabs(await anchors.grabFrame(bridge))
      if (tabs?.active === 1) break
    }
  }
  if (tabs?.active !== 1) throw new Error('未能确认第一舰队已选中')
  await waitControl('start')
  const frame = await anchors.grabFrame(bridge)
  const start = ui.startButton(frame)
  if (!current(config, key) || domain.deckShipIds(1).join(',') !== expectedFleet ||
      !start || ui.fleetTabs(frame)?.active !== 1)
    throw new Error('演习时段、设置或第一舰队已变化')
  const startFrom = events.length
  pendingStart = true
  try {
    await tap(start, '开始演习')
  } catch (error) {
    pendingStart = false
    throw error
  }
  const result = await finishBattle(events, startFrom, config, detail)
  const battle = eventAfter(events, startFrom, PATH.battle)
  if (!battle) {
    log.warn('演习已结算，缺少开战信息，下次读取对手列表核对进度')
    return false
  }
  const deck = Number(battle.postBody?.api_deck_id ?? battle.body?.api_deck_id)
  const opponent = Number(battle.postBody?.api_enemy_id ?? row.id)
  if (deck !== 1 || opponent !== row.id) throw new Error('演习结算的舰队或对手与计划不一致')
  const rank = result.body?.api_win_rank
  if (!rank) throw new Error('未读取到演习战果')
  recordOpponents(key, [row.id])
  log.info(`演习第 ${row.index + 1} 场结算 ${rank}`)
  return true
}

async function run(recovery = false) {
  if (busy) return { ok: false, reason: '演习流程已在执行' }
  const { master, practice: config } = settings.get()
  const now = Date.now()
  const { key } = plan.windowAt(now)
  if (!master || (recovery ? !config.enabled || !pendingReceipt : !plan.planDue(config, readProgress(), now))) {
    return { ok: true, action: 'skip' }
  }
  busy = true
  const { events, off } = observe()
  try {
    if (recovery) {
      // One retry for our own delayed start or result. The next normal run reads
      // opponent states from the lobby before it can start another battle.
      events.push(pendingReceipt)
      pendingReceipt = null
      await finishBattle(events, 0, config)
      return { ok: true, action: 'recovered' }
    }
    let quest
    if (config.mode === 'quest') {
      try {
        quest = catalog.practiceQuest(config.questNo)
      } catch (error) {
        writeProgress(key, { settledQuest: Number(config.questNo) })
        log.warn(`演习任务 #${config.questNo} 已跳过：${error.message}`)
        return { ok: true, action: 'settled' }
      }
    }
    let rows = await openLobby(events)
    if (!current(config, key)) return { ok: true, action: 'skip' }
    recordOpponents(key, rows.filter(row => row.state !== 0).map(row => row.id))
    const remaining = () => rows.filter(row => row.state === 0 && !plan.progressAt(readProgress(), key).opponents.includes(row.id))
    if (!remaining().length) {
      completeWindow(key)
      if (quest) await syncQuest(quest, config, key, false)
      return { ok: true, action: 'finished' }
    }
    // openLobby already supplied deck 1. Keep the verified list unless we
    // actually have to visit the quest board or change the fleet.
    let expectedFleet = domain.deckShipIds(1).join(',')
    if ((quest && !questActive(quest.no)) || plannedFleet(config, quest).join(',') !== expectedFleet) {
      const home = await expedition.returnToPort(3, { verifiedOnly: true })
      if (!home.ok) throw new Error('检查演习列表后未确认返回母港')
      if (quest && !(await syncQuest(quest, config, key, false))) return { ok: true, action: 'settled' }
      expectedFleet = await prepareFleet(config, quest, key)
      if (quest && !(await syncQuest(quest, config, key, true))) return { ok: true, action: 'settled' }
      if (!current(config, key)) return { ok: true, action: 'skip' }
      rows = await openLobby(events)
    }
    while (remaining().length && current(config, key)) {
      const verified = await fight(remaining()[0], events, config, key, expectedFleet)
      if (!verified) return { ok: true, action: 'recheck' }
      const done = !remaining().length
      if (done) completeWindow(key)
      if (!current(config, key)) return { ok: true, action: 'skip' }
      if (quest) {
        const action = await syncQuest(quest, config, key, false)
        if (!action) return { ok: true, action: 'settled' }
        if (action !== 'active' && !done) throw new Error('演习任务已不在进行中，停止后续演习')
      }
      if (done || !current(config, key)) return { ok: true, action: 'finished' }
      rows = await openLobby(events)
    }
    if (plan.windowAt().key === key && !remaining().length) {
      completeWindow(key)
    }
    return { ok: true, action: 'finished' }
  } catch (error) {
    return { ok: false, reason: error.message }
  } finally {
    off()
    try {
      if (!battleOpen() && settings.get().master) await expedition.returnToPort(3, { verifiedOnly: true }).catch(() => {})
    } finally {
      busy = false
    }
  }
}

module.exports = { run, readProgress, battleOpen, canRecover: () => !busy && atBattle && !!pendingReceipt }

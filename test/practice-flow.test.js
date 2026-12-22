'use strict'

const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const png = require('../src/vision/png')
const { settings, DEFAULTS } = require('../src/settings')
const poi = require('../src/poi')
const domain = require('../src/domain')
const bridge = require('../src/bridge')
const anchors = require('../src/ui-anchors')
const formation = require('../src/formation-flow')
const quests = require('../src/quest-flow')
const listeners = new Set()
poi.onResponse = fn => {
  listeners.add(fn)
  return () => listeners.delete(fn)
}
function emit(path, body, postBody) {
  for (const fn of listeners) fn({ path, body, postBody })
}
require('../src/util').sleep = async () => {}
const flow = require('../src/practice-flow')
const ui = require('../src/practice-ui')
const frames = {}
for (const name of ['menu', 'list', 'challenge', 'fleet']) {
  frames[name] = png.decode(fs.readFileSync(path.join(__dirname, 'fixtures', 'practice-' + name + '.png')))
}
let screen
let resultClicks = 0
let stall = false
let battleScenario = ''
let clock = 0
let nightClicks = 0
let formations = 0
const sortie = require('../src/sortie-flow')
sortie.formationScreenShowing = async () => ({ ok: battleScenario === 'slowFormation' && screen === 'waitingBattle' })
sortie.chooseFormation = async id => {
  assert.equal(id, 1)
  formations++
  clock += 5000
  emit('/api_req_practice/battle', {}, { api_deck_id: 1, api_enemy_id: 205 - remaining })
  screen = 'day'
  return { ok: true }
}
// Preserve the central glyph but replace the entire outer gear/background.
const marker = require('../src/result-next').resultNextTemplate()
frames.result = { width: 1200, height: 720, data: Buffer.alloc(1200 * 720 * 4) }
for (let y = 36; y < 80; y++) {
  const offset = (y * marker.width + 39) * 4
  marker.data.copy(frames.result.data, ((590 + y) * 1200 + 1069 + 39) * 4, offset, offset + 44 * 4)
}
assert.deepEqual(ui.resultButton(frames.result), { gx: 1130, gy: 648 })
assert.equal(ui.resultButton(frames.list), null)
let roster = [101]
let starts = 0
let lobbyVisits = 0
let activeQuests = {}
poi.getQuests = () => ({ activeQuests })
let clicks = 0
let mismatch = false
let rejected = false
let remaining = 1
const practice = { ...DEFAULTS.practice, enabled: true, mode: 'fixed', fixedShips: [101], traineeIds: [102] }
let master = false
settings.get = () => ({ ...DEFAULTS, master, practice })
poi.getStore = () => 0
poi.getShips = () => [101, 102].map(api_id => ({ api_id, api_ship_id: api_id, api_nowhp: 20 }))
domain.deckShipIds = id => id === 1 ? roster : []
domain.dockedShipIds = () => new Set()
domain.shipMaster = () => ({ api_stype: 2 })
formation.sailingShipIds = () => []
formation.applyDeck = async (deck, ids) => {
  assert.equal(deck, 1)
  roster = ids
  return { ok: true }
}
let supplyFails = false
let suppliedFleet = null
require('../src/resupply-flow').ensureSupplied = async id => {
  assert.equal(id, 1)
  assert.equal(screen, 'port')
  assert.equal(suppliedFleet, null)
  if (supplyFails) return { ok: false, reason: '演习前补给失败' }
  suppliedFleet = roster.join(',')
  return { ok: true }
}
require('../src/expedition-flow').returnToPort = async () => {
  screen = 'port'
  suppliedFleet = null
  return { ok: true }
}
anchors.grabFrame = async () => {
  if (screen === 'starting') {
    clock += battleScenario === 'timeoutStart' ? 181000 : 16000
    screen = 'waitingBattle'
    return frames.menu
  }
  if (screen === 'waitingBattle') {
    if (battleScenario === 'slowStart') {
      emit('/kcsapi/api_req_practice/battle', {}, { api_deck_id: 1, api_enemy_id: 205 - remaining })
    }
    if (battleScenario === 'resultOnly') {
      screen = 'nightEnding'
    } else {
      screen = 'day'
    }
  }
  if (screen === 'day') {
    clock += battleScenario === 'late' ? 181000 : nightClicks ? 2500 : 109000
    return frames.menu
  }
  if (screen === 'night') {
    clock += 80000
    screen = 'nightEnding'
    return frames.menu
  }
  if (screen === 'nightEnding') {
    emit('/api_req_practice/battle_result', { api_win_rank: 'S' })
    remaining--
    screen = 'result'
  }
  if (stall && screen === 'result') {
    const now = Date.now()
    Date.now = () => now + 61000
    return frames.menu
  }
  return frames[screen]
}
anchors.click = async (_, name) => {
  assert.equal(name, 'port.sortie')
  assert.equal(suppliedFleet, roster.join(','))
  suppliedFleet = null
  clicks++
  screen = 'menu'
}
bridge.hoverAway = async () => {}
bridge.clickGameDirect = async (x, y, { source }) => {
  clicks++
  if (source.includes('打开演习列表')) {
    lobbyVisits++
    screen = 'list'
    emit('/api_get_member/practice', { api_list: Array.from({ length: 5 }, (_, i) => ({
      api_enemy_id: 200 + i, api_state: i < 5 - remaining ? 1 : 0,
    })) })
  } else if (source.includes('查看第')) {
    screen = 'challenge'
    emit('/api_req_member/get_practice_enemyinfo', { api_member_id: mismatch ? 999 : 205 - remaining })
  } else if (source.includes('打开演习舰队选择')) {
    screen = 'fleet'
  } else if (source.includes('开始演习')) {
    if (rejected) throw new Error('cancelled')
    starts++
    if (['slowStart', 'slowFormation', 'missingStart', 'resultOnly', 'timeoutStart'].includes(battleScenario)) {
      screen = 'starting'
      return
    }
    emit('/api_req_practice/battle', {}, { api_deck_id: 1, api_enemy_id: 205 - remaining })
    assert(flow.battleOpen())
    if (battleScenario) {
      screen = 'day'
      return
    }
    emit('/api_req_practice/battle_result', { api_win_rank: 'S' })
    remaining--
    screen = 'result'
  } else if (source.includes('夜战突入')) {
    assert.equal(screen, 'day')
    assert.deepEqual([x, y], [768, 365])
    nightClicks++
    if (battleScenario === 'lostClick' && nightClicks === 1) return
    screen = 'night'
    if (battleScenario === 'night') emit('/kcsapi/api_req_practice/midnight_battle', {})
  } else if (source.includes('不追击')) {
    assert.equal(screen, 'day')
    assert.deepEqual([x, y], [447, 365])
    nightClicks++
    screen = 'nightEnding'
  } else if (source.includes('确认演习结算')) {
    assert.equal(screen, 'result')
    assert.deepEqual([x, y], [1130, 648])
    if (++resultClicks % 2) return
    screen = 'list'
    if (remaining) emit('/api_port/port', {})
  } else throw new Error(source)
}

async function test() {
  assert.equal((await flow.run()).action, 'skip')
  assert.equal(clicks, 0)
  master = true
  supplyFails = true
  assert.equal((await flow.run()).reason, '演习前补给失败')
  assert.equal(clicks, 0)
  supplyFails = false
  mismatch = true
  assert.match((await flow.run()).reason, /不一致/)
  assert.equal(flow.readProgress().opponents.length, 4)
  mismatch = false
  rejected = true
  assert.equal((await flow.run()).reason, 'cancelled')
  assert(!flow.battleOpen())
  assert.equal(starts, 0)
  rejected = false
  settings.writeData('practiceProgress', null)
  remaining = 5
  lobbyVisits = 0
  assert.deepEqual(await flow.run(), { ok: true, action: 'finished' })
  assert.equal(lobbyVisits, 5, 'reuse first list when the fixed fleet is ready')
  assert.equal(starts, 5)
  assert.equal(resultClicks, 10)
  assert(!flow.battleOpen())
  assert(flow.readProgress().completed)
  const before = clicks
  assert.equal((await flow.run()).action, 'skip')
  practice.mode = 'quest'
  assert.equal((await flow.run()).action, 'skip')
  assert.equal(clicks, before)

  settings.writeData('practiceProgress', null)
  remaining = 3
  lobbyVisits = 0
  const sequence = []
  quests.syncTarget = async (no, { accept }) => {
    assert.equal(no, practice.questNo)
    sequence.push(accept)
    return { ok: true, action: accept ? 'active' : remaining === 3 ? 'available' : 'claimed' }
  }
  assert.deepEqual(await flow.run(), { ok: true, action: 'settled' })
  assert.deepEqual(sequence, [false, true, false])
  assert.equal(lobbyVisits, 2, 'reopen after changing fleet and accepting quest')
  assert.equal(roster[0], 102)
  const trainingRoster = roster.slice()
  assert.equal(starts, 6)
  assert.equal((await flow.run()).action, 'skip')
  assert(!flow.readProgress().completed)
  settings.writeData('practiceProgress', null)
  remaining = 0
  assert.equal((await flow.run()).action, 'finished')
  assert.equal(sequence.length, 4)
  assert.equal(starts, 6)
  assert(flow.readProgress().completed)
  settings.writeData('practiceProgress', null)
  practice.mode = 'fixed'
  stall = true
  remaining = 1
  const realNow = Date.now
  try {
    assert.match((await flow.run()).reason, /点击「次」0 次/)
  } finally {
    Date.now = realNow
    stall = false
  }
  assert(flow.canRecover())
  assert.equal((await flow.run(true)).action, 'recovered')
  assert.equal(starts, 7)
  assert(!flow.battleOpen())
  assert(!flow.canRecover())
  assert.equal((await flow.run(true)).action, 'skip')
  emit('/api_req_practice/battle', {})
  emit('/api_req_practice/battle_result', {})
  assert(!flow.canRecover(), 'manual practice must not trigger automatic recovery')
  emit('/api_port/port', {})
  settings.writeData('practiceProgress', null)
  practice.mode = 'quest'
  roster = trainingRoster
  remaining = 1
  lobbyVisits = 0
  sequence.length = 0
  activeQuests = { [practice.questNo]: { detail: { api_no: practice.questNo, api_state: 2 } } }
  assert.equal((await flow.run()).action, 'settled')
  assert.equal(lobbyVisits, 1, 'reuse first list for an active quest with the planned fleet')
  assert.deepEqual(sequence, [false], 'only check the quest board after battle')
  assert.equal(starts, 8)
  practice.mode = 'fixed'
  practice.nightBattle = true
  const night = require('../src/night-screen')
  const detect = night.nightShowing
  try {
    night.nightShowing = async () => {
      if (screen === 'day' && battleScenario === 'staleNight') {
        emit('/api_port/port', {})
        return { ok: true }
      }
      return { ok: screen === 'day' && battleScenario !== 'late' }
    }
    Date.now = () => clock
    for (battleScenario of [
      'night', 'nightWithoutPacket', 'late', 'slowStart', 'slowFormation',
      'missingStart', 'resultOnly', 'timeoutStart', 'lostClick', 'staleNight',
    ]) {
      clock = 12 * 3600000
      nightClicks = 0
      formations = 0
      practice.nightBattle = battleScenario !== 'missingStart'
      settings.writeData('practiceProgress', null)
      remaining = 1
      const beforeStarts = starts
      const result = await flow.run()
      if (battleScenario === 'late') {
        assert.match(result.reason, /昼战等待战果超时/)
        assert(!flow.canRecover())
        screen = 'result'
        remaining--
        emit('/kcsapi/api_req_practice/battle_result', { api_win_rank: 'A' })
        assert(flow.canRecover(), 'late receipt belongs to the timed-out automatic battle')
        assert.equal((await flow.run(true)).action, 'recovered')
      } else if (battleScenario === 'staleNight') {
        assert.match(result.reason, /演习已退出/)
        assert.equal(nightClicks, 0)
      } else if (battleScenario === 'timeoutStart') {
        assert.match(result.reason, /未能确认演习已开始/)
        assert(!flow.canRecover())
        screen = 'day'
        emit('/kcsapi/api_req_practice/battle', {}, { api_deck_id: 1, api_enemy_id: 204 })
        assert(flow.canRecover())
        assert.equal((await flow.run(true)).action, 'recovered')
        assert.equal(nightClicks, 1)
      } else if (['missingStart', 'resultOnly'].includes(battleScenario)) {
        assert.equal(result.action, 'recheck', result.reason)
        assert.equal(nightClicks, battleScenario === 'missingStart' ? 1 : 0)
        assert(!flow.readProgress().opponents.includes(204), 'never infer opponent credit from the prompt')
        assert.equal((await flow.run()).action, 'finished')
      } else {
        assert.equal(result.action, 'finished', result.reason)
        assert.equal(nightClicks, battleScenario === 'lostClick' ? 2 : 1)
      }
      assert.equal(starts, beforeStarts + 1)
      assert.equal(formations, battleScenario === 'slowFormation' ? 1 : 0)
      assert(!flow.battleOpen())
      assert(!flow.canRecover())
    }
  } finally {
    Date.now = realNow
    night.nightShowing = detect
  }
  console.log('Practice flow checks passed')
}
test().catch(error => { console.error(error); process.exitCode = 1 })

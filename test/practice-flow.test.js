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
const frames = {}
for (const name of ['menu', 'list', 'challenge', 'fleet']) {
  frames[name] = png.decode(fs.readFileSync(path.join(__dirname, 'fixtures', 'practice-' + name + '.png')))
}
let screen
let roster = [101]
let starts = 0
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
require('../src/resupply-flow').ensureSupplied = async () => ({ ok: true })
require('../src/expedition-flow').returnToPort = async () => ({ ok: true })
anchors.grabFrame = async () => frames[screen]
anchors.click = async () => { clicks++; screen = 'menu' }
bridge.hoverAway = async () => {}
bridge.clickGameDirect = async (x, y, { source }) => {
  clicks++
  if (source.includes('打开演习列表')) {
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
    emit('/api_req_practice/battle', {}, { api_deck_id: 1, api_enemy_id: 205 - remaining })
    assert(flow.battleOpen())
    emit('/api_req_practice/battle_result', { api_win_rank: 'S' })
    remaining--
    screen = 'list'
    if (remaining) emit('/api_port/port', {})
  } else throw new Error(source)
}

async function test() {
  assert.equal((await flow.run()).action, 'skip')
  assert.equal(clicks, 0)
  master = true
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
  assert.deepEqual(await flow.run(), { ok: true, action: 'finished' })
  assert.equal(starts, 5)
  assert(!flow.battleOpen())
  assert(flow.readProgress().completed)
  const before = clicks
  assert.equal((await flow.run()).action, 'skip')
  practice.mode = 'quest'
  assert.equal((await flow.run()).action, 'skip')
  assert.equal(clicks, before)

  settings.writeData('practiceProgress', null)
  remaining = 3
  const sequence = []
  quests.syncTarget = async (no, { accept }) => {
    assert.equal(no, practice.questNo)
    sequence.push(accept)
    return { ok: true, action: accept ? 'active' : remaining === 3 ? 'available' : 'claimed' }
  }
  assert.deepEqual(await flow.run(), { ok: true, action: 'settled' })
  assert.deepEqual(sequence, [false, true, false])
  assert.equal(roster[0], 102)
  assert.equal(starts, 6)
  assert.equal((await flow.run()).action, 'skip')
  assert(!flow.readProgress().completed)
  settings.writeData('practiceProgress', null)
  remaining = 0
  assert.equal((await flow.run()).action, 'finished')
  assert.equal(sequence.length, 4)
  assert.equal(starts, 6)
  assert(flow.readProgress().completed)
  console.log('Practice flow checks passed')
}
test().catch(error => { console.error(error); process.exitCode = 1 })

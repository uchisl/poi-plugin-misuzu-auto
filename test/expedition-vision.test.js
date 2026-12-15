'use strict'

const assert = require('assert')
const fs = require('fs')
const path = require('path')
const png = require('../src/vision/png')
const vision = require('../src/expedition-vision')
const anchors = require('../src/ui-anchors')

function fixture(name) {
  return png.decode(fs.readFileSync(path.join(__dirname, 'fixtures', `expedition-${name}.png`)))
}

const list = fixture('list')
const detail = fixture('detail')
const fleet = fixture('fleet')
const rows = vision.scanList(list)
assert.deepStrictEqual(rows.map(row => row.number), ['01', '02', '03', '04', '05', '06', '07', '08'])
assert(vision.controlVisible(list, 'expedition.next'))
for (const gx of Object.values(vision.sectorX)) assert(vision.controlVisible(list, `expedition.sector${gx}`))
assert.strictEqual(vision.scanList(fleet), null)

const otherPage = vision.scanList(fixture('lettered'))
for (const code of ['23', '37', '38', 'B1']) assert(vision.findRow(otherPage, code))
assert.strictEqual(vision.findRow(rows, 'D3'), null)
assert.strictEqual(vision.findRow([...rows, rows[1]], '02'), null)

const target = vision.findRow(rows, '02')
assert(vision.confirmsSelection(detail, target))
assert(!vision.confirmsSelection(detail, vision.findRow(rows, '01')))
assert(!vision.confirmsSelection(detail, { ...target, title: rows[3].title }))
assert(!vision.confirmsSelection(list, target))
assert(vision.confirmsFleetScreen(fleet, detail))
assert(!vision.confirmsFleetScreen(fleet, list))
assert.strictEqual(vision.selectedFleet(fleet), 2)
assert.strictEqual(vision.selectedFleet(detail), null)
assert(vision.canStart(fleet), 'the orange start button is enabled')

const west = fixture('30-list')
const selected30 = fixture('30-detail')
const selected29 = fixture('30-wrong')
const busyFleet = fixture('30-busy-fleet')
const readyFleet = fixture('30-fleet')
const mission30 = vision.findRow(vision.scanList(west), '30')
assert(vision.confirmsSelection(selected30, mission30))
assert(!vision.confirmsSelection(selected29, mission30), 'next row, similar name')

// A single changed pixel must not defeat the highlighted row check. A wrong
// title must still be refused even when the target row remains highlighted.
const pixel = 4 * (mission30.gy * selected30.width + 482)
selected30.data[pixel + 1] = selected30.data[pixel]
assert(vision.confirmsSelection(selected30, mission30), 'the highlight is read across the row')
const badTitle = { ...selected30, data: Buffer.from(selected30.data) }
for (let y = 200; y < 229; y++) {
  const offset = 4 * (y * selected29.width + 857)
  selected29.data.copy(badTitle.data, offset, offset, offset + 337 * 4)
}
assert.strictEqual(vision.selectionIssue(badTitle, mission30), '列表名称与详情标题无法匹配')

assert(vision.confirmsFleetScreen(busyFleet, selected30), 'a busy default fleet still shows fleet selection')
assert.strictEqual(vision.selectedFleet(busyFleet), 2)
assert(!vision.canStart(busyFleet), 'the disabled grey button must never be clicked')
assert(vision.confirmsFleetScreen(readyFleet, selected30))
assert(!vision.confirmsFleetScreen(readyFleet, selected29), 'the shared first five characters are insufficient')
assert.strictEqual(vision.selectedFleet(readyFleet), 4)
assert(vision.canStart(readyFleet), 'the normal blue start button is enabled')

assert.deepStrictEqual(vision.missionSpec({ api_disp_no: 'D3', api_maparea_id: 4, api_name: '西方海域' }),
  { number: 'D3', area: 4, name: '西方海域' })
assert.strictEqual(vision.missionSpec({ api_disp_no: 'S1', api_maparea_id: 53, api_name: '前衛支援任務' }), null)
for (const name of ['port.sortie', 'expedition.entry', 'expedition.decide', 'expedition.start']) {
  assert(anchors.ready(name), `${name} works without a saved calibration`)
}
assert(!anchors.calibrationOrder([2, 37]).some(item => /^expedition\.(mission|area|start)/.test(item.name)))
console.log('Expedition recognition checks passed')

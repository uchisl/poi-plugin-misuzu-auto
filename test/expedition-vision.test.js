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

assert.deepStrictEqual(vision.missionSpec({ api_disp_no: 'D3', api_maparea_id: 4, api_name: '西方海域' }),
  { number: 'D3', area: 4, name: '西方海域' })
assert.strictEqual(vision.missionSpec({ api_disp_no: 'S1', api_maparea_id: 53, api_name: '前衛支援任務' }), null)
for (const name of ['port.sortie', 'expedition.entry', 'expedition.decide', 'expedition.start']) {
  assert(anchors.ready(name), `${name} works without a saved calibration`)
}
assert(!anchors.calibrationOrder([2, 37]).some(item => /^expedition\.(mission|area|start)/.test(item.name)))
console.log('Expedition recognition checks passed')

'use strict'

/**
 * 拉烟 on the formation screen.
 *
 * Normal sorties turn it on per node in the 逐点设置 table.  The two special sorties force it:
 * 2-4 刷资材 always smokes, 2-1 刷喷火 never does, regardless of what the normal plan says.  The press
 * must land before the formation button, because choosing a formation closes the screen.
 */

const assert = require('assert')
const fs = require('fs')
const path = require('path')

const plan = require('../src/sortie-plan')
const sortieUi = require('../src/sortie-ui')
const farmFlow = require('../src/farm-flow')
const presets = require('../src/sortie-presets')

const SRC = path.join(__dirname, '..', 'src')
function read(file) {
  return fs.readFileSync(path.join(SRC, file), 'utf8')
}

let passed = 0
function test(name, fn) {
  fn()
  passed += 1
  console.log(`  ok  ${name}`)
}

console.log('拉烟坐标')
test('the button is the measured (645,520) on the 1200x720 game screen', () => {
  assert.deepStrictEqual(sortieUi.SORTIE_UI.smoke, { gx: 645, gy: 520 })
  assert.deepStrictEqual(sortieUi.formationPoint(4), { gx: 773, gy: 515 }, 'formation 4 is a separate point')
})

console.log('拉烟判定')
test('a normal sortie reads the per-node tick', () => {
  const options = { nodes: [{ smoke: true }, { smoke: false }] }
  assert.strictEqual(plan.smokeForNode(options, 1), true)
  assert.strictEqual(plan.smokeForNode(options, 2), false)
  assert.strictEqual(plan.smokeForNode(options, 3), false, 'unconfigured nodes stay smoke-free')
  assert.strictEqual(plan.smokeForNode({}, 1), false)
})

test('an explicit override wins over the saved node plan', () => {
  const nodes = [{ smoke: true }, { smoke: false }]
  assert.strictEqual(plan.smokeForNode({ nodes, smoke: false }, 1), false, '2-1 keeps its old behaviour')
  assert.strictEqual(plan.smokeForNode({ nodes, smoke: true }, 2), true, '2-4 always smokes')
})

console.log('流程接线')
test('拉烟 is pressed before the formation, on the same screen', () => {
  const sf = read('sortie-flow.js')
  const at = sf.indexOf("if (next.state === 'formation')")
  const body = sf.slice(at, sf.indexOf('const settled = await settleBattle', at))
  assert.match(body, /smokeForNode\(options, nodeNumber\)/, 'the node decides')
  const smokeAt = body.indexOf('await useSmoke()')
  const formationAt = body.indexOf("await tap({ gx: spot.gx, gy: spot.gy }")
  assert.ok(smokeAt > 0 && formationAt > smokeAt, 'smoke first, formation second')
  assert.match(sf, /async function useSmoke\(\)/, 'the click helper exists')
  const helper = sf.slice(sf.indexOf('async function useSmoke()'), sf.indexOf('/**', sf.indexOf('async function useSmoke()') + 10))
  assert.match(helper, /SORTIE_UI\.smoke/, 'it uses the measured point')
})

test('the two farm maps force smoke independently of the normal plan', () => {
  assert.strictEqual(farmFlow.FARM_MAPS.spray.smoke, false, '2-1 unchanged')
  assert.strictEqual(farmFlow.FARM_MAPS.material.smoke, true, '2-4 always smokes')
  const ff = read('farm-flow.js')
  assert.match(ff, /smoke: target\.smoke/, 'the override reaches runSortie')
  assert.match(ff, /smoke: input\.smoke === true/, 'custom maps default to no smoke')
})

console.log('设置与界面')
test('nodes default to no smoke, and the panel exposes a switch', () => {
  const settings = read('settings.js')
  const at = settings.indexOf('nodes: [')
  const body = settings.slice(at, at + 600)
  assert.strictEqual((body.match(/smoke: false/g) || []).length, 6, 'six nodes, all off')
  const panel = read('ui/panel.js')
  assert.match(panel, /smoke: entry\.smoke === true/, 'the saved plan is normalised')
  assert.match(panel, /setNode\(index, \{ smoke: value \}\)/, 'the switch writes back to the node')
  assert.ok(panel.includes("'拉烟')"), 'the table has a 拉烟 column')
})

test('the preset summary mentions which nodes smoke', () => {
  const summary = presets.describe({
    world: 2,
    mapIndex: 0,
    fleet: 1,
    formation: 1,
    moraleMin: 49,
    nodes: [{ smoke: true }, { smoke: false }, { smoke: true }],
  })
  assert.match(summary, /拉烟1\/3/)
})

console.log(`\n${passed} tests passed`)

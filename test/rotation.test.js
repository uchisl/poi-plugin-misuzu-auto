const assert = require('assert')
const fs = require('fs')
const path = require('path')

const SRC = path.join(__dirname, '..', 'src')
const rotation = require('../src/fleet-rotation')

let passed = 0
function test(name, fn) {
  fn()
  passed += 1
  console.log(`  ok  ${name}`)
}

console.log('舰队轮换')

test('an empty list means "only the configured fleet"', () => {
  // everyone who has not asked for rotation keeps exactly the old behaviour
  assert.deepStrictEqual(rotation.rotationOrder({ fleet: 3, fleets: [] }), [3])
  assert.deepStrictEqual(rotation.rotationOrder({ fleet: 2 }), [2])
  assert.deepStrictEqual(rotation.rotationOrder({}), [1], 'and a missing setting means fleet 1')
})

test('the list is the order the player wrote', () => {
  assert.deepStrictEqual(rotation.rotationOrder({ fleets: [2, 1, 3] }), [2, 1, 3])
})

test('duplicates and nonsense are dropped', () => {
  assert.deepStrictEqual(rotation.rotationOrder({ fleets: [1, 1, 2] }), [1, 2])
  assert.deepStrictEqual(rotation.rotationOrder({ fleets: [0, 5, 2, 'x'] }), [2], 'only fleets 1..4')
})

test('a preset is matched by fleet id', () => {
  const cfg = { fleetPresets: { 1: '主力', 2: '备用' } }
  assert.strictEqual(rotation.presetFor(cfg, 1), '主力')
  assert.strictEqual(rotation.presetFor(cfg, 2), '备用')
  assert.strictEqual(rotation.presetFor(cfg, 3), null, 'a fleet without one sails as it is')
  assert.strictEqual(rotation.presetFor({}, 1), null)
})

test('repair happens before the morale judgement', () => {
  // the player's stated order: a bucket is spent first, and only then is the fleet judged
  const src = fs.readFileSync(path.join(SRC, 'fleet-rotation.js'), 'utf8')
  const at = src.indexOf('async function checkFleet')
  const body = src.slice(at, src.indexOf('async function pickFleet', at))
  const repairAt = body.indexOf('preflight.beforeSortie')
  const moraleAt = body.indexOf('fleetShips(deckId)')
  assert.ok(repairAt > 0, 'it repairs')
  assert.ok(moraleAt > 0, 'and reads morale')
  assert.ok(repairAt < moraleAt, 'repair comes first')
})

test('the bucket choice is passed through to the repair', () => {
  const src = fs.readFileSync(path.join(SRC, 'fleet-rotation.js'), 'utf8')
  const at = src.indexOf('async function checkFleet')
  const body = src.slice(at, at + 900)
  assert.match(body, /useBucket: options\.useBucket/, 'the setting reaches preflight')
})

test('fleets are tried in order and the first able one wins', () => {
  const src = fs.readFileSync(path.join(SRC, 'fleet-rotation.js'), 'utf8')
  const at = src.indexOf('async function pickFleet')
  const body = src.slice(at)
  assert.match(body, /for \(const deckId of order\)/, 'it walks the order')
  assert.match(body, /if \(check\.ok\)/, 'and stops at the first that passes')
  assert.match(body, /tried\.push/, 'recording why the others were refused')
})

test('a fleet is rebuilt from its preset before it is judged', () => {
  // a rotation fleet that lost ships has to be whole again before the check means anything
  const src = fs.readFileSync(path.join(SRC, 'fleet-rotation.js'), 'utf8')
  const at = src.indexOf('async function pickFleet')
  const body = src.slice(at, at + 1400)
  const composeAt = body.indexOf('applyDeck')
  const checkAt = body.indexOf('checkFleet')
  assert.ok(composeAt > 0, 'it composes')
  assert.ok(checkAt > 0, 'and checks')
  assert.ok(composeAt < checkAt, 'composition first')
})

test('the sortie flow uses rotation when the list has more than one fleet', () => {
  const src = fs.readFileSync(path.join(SRC, 'sortie-flow.js'), 'utf8')
  assert.match(src, /const rotation = require\('\.\/fleet-rotation'\)/)
  assert.match(src, /rotationOn = rotation\.rotationOrder\(sortieCfg\)\.length > 1/)
  assert.match(src, /deckId = picked\.deckId/, 'the chosen fleet replaces the configured one')
})

test('the settings carry both new keys', () => {
  const settings = fs.readFileSync(path.join(SRC, 'settings.js'), 'utf8')
  assert.match(settings, /fleets: \[\]/, 'rotation list defaults to empty')
  assert.match(settings, /fleetPresets: \{\}/, 'and so does the preset map')
})

console.log(`\n${passed} tests passed`)

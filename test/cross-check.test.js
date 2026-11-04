'use strict'

/**
 * 進撃 之后的交叉验证.
 *
 * The battle arithmetic decides whether the guard can see a damaged ship, and it has been wrong
 * once already: a real packet left 足柄改 at 15/55 (27%) when the fleet was at 4/55 (7%), and the
 * run pressed 進撃 with a ship one hit from sinking.
 *
 * So two independent readings are compared after 進撃 — the arithmetic and poi's own store — and
 * either one saying 大破 turns the fleet around.  Retreating is the whole response: a 大破 found
 * here is not an error, it just means this run is over, and coming home is what the fleet does.
 */

const assert = require('assert')
const fs = require('fs')
const path = require('path')

const SRC = path.join(__dirname, '..', 'src')
const sortieSrc = fs.readFileSync(path.join(SRC, 'sortie-flow.js'), 'utf8')

let passed = 0
function test(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`  ok  ${name}`)
  } catch (err) {
    console.error(`FAIL  ${name}`)
    throw err
  }
}

console.log('two readings after 進撃')

test('poi own snapshot is read separately from the battle arithmetic', () => {
  assert.match(sortieSrc, /function poiFleetShips\(/, 'there is an independent reader')
  const at = sortieSrc.indexOf('function poiFleetShips(')
  const end = sortieSrc.indexOf('\n}', at)
  const body = sortieSrc.slice(at, end > at ? end : at + 600)
  assert.match(body, /api_nowhp/, 'it reads the server value')
  assert.ok(!/lastBattle/.test(body), 'and never the computed one')
})

test('both readings are built and both go through the guard', () => {
  const from = sortieSrc.indexOf('const truth = poiFleetShips')
  assert.ok(from > 0, 'the poi reader is called')
  const block = sortieSrc.slice(from, from + 900)
  assert.match(block, /poiFleetShips\(deckId\)/, 'the poi reader feeds it')
  assert.match(block, /findTaiha/, 'and both go through the guard')
})

console.log('what a 大破 does')

test('either reading sends the fleet home', () => {
  const at = sortieSrc.indexOf('!computedCheck.ok ||')
  assert.ok(at > 0, 'both readings are consulted in one condition')
  const body = sortieSrc.slice(at, at + 900)
  assert.match(body, /SORTIE_UI\.retreat/, 'it presses 撤退')
  assert.match(body, /portIsShowing/, 'and waits until the port is back')
  assert.match(body, /action: 'retreat'/, 'reporting a retreat, not a failure')
})

test('it does not stop the whole plugin for this', () => {
  // a 大破 here just ends the run; emergencyStop is for a state we cannot reason about
  const at = sortieSrc.indexOf('!computedCheck.ok ||')
  const body = sortieSrc.slice(at, at + 900)
  assert.ok(!/emergencyStop/.test(body), 'no emergency stop')
  assert.ok(!/action: 'abort'/.test(body), 'and no abort')
  assert.strictEqual(body.includes('ok: false'), false, 'the run ended cleanly')
})

test('it says which reading found it', () => {
  const at = sortieSrc.indexOf('!computedCheck.ok ||')
  const body = sortieSrc.slice(at, at + 900)
  assert.match(body, /战斗数据/, 'the arithmetic case is named')
  assert.match(body, /'poi'/, 'and so is the poi case')
})

console.log(`\n${passed} tests passed`)

'use strict'

/**
 * 進撃 之后的交叉验证.
 *
 * The battle arithmetic decides whether the guard can see a damaged ship, and it has been wrong
 * once already: a real packet left 足柄改 at 15/55 (27%) when the fleet was at 4/55 (7%), and the
 * run pressed 進撃 with a ship one hit from sinking.
 *
 * So two independent readings are compared right after 進撃 — the arithmetic and poi's own store —
 * and either one saying 大破 ends the run.  There is only one way to end it: reload the game.
 * By then 進撃 has been pressed and the fleet is on the next node, so there is no 撤退 button to
 * press; tapping a retreat coordinate at a compass or a formation screen does nothing, and a tap
 * that follows could land on 進撃, which is how a ship sinks.  Reloading is the only route home
 * that does not touch the client.
 */

const assert = require('assert')
const fs = require('fs')
const path = require('path')

const SRC = path.join(__dirname, '..', 'src')
const sortieSrc = fs.readFileSync(path.join(SRC, 'sortie-flow.js'), 'utf8')
const engineSrc = fs.readFileSync(path.join(SRC, 'engine.js'), 'utf8')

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

/** The block that runs after 進撃 and before the compass handling. */
function afterAdvance() {
  const from = sortieSrc.indexOf('const computed = fleetShips(deckId)')
  assert.ok(from > 0, 'the post-進撃 check exists')
  const to = sortieSrc.indexOf('options.farmStop', from)
  return sortieSrc.slice(from, to > from ? to : from + 2500)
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
  const block = afterAdvance()
  assert.match(block, /poiFleetShips\(deckId\)/, 'the poi reader feeds it')
  assert.match(block, /findTaiha/, 'and both go through the guard')
})

console.log('what a 大破 does')

test('it reloads the game instead of pressing anything', () => {
  const block = afterAdvance()
  assert.match(block, /action: 'reload'/, 'the run ends by reloading')
  assert.match(block, /ok: true/, 'and that is a clean ending, not a failure')
})

test('it never presses 撤退 or 進撃 after the fact', () => {
  // this is the whole point: there is no 撤退 button on the node the fleet just moved to, and a
  // stray tap on 進撃 is how a 大破 ship sinks
  const block = afterAdvance()
  assert.ok(!/SORTIE_UI\.retreat/.test(block), 'no retreat press')
  assert.ok(!/SORTIE_UI\.advance/.test(block), 'no second advance press')
  assert.ok(!/tapUntil/.test(block), 'no blind tapping at whatever is on screen')
})

test('it does not stop the whole plugin either', () => {
  const block = afterAdvance()
  assert.ok(!/emergencyStop/.test(block), 'no emergency stop')
  assert.ok(!/action: 'abort'/.test(block), 'no abort')
})

test('the log explains why a reload and not a retreat', () => {
  const block = afterAdvance()
  assert.match(block, /无法撤退/, 'it says the fleet is already on the next node')
  assert.match(block, /重新载入游戏/, 'and that reloading is what happens')
})

test('it says which reading found it', () => {
  const block = afterAdvance()
  assert.match(block, /战斗数据/, 'the arithmetic case is named')
  assert.match(block, /'poi'/, 'and so is the poi case')
})

console.log('the engine finishes the reload')

test('a reload result reloads the game and logs back in', () => {
  assert.match(engineSrc, /result\.action === 'reload'/, 'the engine notices the outcome')
  const at = engineSrc.indexOf("result.action === 'reload'")
  const body = engineSrc.slice(at, at + 1200)
  assert.match(body, /forgetSession/, 'the old session is dropped first')
  assert.match(body, /reloadGame/, 'the page is reloaded')
  assert.match(body, /clickGameStart/, 'and the game is entered again')
})

console.log(`\n${passed} tests passed`)

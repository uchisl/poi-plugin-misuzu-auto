'use strict'

/**
 * 進撃 之后的交叉验证.
 *
 * The battle arithmetic decides whether the guard can see a damaged ship, and it has been wrong
 * once already: a real packet left 足柄改 at 15/55 (27%) when the fleet was at 4/55 (7%), and the
 * run pressed 進撃 with a ship one hit from sinking.
 *
 * So two independent readings are compared after 進撃 — the arithmetic and poi's own store — and
 * either one reporting 大破 stops the run.  The player's rule for the poi-side case is specific:
 * do not touch the formation screen, reload the game instead.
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

console.log('two readings after 進撃')

test('poi own snapshot is read separately from the battle arithmetic', () => {
  assert.match(sortieSrc, /function poiFleetShips\(/, 'there is an independent reader')
  // and it must not consult lastBattle, which is the arithmetic
  const at = sortieSrc.indexOf('function poiFleetShips(')
  assert.ok(at > 0, 'the reader exists')
  // just the body: from the declaration to its closing brace
  const end = sortieSrc.indexOf('\n}', at)
  const body = sortieSrc.slice(at, end > at ? end : at + 600)
  assert.match(body, /api_nowhp/, 'it reads the server value')
  assert.ok(!/lastBattle/.test(body), 'and never the computed one')
})

test('both readings send the same ships through the guard', () => {
  const computedAt = sortieSrc.indexOf('const computedCheck')
  const truthAt = sortieSrc.indexOf('const truthCheck')
  assert.ok(computedAt > 0, 'the computed reading is checked')
  assert.ok(truthAt > 0, 'the poi reading is checked')
  // both readings are built just above the checks, and both go through the guard
  const from = sortieSrc.indexOf('const truth = poiFleetShips')
  assert.ok(from > 0, 'the poi reader is called')
  const block = sortieSrc.slice(from, Math.max(computedAt, truthAt) + 700)
  assert.match(block, /poiFleetShips\(deckId\)/, 'the poi reader feeds it')
  assert.match(block, /findTaiha/, 'and both go through the guard')
})

console.log('what a 大破 does')

test('the poi reading recalls the fleet by reloading, not by pressing on', () => {
  const at = sortieSrc.indexOf('!truthCheck.ok')
  assert.ok(at > 0, 'the poi reading is acted on')
  const body = sortieSrc.slice(at, at + 700)
  assert.match(body, /action: 'reload'/, 'it reports a reload')
  assert.ok(!/formationScreenShowing|formations\[/.test(body), 'and never touches the formation screen')
  assert.match(body, /不点阵型/, 'the log line says so')
})

test('the arithmetic reading stops everything', () => {
  // if our own numbers are wrong, nothing else they decided can be trusted
  const at = sortieSrc.indexOf('!computedCheck.ok')
  assert.ok(at > 0)
  const body = sortieSrc.slice(at, at + 500)
  assert.match(body, /emergencyStop/, 'it stops the plugin')
  assert.match(body, /action: 'abort'/, 'and reports an abort')
})

test('the poi reading is consulted first, so a disagreement reloads rather than aborts', () => {
  const truthAt = sortieSrc.indexOf('!truthCheck.ok')
  const computedAt = sortieSrc.indexOf('!computedCheck.ok')
  assert.ok(truthAt > 0 && computedAt > 0)
  assert.ok(truthAt < computedAt, 'the gentler outcome is decided first')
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

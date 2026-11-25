'use strict'

/**
 * Regressions in the engine's flow-driven task accounting.
 *
 * Every task now runs as an anchor-driven flow.  Two bugs used to live here:
 *
 *   1. `sortieRuns` was only bumped in the (now removed) recorded-macro branch, so flow sorties
 *      never advanced the counter — the panel always showed 0 and the "次数上限" limit never fired.
 *   2. A wanted drop ends the run inside `sortie-flow` (`action: 'drop'`), but the engine never
 *      acted on that result, so the next tick proposed another sortie and farming continued.
 *
 * It also guards that record-and-replay is gone for good: no runner/macro branch survived the
 * removal.  `engine` pulls in poi/electron and cannot be instantiated in node, so these check the
 * source directly — the same approach `cross-check.test.js` uses.
 */

const assert = require('assert')
const fs = require('fs')
const path = require('path')

const SRC = path.join(__dirname, '..', 'src')
const engineSrc = fs.readFileSync(path.join(SRC, 'engine.js'), 'utf8')
const tasksSrc = fs.readFileSync(path.join(SRC, 'tasks.js'), 'utf8')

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

/** The flow branch's success path, from the result check to the notify that publishes it. */
function flowSuccessPath() {
  const from = engineSrc.indexOf('if (!result.ok) throw new Error(result.reason')
  assert.ok(from >= 0, 'found the flow success path')
  const to = engineSrc.indexOf('this.notify()', from)
  assert.ok(to > from, 'found the notify that closes the flow success path')
  return engineSrc.slice(from, to)
}

test('the flow success path sits inside the flow branch', () => {
  const flowAt = engineSrc.indexOf('if (proposal.flow) {')
  const successAt = engineSrc.indexOf('if (!result.ok) throw new Error(result.reason')
  assert.ok(flowAt >= 0, 'found the flow branch')
  assert.ok(successAt > flowAt, 'success path is in the flow branch')
})

test('record-and-replay is fully removed', () => {
  for (const src of [engineSrc, tasksSrc]) {
    assert.doesNotMatch(src, /proposal\.macro/, 'no macro proposal dispatch')
    assert.doesNotMatch(src, /require\(['"]\.\/runner['"]\)/, 'no runner import')
  }
  assert.doesNotMatch(engineSrc, /runner\.run|runningMacro/, 'no runner calls or status')
})

test('flow-driven sorties increment sortieRuns', () => {
  assert.match(flowSuccessPath(), /this\.counters\.sortieRuns \+= 1/)
})

test('flow success also accounts sparkle and farm runs', () => {
  const body = flowSuccessPath()
  assert.match(body, /this\.counters\.sparkleRuns \+= Number\(result\.runs\)/)
  assert.match(body, /this\.counters\.farmCycles \+= Number\(result\.cycles\)/)
  assert.match(body, /this\.counters\.materialCycles \+= Number\(result\.cycles\)/)
  assert.match(engineSrc, /materialCycles: 0/, 'the material counter starts at zero')
})

test('a wanted drop switches sortie automation off', () => {
  const body = flowSuccessPath()
  assert.match(body, /result\.action === 'drop'/)
  assert.match(body, /enabled:\s*false/)
})

test('a reached run budget switches sortie and both special sorties off', () => {
  const body = flowSuccessPath()
  assert.match(body, /disableIfFinished\('sortie', this\.counters\.sortieRuns/)
  assert.match(body, /disableIfFinished\(\s*'farm',\s*this\.counters\.farmCycles/)
  assert.match(body, /disableIfFinished\(\s*'farmMaterials',\s*this\.counters\.materialCycles/)
  assert.match(body, /liveCfg\.sortie\.runs/)
  assert.match(body, /liveCfg\.farm\.maxCycles/)
  assert.match(body, /liveCfg\.farmMaterials\.maxCycles/)

  const helperAt = engineSrc.indexOf('disableIfFinished(taskId, done, wanted, label)')
  assert.ok(helperAt > 0, 'one shared helper closes a finished task')
  const helper = engineSrc.slice(helperAt, engineSrc.indexOf('Log what one sparkle run achieved', helperAt))
  assert.match(helper, /wanted > 0/, 'an unlimited budget keeps running')
  assert.match(helper, /done < wanted/, 'and an unfinished budget keeps running')
  assert.match(helper, /\[taskId\]: \{ \.\.\.current\[taskId\], enabled: false \}/, 'it clears the right switch')
})

test('the sortie task reads the run limit from the counter the engine bumps', () => {
  assert.match(tasksSrc, /ctx\.counters\.sortieRuns >= runs/)
  assert.match(tasksSrc, /counters\.sortieRuns \+ 1/)
})

console.log(`\n${passed} tests passed`)

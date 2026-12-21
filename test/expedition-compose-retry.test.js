'use strict'

/**
 * A failed expedition auto-compose must be retried instead of blocking the deck forever.
 *
 * `composeWarned` is added when the compose proposal is returned (tasks.js), before the flow runs.
 * Measured on the live client: 遠征 21 was assigned to fleet 4, the auto-compose placed 4 of its 5
 * ships and then failed, the fleet stayed at 4 ships / 2 drum carriers (the mission needs 5 ships
 * CL+4DD and 3 drum carriers), and from then on `expedition-dispatch` skipped the deck without
 * even a warning — the key was in both `warned` and `composeWarned` for the rest of the session.
 *
 * The engine now clears the guard on failure (after the normal error backoff) up to three tries.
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

/** The catch block of runProposalInner, where flow failures are handled. */
function catchBlock() {
  const fn = engineSrc.indexOf('async runProposalInner(')
  assert.ok(fn >= 0, 'found runProposalInner')
  const from = engineSrc.indexOf('} catch (err) {', fn)
  assert.ok(from > fn, 'found the engine catch block')
  const to = engineSrc.indexOf('} finally {', from)
  assert.ok(to > from, 'found the end of the catch block')
  return engineSrc.slice(from, to)
}

test('a failed expedition-compose clears the compose guard for the next try', () => {
  const body = catchBlock()
  assert.match(body, /proposal\.taskId === 'expedition-compose'/, 'only compose failures are retried')
  assert.match(body, /this\.composeWarned\.delete\(key\)/, 'the deck is allowed to propose the compose again')
  assert.match(body, /this\.warned\.delete\(key\)/, 'and the requirement warning is shown again')
})

test('compose retries are capped so an inapplicable plan cannot loop', () => {
  const body = catchBlock()
  assert.match(body, /this\.composeTries\.get\(key\) \|\| 0\) \+ 1/, 'failures are counted per deck:mission')
  assert.match(body, /tries <= 3/, 'only the first attempts are retried')
  assert.match(body, /已暂停自动编成/, 'giving up is logged')
})

test('a successful compose resets the retry count', () => {
  const from = engineSrc.indexOf("if (!result.ok) throw new Error(result.reason")
  const counters = engineSrc.indexOf('this.counters.sortieRuns += 1', from)
  assert.ok(from >= 0 && counters > from, 'found the flow success path')
  const to = engineSrc.indexOf('this.lastRun = { taskId: proposal.taskId, label: proposal.label, at: Date.now(), ok: true }', counters)
  assert.ok(to > counters, 'found the end of the success accounting')
  const body = engineSrc.slice(from, to)
  assert.match(body, /proposal\.taskId === 'expedition-compose'/, 'success path knows the compose task')
  assert.match(body, /this\.composeTries\.delete\(/, 'and clears its failure count')
})

test('the task still proposes compose only once until the engine clears the guard', () => {
  const at = tasksSrc.indexOf("id: 'expedition-dispatch'")
  assert.ok(at >= 0)
  const body = tasksSrc.slice(at, at + 6000)
  assert.match(body, /cfg\.autoCompose && !ctx\.composeWarned\?\.has\(key\)/, 'proposes compose while the guard is clear')
  assert.match(body, /ctx\.composeWarned\.add\(key\)/, 'sets the guard when proposing')
})

console.log(`\n${passed} tests passed`)

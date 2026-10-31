'use strict'

/**
 * Checks for the night-battle decision reaching the code that needs it.
 *
 * The 追撃しない / 夜戦突入 prompt appears between the `battle` packet and `battleresult`, so the
 * answer has to be decided during the wait — and that wait needs to know which node it is on and
 * what the caller wants.  Two separate wiring faults kept it from ever running:
 *
 *   - `settleBattle` referred to `options.policy` without accepting an `options` parameter, so the
 *     wait threw `options is not defined`.  On a real run this surfaced as the sparkling session
 *     stalling on the night prompt and then trying to restore the composition while the fight was
 *     still on screen.
 *   - The sparkling flow called `runSortie` with no policy at all, so even once the plumbing worked
 *     the answer would have been "no policy, do not fight" rather than the night battle it wants.
 *
 * These are structural checks on the call chain, plus the decision itself.
 */

const assert = require('assert')
const fs = require('fs')
const path = require('path')

let passed = 0
function test(name, body) {
  body()
  passed += 1
  console.log(`  ok  ${name}`)
}

const SRC = path.join(__dirname, '..', 'src')
const sortie = fs.readFileSync(path.join(SRC, 'sortie-flow.js'), 'utf8')
const sparkle = fs.readFileSync(path.join(SRC, 'sparkle-flow.js'), 'utf8')

/** The body of one async function, up to the next top-level `async function`. */
function bodyOf(source, name) {
  const at = source.indexOf(`async function ${name}`)
  if (at < 0) return ''
  const rest = source.slice(at)
  const next = rest.indexOf('\nasync function ', 10)
  return next > 0 ? rest.slice(0, next) : rest
}

console.log('settleBattle accepts what it uses')

test('it takes an options parameter', () => {
  // the bug: the body read options.policy while the signature was `settleBattle(deckId)`
  const signature = sortie.slice(sortie.indexOf('async function settleBattle'))
  assert.match(signature.slice(0, 120), /async function settleBattle\(deckId, options = \{\}\)/)
})

test('every options field it reads is one the caller passes', () => {
  const body = bodyOf(sortie, 'settleBattle')
  const read = [...new Set([...body.matchAll(/options\.(\w+)/g)].map(m => m[1]))]
  assert.ok(read.length > 0, 'it reads something')
  // the object is handed straight to playNode, so what matters is that the call site supplies the
  // field.  Read the whole call, not a fixed window: a comment added above it used to push the field
  // out of range and fail this test while the code was correct.
  const at = sortie.indexOf('const battle = await playNode')
  const callText = sortie.slice(at, sortie.indexOf('})', at) + 2)
  for (const field of read) {
    assert.match(callText, new RegExp(`${field}\\s*[:,]`), `playNode is given \`${field}\`, which settleBattle reads`)
  }
})

test('playNode hands its own options through untouched', () => {
  const body = bodyOf(sortie, 'playNode')
  assert.match(body, /settleBattle\(deckId, options\)/, 'the object is forwarded, not rebuilt')
})

console.log('the chain from the caller')

test('runSortie forwards the policy to playNode', () => {
  const at = sortie.indexOf('const battle = await playNode')
  // the whole call expression, so a comment above it cannot push a field out of a fixed window
  const call = sortie.slice(at, sortie.indexOf('})', at) + 2)
  // resolved values, not the raw options: the flow now falls back to the settings when a caller omits
  // the plan, and that resolution is exactly what makes the night setting survive every path in
  assert.match(call, /policy: runPolicy/, 'policy reaches playNode')
  assert.match(call, /nodes: runNodes/, 'and so does the per-node plan')
  assert.match(call, /^\s*node,$/m, 'along with the node number')
})

test('a caller that forgets the plan gets the configured one, not "no night"', () => {
  // Measured: the engine's path dropped `nodes` and `policy`, so every engine-driven run declined the
  // night battle with 未设置夜战策略 on a map whose nodes were all ticked.  The setting worked; it just
  // never arrived.  Defaulting to the settings is what stops that class of bug.
  assert.match(sortie, /const runNodes = options\.nodes \|\| sortieCfg\.nodes/)
  assert.match(sortie, /const runPolicy = options\.policy \|\| 'perNode'/)
})

test("the engine's dispatch carries the whole plan", () => {
  // it used to hand over only fleetId/mapIndex/formationId/runsWanted/minCond
  const engine = fs.readFileSync(path.join(SRC, 'engine.js'), 'utf8')
  const at = engine.indexOf("flow.type === 'sortie'")
  const call = engine.slice(at, engine.indexOf('})', at) + 2)
  for (const field of ['world', 'nodes', 'policy', 'nodeBudget', 'condFloor']) {
    assert.match(call, new RegExp(`${field}: flow\.${field}`), `the dispatch carries ${field}`)
  }
})

test('sparkling asks for the night battle', () => {
  // a second fight is a second S rank and a second shot at MVP; without a policy the answer would
  // be "unset, decline", which is the opposite of what grinding wants
  const call = sparkle.slice(sparkle.indexOf('await sortieFlow.runSortie'))
  const end = call.indexOf('})')
  const block = end > 0 ? call.slice(0, end) : call.slice(0, 900)
  assert.match(block, /policy: 'sparkle'/, 'it names the sparkling policy')
})

console.log('the decision')

// `decideNightFight` is pure; load it without poi
const plan = require(path.join(SRC, 'sortie-plan.js'))

test('the sparkling policy fights, on any node', () => {
  for (const node of [1, 2, 3, 6]) {
    assert.strictEqual(plan.decideNightFight({ policy: 'sparkle', node }).action, 'night', `node ${node}`)
  }
})

test('a 大破 does not veto the night battle', () => {
  // The night is part of the engagement already under way, so staying in it cannot sink a fleet that
  // declining would have saved.  What 大破 forbids is *advancing* — see the guard tests in
  // `sortie.test.js`, where that rule is absolute.
  assert.strictEqual(plan.decideNightFight({ policy: 'sparkle', node: 2, taiha: true }).action, 'night')
  // and a per-node tick is still what decides on a normal map
  const nodes = [{ night: true }]
  assert.strictEqual(plan.decideNightFight({ policy: 'perNode', nodes, node: 1, taiha: true }).action, 'night')
})

test('no policy means no night battle', () => {
  // this is what the sparkling flow used to hit; it must never silently take one
  const verdict = plan.decideNightFight({ node: 2 })
  assert.strictEqual(verdict.action, 'noNight')
  assert.match(verdict.reason, /未设置夜战策略/)
})

test('the per-node plan is honoured node by node', () => {
  const nodes = [false, true, false].map(night => ({ formation: 1, night }))
  const got = [1, 2, 3].map(node => plan.decideNightFight({ policy: 'perNode', nodes, node }).action)
  assert.deepStrictEqual(got, ['noNight', 'night', 'noNight'])
})

console.log('the prompt is recognised before it is answered')

const nightSource = fs.readFileSync(path.join(SRC, 'night-screen.js'), 'utf8')

test('both buttons must match, so a half-drawn screen is not answered', () => {
  assert.match(nightSource, /ok: declineHits\.length > 0 && enterHits\.length > 0/)
})

test('decline is the left button and enter the right', () => {
  // the two are 321 px apart; a swapped pair sends the fleet into the wrong one
  assert.match(nightSource, /decline: \{ gx: 447, gy: 365 \}/)
  assert.match(nightSource, /enter: \{ gx: 768, gy: 365 \}/)
})

test('the wait is generous enough for an event-map battle', () => {
  // a battle can run for minutes; timing out early abandons a fight that is still going
  assert.match(sortie, /const NIGHT_WAIT_MS = 180000/, 'three minutes')
})

console.log('the plan reaches the decision')

test('playNode hands the per-node plan to decideNightFight', () => {
  // Measured: the log said 没有第 4 点的设置 on a run whose fourth node was ticked.  decideNightFight
  // reads `policy.nodes || options.nodes`; `policy` arrives as the string 'perNode', which normalises
  // to `{ mode: 'perNode' }` with no nodes on it — so without `options.nodes` the plan was always
  // empty and every node was declined whatever the player had ticked.
  const at = sortie.indexOf('sortiePlan.decideNightFight')
  assert.ok(at > 0, 'the call exists')
  const call = sortie.slice(at, sortie.indexOf('})', at) + 2)
  assert.match(call, /nodes:\s*options\.nodes/, 'the plan travels with the call')
  assert.match(call, /node:\s*Number\(options\.node\)/, 'and so does the node number')
})

test('the decision follows a per-node plan once it arrives', () => {
  const nodes = [
    { formation: 1, night: false },
    { formation: 1, night: false },
    { formation: 1, night: true },
    { formation: 1, night: false },
  ]
  const plan = require('../src/sortie-plan')
  assert.strictEqual(plan.decideNightFight({ policy: 'perNode', nodes, node: 3 }).action, 'night')
  assert.strictEqual(plan.decideNightFight({ policy: 'perNode', nodes, node: 1 }).action, 'noNight')
})

test('a missing plan is reported as missing, not as unchecked', () => {
  // the two messages mean different things to whoever reads the log: one is a configuration bug, the
  // other is the player's choice
  const plan = require('../src/sortie-plan')
  const missing = plan.decideNightFight({ policy: 'perNode', node: 4 })
  assert.match(missing.reason, /没有第 4 点的设置/)
  const unchecked = plan.decideNightFight({ policy: 'perNode', nodes: [{ night: false }], node: 1 })
  assert.match(unchecked.reason, /未勾选/)
})
console.log(`\n${passed} tests passed`)

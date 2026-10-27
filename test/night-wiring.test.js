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
  const caller = sortie.slice(sortie.indexOf('const settled = await settleBattle'))
  for (const field of read) {
    // the caller hands the whole object over, so what matters is that playNode was given the field
    const playNodeCall = sortie.slice(sortie.indexOf('const battle = await playNode'))
    assert.match(
      playNodeCall.slice(0, 300),
      new RegExp(`${field}\\s*[:,]`),
      `playNode is given \`${field}\`, which settleBattle reads`,
    )
  }
})

test('playNode hands its own options through untouched', () => {
  const body = bodyOf(sortie, 'playNode')
  assert.match(body, /settleBattle\(deckId, options\)/, 'the object is forwarded, not rebuilt')
})

console.log('the chain from the caller')

test('runSortie forwards the policy to playNode', () => {
  const call = sortie.slice(sortie.indexOf('const battle = await playNode'))
  assert.match(call.slice(0, 300), /policy: options\.policy/, 'policy reaches playNode')
  assert.match(call.slice(0, 300), /nodes: options\.nodes/, 'and so does the per-node plan')
  assert.match(call.slice(0, 300), /^\s*node,$/m, 'along with the node number')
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

test('a 大破 still refuses, whatever the policy', () => {
  assert.strictEqual(plan.decideNightFight({ policy: 'sparkle', node: 2, taiha: true }).action, 'noNight')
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

console.log(`\n${passed} tests passed`)

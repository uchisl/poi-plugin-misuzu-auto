'use strict'

/**
 * Checks for the pre-sortie resupply.
 *
 * What matters here is the decision — "does this fleet need topping up" — and the coordinates,
 * because a wrong coordinate on the supply screen spends real fuel and ammunition.  The clicks
 * themselves are verified live against `api_req_member/charge`; these tests cover the parts that
 * can be checked without a running client.
 */

const assert = require('assert')
const path = require('path')
const fs = require('fs')

let passed = 0
function test(name, body) {
  body()
  passed += 1
  console.log(`  ok  ${name}`)
}

// `resupply-flow` pulls in `sortie-flow`, which reads poi state at load time.  Stub the parts it
// touches so the module can be loaded in a plain node process.
const stub = require.cache
function stubModule(id, exports) {
  stub[require.resolve(id)] = { id, filename: require.resolve(id), loaded: true, exports }
}

console.log('coordinates')

const source = fs.readFileSync(
  path.join(__dirname, '..', 'src', 'resupply-flow.js'),
  'utf8',
)

test('the port entry and the way back are both measured points', () => {
  // pressing a guessed coordinate here spends resources, so the numbers are pinned
  assert.match(source, /portEntry: \{ gx: 118, gy: 338 \}/, '母港「補給」')
  assert.match(source, /portBack: \{ gx: 107, gy: 386 \}/, '补给页「母港」')
})

test('the apply button is its own point', () => {
  assert.match(source, /apply: \{ gx: 180, gy: 180 \}/)
})

test('there is a tab per fleet, left to right', () => {
  const tabs = [...source.matchAll(/(\d): \{ gx: (\d+), gy: 180 \}/g)].map(m => ({ deck: Number(m[1]), gx: Number(m[2]) }))
  assert.deepStrictEqual(tabs.map(t => t.deck), [1, 2, 3, 4], 'four fleets')
  assert.deepStrictEqual(tabs.map(t => t.gx), [225, 270, 310, 355], 'in reading order')
  // evenly spaced, which is what makes a neighbouring tab a plausible mistake if one were guessed
  for (let i = 1; i < tabs.length; i += 1) {
    const gap = tabs[i].gx - tabs[i - 1].gx
    assert.ok(gap > 20 && gap < 60, `gap ${gap} between fleets ${i} and ${i + 1}`)
  }
})

console.log('success criterion')

test('success is a charge response, not a picture of a button', () => {
  // The screen looks the same whether or not the transfer happened; the API call is the only
  // thing that says it did.
  assert.match(source, /CHARGE_PATHS = \['api_req_hokyu\/charge'/, 'the charge path is listed (補給 = hokyu)')
  assert.match(source, /charged = false/, 'a missing reply is a failure')
  assert.match(source, /没有收到 charge/, 'and it is reported as one')
})

test('a failed charge still leaves the client on the port', () => {
  // otherwise the next attempt starts from the supply screen and presses the wrong things
  const failBlock = source.slice(source.indexOf('if (!charged)'), source.indexOf('const after = needsSupply'))
  assert.match(failBlock, /portBack/, 'it navigates back before returning')
})

test('a missed 補給 press is retried a few times before failing', () => {
  // Measured at 19:27: 補給 pressed, no charge for 15 s, and the sortie aborted as 补给失败.
  // A missed tab/button press should be re-tried (re-select fleet + press 補給) instead of
  // immediately aborting the sortie.
  assert.match(source, /const SUPPLY_ATTEMPTS = 3/)
  const loopStart = source.indexOf('for (let attempt = 1; attempt <= SUPPLY_ATTEMPTS && !charged; attempt += 1)')
  assert.ok(loopStart > 0, 'the charge wait sits in a retry loop')
  const loopEnd = source.indexOf('if (!charged)', loopStart)
  const body = source.slice(loopStart, loopEnd)
  assert.match(body, /await press\(tab,/, 're-selects the fleet tab on every try')
  assert.match(body, /waitForCharge\(\)/, 'waits for charge on every try')
  assert.match(body, /await press\(SUPPLY_UI\.apply,/, 'presses 補給 on every try')
  assert.match(body, /重试第/, 'logs the retry')
})

console.log('when to resupply')

// The decision itself is pure: rebuild it from the source so the test does not need poi loaded.
const needsSupply = (function extract() {
  const fnStart = source.indexOf('function needsSupply(deckId)')
  const fnEnd = source.indexOf('/** Wait for the charge reply')
  const body = source.slice(fnStart, fnEnd)
  // replace the domain lookup with an injectable
  const rewritten = body
    .replace('function needsSupply(deckId) {', 'return function needsSupply(deckId, fleet) {')
    .replace('const fleet = domain.fleetStats(Number(deckId)) || {}', 'const stats = fleet || {}')
    .replace(/const fuelRatio = Number\.isFinite\(fleet\.fuelRatio\) \? fleet\.fuelRatio : 1/, 'const fuelRatio = Number.isFinite(stats.fuelRatio) ? stats.fuelRatio : 1')
    .replace(/const ammoRatio = Number\.isFinite\(fleet\.ammoRatio\) \? fleet\.ammoRatio : 1/, 'const ammoRatio = Number.isFinite(stats.ammoRatio) ? stats.ammoRatio : 1')
  // eslint-disable-next-line no-new-func
  return new Function(rewritten)()
})()

test('a full fleet is left alone', () => {
  const out = needsSupply(1, { fuelRatio: 1, ammoRatio: 1 })
  assert.strictEqual(out.needs, false)
})

test('anything short of full counts', () => {
  // 94% fuel is a fleet that will run dry mid-map; 95% is not special, so both are flagged
  assert.strictEqual(needsSupply(1, { fuelRatio: 0.94, ammoRatio: 1 }).needs, true)
  assert.strictEqual(needsSupply(1, { fuelRatio: 1, ammoRatio: 0.94 }).needs, true)
  assert.strictEqual(needsSupply(1, { fuelRatio: 0.999, ammoRatio: 1 }).needs, true)
})

test('an unreadable fleet is not assumed to need fuel', () => {
  // refusing to sortie because the numbers could not be read would be worse than sortingie short
  const out = needsSupply(1, {})
  assert.strictEqual(out.needs, false)
  assert.strictEqual(out.fuelRatio, 1)
  assert.strictEqual(out.ammoRatio, 1)
})

console.log('the switch')

test('the resupply can be turned off', () => {
  // a player managing fuel by hand should not have it spent for them
  const sortie = fs.readFileSync(path.join(__dirname, '..', 'src', 'sortie-flow.js'), 'utf8')
  assert.match(sortie, /autoResupply = \(live\.sortie \|\| \{\}\)\.autoResupply !== false/)
  assert.match(sortie, /action: 'skipped'/, 'and skipping still reports ok, so the sortie goes ahead')
})

test('it runs before the sortie begins, not after', () => {
  const sortie = fs.readFileSync(path.join(__dirname, '..', 'src', 'sortie-flow.js'), 'utf8')
  const supplyAt = sortie.indexOf('ensureSupplied(deckId')
  const beginAt = sortie.indexOf('const begun = await beginSortie')
  assert.ok(supplyAt > 0 && beginAt > 0 && supplyAt < beginAt, 'supply first, then leave port')
})

test('a failed resupply stops the sortie', () => {
  const sortie = fs.readFileSync(path.join(__dirname, '..', 'src', 'sortie-flow.js'), 'utf8')
  assert.match(sortie, /补给失败/, 'the reason reaches the caller')
  assert.match(sortie, /nodes: 0/, 'and no node is reported as fought')
})

test('the engine waits while a resupply is running', () => {
  // two flows pressing buttons at once is what corrupted a composition before
  const engine = fs.readFileSync(path.join(__dirname, '..', 'src', 'engine.js'), 'utf8')
  assert.match(engine, /\['补给', resupplyFlow\]/, 'resupply is in the busy list')
})

console.log(`\n${passed} tests passed`)

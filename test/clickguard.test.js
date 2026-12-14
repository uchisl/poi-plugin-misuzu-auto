'use strict'

/**
 * Click-guard tests.
 *
 * The failure this locks down: pressing 出撃 twice closes the submenu that the
 * first press opened, so the flow drops back to the port and every later step
 * lands on the wrong screen.  A per-anchor guard makes the repeat impossible no
 * matter which layer asks for it.
 *
 * Runs inside poi (needs @electron/remote for the anchor store), so it skips
 * gracefully when required from plain node.
 */

const assert = require('assert')

// ui-anchors only touches @electron/remote when an anchor is actually used, so a
// bare require() succeeds even under plain node (a stub remote resolves fine).
// What actually decides whether a click can work is whether the anchor store has
// a calibrated coordinate for the anchor under test.
let anchors = null
try {
  anchors = require('../src/ui-anchors')
  const calibrated = anchors.load() || {}
  if (!calibrated['port.sortie']) anchors = null
} catch (_) {
  anchors = null
}

let passed = 0
const cases = []
function test(name, fn) {
  cases.push({ name, fn })
}
async function runCase({ name, fn }) {
  try {
    await fn()
    passed += 1
    console.log(`  ok  ${name}`)
  } catch (err) {
    console.error(`FAIL  ${name}`)
    throw err
  }
}

if (!anchors) {
  console.log('  skip: ui-anchors needs @electron/remote (run inside poi)')
  console.log('\n0 tests passed')
  process.exit(0)
}

/** A fake bridge that records clicks instead of touching the game. */
function fakeBridge() {
  const clicks = []
  return {
    clicks,
    hoverAway: async () => {},
    getGameWebContents: () => null,
    gameViewportSize: async () => ({ width: 800, height: 480 }),
    clickGameDirect: async (x, y) => {
      clicks.push({ x, y })
      return { x, y }
    },
  }
}

console.log('click guard')
test('the first click goes through when verification is skipped', async () => {
  const bridge = fakeBridge()
  await anchors.click(bridge, 'port.sortie', { verify: false, guardMs: 3000, force: true })
  assert.strictEqual(bridge.clicks.length, 1)
})

test('an immediate second click on the same anchor is refused', async () => {
  const bridge = fakeBridge()
  const name = 'expedition.entry'
  await anchors.click(bridge, name, { verify: false, guardMs: 3000, force: true })
  let refused = false
  try {
    await anchors.click(bridge, name, { verify: false, guardMs: 3000 })
  } catch (err) {
    refused = /拒绝重复点击/.test(err.message)
  }
  assert.strictEqual(refused, true, 'second click should be refused')
  assert.strictEqual(bridge.clicks.length, 1, 'only one click may reach the game')
})

test('force bypasses the guard for deliberate re-clicks', async () => {
  const bridge = fakeBridge()
  const name = 'expedition.decide'
  await anchors.click(bridge, name, { verify: false, guardMs: 3000, force: true })
  await anchors.click(bridge, name, { verify: false, guardMs: 3000, force: true })
  assert.strictEqual(bridge.clicks.length, 2)
})

test('different anchors do not block each other', async () => {
  const bridge = fakeBridge()
  await anchors.click(bridge, 'expedition.fleet2', { verify: false, guardMs: 3000, force: true })
  await anchors.click(bridge, 'expedition.fleet3', { verify: false, guardMs: 3000, force: true })
  assert.strictEqual(bridge.clicks.length, 2)
})

test('an uncalibrated anchor is reported clearly', async () => {
  const bridge = fakeBridge()
  let message = ''
  try {
    await anchors.click(bridge, '不存在的锚点', { verify: false })
  } catch (err) {
    message = err.message
  }
  assert.match(message, /锚点未校准/)
})

async function run() {
  for (const entry of cases) await runCase(entry)
  console.log(`\n${passed} tests passed`)
}
run().catch(err => { console.error(err); process.exitCode = 1 })

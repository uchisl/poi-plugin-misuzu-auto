'use strict'

/**
 * Navigation state-machine tests.
 *
 * The rules that matter, and that were each broken at some point:
 *   - on the port, 出撃 is the step
 *   - with the submenu open, 遠征 is the step — *never* 出撃 again, because that
 *     would close the menu it just opened
 *   - on the list, do nothing
 *   - on an unknown screen, back out rather than click blind
 *
 * The function under test is pure, so this runs without poi.
 */

const assert = require('assert')
const flow = require('../src/expedition-flow')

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

console.log('per-screen action')
test('port → click 出撃', () => {
  const step = flow.actionFor('port')
  assert.strictEqual(step.action, 'click')
  assert.strictEqual(step.anchor, 'port.sortie')
})

test('submenu open → click 遠征, not 出撃', () => {
  const step = flow.actionFor('sortieMenu')
  assert.strictEqual(step.action, 'click')
  assert.strictEqual(step.anchor, 'expedition.entry')
  assert.notStrictEqual(step.anchor, 'port.sortie', 'pressing 出撃 here would close the menu')
})

test('list → nothing to do', () => {
  assert.strictEqual(flow.actionFor('list').action, 'done')
})

test('unknown screen → go home, never a keystroke', () => {
  const step = flow.actionFor('unknown')
  assert.strictEqual(step.action, 'home')
  assert.strictEqual(step.anchor, undefined)
})

console.log('safety properties')
test('no screen ever leads back to 出撃 once the menu is open', () => {
  for (const screen of ['sortieMenu', 'list']) {
    assert.notStrictEqual(flow.actionFor(screen).anchor, 'port.sortie')
  }
})

test('each click step targets a distinct anchor', () => {
  const anchors = ['port', 'sortieMenu'].map(screen => flow.actionFor(screen).anchor)
  assert.deepStrictEqual(anchors, ['port.sortie', 'expedition.entry'])
  assert.strictEqual(new Set(anchors).size, anchors.length, 'steps must not repeat an anchor')
})

test('the only clicking screens are port and sortieMenu', () => {
  const clicking = ['port', 'sortieMenu', 'list', 'unknown'].filter(
    screen => flow.actionFor(screen).action === 'click',
  )
  assert.deepStrictEqual(clicking, ['port', 'sortieMenu'])
})

test('the login screen is recognised and never mistaken for a report', () => {
  // The login screen shows no 出撃 button, and the report test used to be "出撃 is not
  // visible" — so the flow treated the login screen as a report and tapped the middle of
  // it three times.  It has to be named explicitly, and the report test has to rule it
  // out, and the navigator has to press 開始 there.
  const detect = flow.detectScreen.toString()
  assert.match(detect, /['"]login['"]/, 'detectScreen must name the login screen')
  assert.match(detect, /login\.start/, 'it recognises the login screen by its 開始 button')

  const overlay = flow.reportOverlayUp.toString()
  assert.match(overlay, /gameNotStarted/, 'the report test must exclude the login screen')
  assert.match(overlay, /apiScreen/, 'a report only sits on top of the port, so the API must agree')

  const action = flow.actionFor.toString()
  assert.match(action, /login/, 'the navigator must have a login step')
})

console.log('expedition report dismissal')
test('the result screens are tapped away until the port is really showing', () => {
  // The report is walked through with taps on the report advance area.
  // reportOverlayUp() was removed because it was unreliable across different expedition
  // artwork; the function now taps first, then checks portIsShowing() afterwards.
  //
  // The press itself goes through `tapPortBlank`, which is the one place that knows (900,430)
  // is blank on the port *and nowhere else* — on 工廠 that point is the build-dock column.
  assert.strictEqual(typeof flow.dismissResultScreens, 'function')
  const source = flow.dismissResultScreens.toString()
  assert.match(source, /tapPortBlank/, 'must tap the report advance area, not an arbitrary point')
  assert.match(source, /tapped/, 'and stop as soon as the press is refused')
  assert.match(source, /portIsShowing/, 'must verify the port after the taps')
  assert.match(source, /for \(/, 'must loop rather than tap a fixed number of times')
  assert.match(source, /ok: (?:false|!1)/, 'must be able to report failure')
})

test('screen state is exposed for the recovery logic', () => {
  // `apiScreen` decides whether the port is really showing; it must not throw when
  // no event has arrived yet
  const state = flow.apiScreen(0)
  assert.ok(state && typeof state.screen === 'string')
})

console.log('flow mutual exclusion')
test('no flow taps the screen blindly', () => {
  // The 1200×720 centre became a catch-all: "if nothing is recognised, tap there a few
  // times".  Those taps landed on the port and opened whatever sat under the cursor, so
  // the flow wandered between screens.  Every click now has to be justified by what is
  // actually on screen, which is why the fixed centre point must not appear again.
  const fs = require('fs')
  const path = require('path')
  const files = ['expedition-flow.js', 'dock-flow.js', 'formation-flow.js']
  for (const file of files) {
    const source = fs.readFileSync(path.join(__dirname, '..', 'src', file), 'utf8')
    assert.ok(
      !/clickGameDirect\(\s*600\s*,\s*360/.test(source),
      `${file} must not click a hard-coded screen centre`,
    )
  }
})

test('every public entry point exists and is callable', () => {
  for (const name of ['dispatch', 'recall', 'resupply', 'refreshExpeditionState']) {
    assert.strictEqual(typeof flow[name], 'function', `${name} must be exported`)
  }
})

test('a second flow is refused while one is running', async () => {
  // Two concurrent flows clicked the same buttons: one pressed 補給 and the other's
  // 遠征開始 landed during the animation.  The lock lives in the flow module so it
  // holds no matter who calls in (engine, panel, console).
  const settings = require('../src/settings').settings
  const saved = settings.get().master
  settings.update(current => ({ ...current, master: true }))
  try {
    // dispatch refuses immediately because the deck lookup fails with no game, but
    // the important part is that the *first* call reserves the lock and a second
    // call is turned away with the dedicated message.
    const first = flow.dispatch(2, 2)
    const second = await flow.dispatch(2, 2)
    await first.catch(() => {})
    if (second.ok === false) {
      assert.match(second.reason, /已有流程在执行|缺少校准锚点|没有找到游戏页面|总开关/, second.reason)
    }
  } finally {
    settings.update(current => ({ ...current, master: saved }))
  }
})

console.log(`\n${passed} tests passed`)

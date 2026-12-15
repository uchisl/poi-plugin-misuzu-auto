'use strict'

/**
 * Checks that every navigation ends where the next step expects.
 *
 * Composing a fleet leaves the client on the 編成 screen.  Everything that runs next — 補給 for a
 * pre-sortie top-up, 出撃 for a sortie, 遠征開始 for a dispatch — presses *port* coordinates, so a
 * composition that does not actually get home turns every following press into a no-op.  That
 * failure is hard to read from the log because the no-op is silent: the run dies later, blaming the
 * supply.
 *
 * Measured once: the second composition of a sparkling session pressed 母港 once, reported success at
 * 1.4 s, and then 補給 at (118,338) produced no charge — the port was still sliding in.  The client's
 * own `api_port/port` had not arrived until 2.1 s.
 *
 * These tests pin the parts that make that audible and impossible.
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
const read = name => fs.readFileSync(path.join(SRC, name), 'utf8')
const flow = require('../src/expedition-flow')

const formation = read('formation-flow.js')
const sparkle = read('sparkle-flow.js')
const expedition = read('expedition-flow.js')
const resupply = read('resupply-flow.js')
const sortie = read('sortie-flow.js')

/** The body of one async function, up to the next top-level declaration. */
function bodyOf(source, name) {
  const at = source.indexOf(`async function ${name}`)
  if (at < 0) return ''
  const rest = source.slice(at)
  const next = rest.indexOf('\nasync function ', 10)
  return next > 0 ? rest.slice(0, next) : rest
}

console.log('a composition reports whether it got home')

test('applyDeck returns the navigation outcome', () => {
  // it used to end with `returnToPort().catch(() => {})` and an unconditional success, so a
  // composition that could not get home looked exactly like one that did
  const body = bodyOf(formation, 'applyDeck')
  assert.match(body, /const home = await require\('\.\/expedition-flow'\)/, 'the result is captured')
  assert.match(body, /return \{ ok: true, placed, home \}/, 'and handed to the caller')
  assert.doesNotMatch(body, /returnToPort\(\)\.catch\(\(\) => \{\}\)\s*\n\s*return \{ ok: true, placed \}/,
    'no longer swallowed')
})

test('a failed navigation is logged as such', () => {
  // so the log says "navigation" rather than leaving the next failure to explain it
  assert.match(formation, /编成完成，但没能回到母港/)
})

test('sparkling stops when the composition did not get home', () => {
  // the very next thing it does is sortie, which presses 補給 and 出撃 — neither exists on 編成
  const body = bodyOf(sparkle, 'run')
  assert.match(body, /applied\.home && applied\.home\.ok === false/, 'the outcome is checked')
  assert.match(body, /action: 'not-home'/, 'and the run stops with a name for it')
})

test('the check happens before the sortie, not after', () => {
  const body = bodyOf(sparkle, 'run')
  const homeCheck = body.indexOf("action: 'not-home'")
  const sortieCall = body.indexOf('await sortieFlow.runSortie')
  assert.ok(homeCheck > 0 && sortieCall > 0 && homeCheck < sortieCall, 'navigation is confirmed first')
})

console.log('waiting for the port to be usable, not just announced')

test('there is a settle step after arriving', () => {
  const body = bodyOf(expedition, 'settleAtPort')
  assert.ok(body.length > 0, 'the helper exists')
  assert.match(body, /await pacing\.pause\(settleMs\)/, 'it pauses for the layout to finish')
})

test('it accepts the API or the drawn button as proof of arrival', () => {
  // the API signal is timestamped and expires, so a port that has been idle reads as `unknown`;
  // the 出撃 template scores 1.000 there and is just as good a witness
  const body = bodyOf(expedition, 'settleAtPort')
  assert.match(body, /apiScreen\(\)\.screen === 'port'\),?\s*return 'api'|=== 'port'\) return 'api'/, 'the API counts')
  assert.match(body, /REQUIRED\.portSortie/, 'and so does the template')
})

test('every confirmed arrival settles before returning', () => {
  // four success paths: already home, after 母港 presses, from the quest screen, after clearing a report
  const body = bodyOf(expedition, 'returnToPort')
  const successes = (body.match(/return \{ ok: true, via/g) || []).length
  const settles = (body.match(/await finishAtPort\(\)/g) || []).length
  assert.ok(successes >= 4, `four success paths, found ${successes}`)
  assert.strictEqual(settles, successes, `every success path settles (${settles} of ${successes})`)
})

test('the settle step also clears anything covering the port', () => {
  // a returning expedition pops its report a moment *after* the port arrives, so arriving is not the
  // same as being usable: the first press would dismiss the report instead of pressing a button
  const body = bodyOf(expedition, 'finishAtPort')
  assert.ok(body.length > 0, 'finishAtPort exists')
  assert.match(body, /await settleAtPort\(\)/, 'it still settles the layout')
  assert.match(body, /clearPortOverlays/, 'and clears a late report')
  assert.match(body, /graceMs/, 'after giving the report a moment to appear')
})

test('frame comparison is not used, because the port never holds still', () => {
  // tried and abandoned: resource counters and the docked ship keep every frame different
  assert.doesNotMatch(expedition, /frameSignature/, 'the abandoned approach is gone')
})

console.log('the callers that depend on being home')

test('the resupply asks before it presses', () => {
  assert.match(resupply, /if \(!\(await atPort\(\)\)\)/, 'it checks the screen first')
})

test('the sortie checks before it starts', () => {
  const body = bodyOf(sortie, 'beginSortie')
  assert.match(body, /if \(!\(await portIsShowing\(\)\)\)/, 'it navigates home if it is not there')
})

console.log('two flows never drive the client at once')

const engine = read('engine.js')

test('every flow that presses buttons is in the engine gate', () => {
  // the engine stands aside for any flow that is working.  Anything it does not know about can have
  // its button presses interleaved: measured, the engine collected an expedition report while a
  // composition was writing a slot, so the composition's next press dismissed the report instead.
  const lines = engine.split(/\r?\n/)
  const start = lines.findIndex(line => line.includes('const busyFlow = ['))
  assert.ok(start >= 0, 'the gate exists')
  const end = lines.findIndex((line, i) => i > start && line.includes('].find('))
  assert.ok(end > start, 'the gate has a closing line')
  const block = lines.slice(start, end + 1).join('\n')
  for (const [label, name] of [
    ['编队', 'formationFlow'],
    ['刷闪', 'sparkleFlow'],
    ['任务', 'questFlow'],
    ['入渠', 'dockFlow'],
    ['补给', 'resupplyFlow'],
    ['远征', 'expeditionFlow'],
  ]) {
    assert.ok(block.includes(name), `the gate covers ${label}`)
  }
})

test('the expedition flow can say whether it is working', () => {
  // it had a lock for its own entry points but did not expose it, so the engine could not ask
  assert.match(expedition, /function isBusy\(\)/)
  assert.match(expedition, /return Boolean\(flowInProgress\) && Date\.now\(\) - flowStartedAt < FLOW_STALE_MS/)
  assert.match(expedition, /^\s+isBusy,$/m, 'and it is exported')
})
console.log('the port refresh waits for real idleness')

test('a refresh needs five uninterrupted idle minutes', () => {
  // Measured: the clock ran from the last refresh, so a session that kept doing things still hit the
  // five-minute mark and refreshed a client that was never sitting still.
  const engineSrc2 = fs.readFileSync(path.join(SRC, 'engine.js'), 'utf8')
  const at = engineSrc2.indexOf('shouldRefreshPort(cfg) {')
  assert.ok(at > 0, 'the check exists')
  const body = engineSrc2.slice(at, at + 700)
  assert.match(body, /Date\.now\(\) - this\.idleSince < PORT_REFRESH_MS/, 'it measures idleness')
  assert.match(body, /if \(!this\.idleSince\) return false/, 'and needs an idle clock at all')
})

test('any activity restarts the idle clock', () => {
  // "idle for five minutes" only means something if doing something clears it
  const engineSrc2 = fs.readFileSync(path.join(SRC, 'engine.js'), 'utf8')
  assert.match(engineSrc2, /this\.idleSince = 0\n\n    const proposal/)
  assert.match(engineSrc2, /if \(!this\.idleSince\) this\.idleSince = Date\.now\(\)/)
})
console.log('clearing port overlays never taps another screen')
test('it refuses to tap when the port is not the screen that is showing', () => {
  // `portIsShowing()` is false both when another screen is up and when a report covers the port, so
  // the old code assumed the report and tapped (900,430) — the middle of the screen.  On 編成 that
  // is the roster list: measured four blind taps per call while composing a fleet, which ate the
  // navigation and ended the cycle on 「进出撃后状态没有刷新」 with a 60s cooldown.
  const src = fs.readFileSync(path.join(SRC, 'expedition-flow.js'), 'utf8')
  const at = src.indexOf('async function clearPortOverlays')
  const body = src.slice(at, at + 2600)
  assert.match(body, /portBlankAllowed\(\)/, 'the shared gate separates the two cases')
  assert.match(body, /skipped: true/, 'and the skip is reported, not silent')
})

test('a stale screen signal is not evidence that something is in the way', () => {
  // `apiScreen()` answers `unknown` once no packet has arrived for three minutes.  Reading that as
  // "not the port, therefore covered" is what produced the blind taps above.
  const src = fs.readFileSync(path.join(SRC, 'expedition-flow.js'), 'utf8')
  const at = src.indexOf('async function clearPortOverlays')
  const body = src.slice(at, at + 2200)
  assert.doesNotMatch(body, /const covering = home \? /, 'the old ternary is gone')
})

console.log('the blank port spot is never pressed on another screen')
test('(900,430) is refused on every screen that has a real control there', () => {
  // The player asked repeatedly: do not press that point on the factory screen.  On 工廠 it is the
  // build-dock column (a press there hits 「ドックを追加する」 or a dock), on 編成 the roster list, on
  // 任務 a quest row.  None of them draws the port's 出撃 button, so the template is false there.
  for (const screen of ['factory', 'quest', 'formation', 'remodel', 'dock', 'list', 'sortieMap', 'sortieMenu']) {
    const decision = flow.blankTapDecision(screen, false)
    assert.strictEqual(decision.ok, false, `${screen} must refuse without a visible 出撃`)
  }
})

test('a visible 出撃 beats a stale screen announcement', () => {
  // Measured at 05:08: a sortie came home with an expedition report waiting, the last announcement
  // was `remodel` (a ship3/unsetslot refresh that arrived on the port), and every blank tap was
  // refused — the report stayed up and the quest task failed on 「打开任务界面前没能确认在母港」 until
  // the player clicked it away.  The 出撃 button is drawn only on the port, so its template is proof.
  for (const screen of ['remodel', 'unknown', 'port']) {
    const decision = flow.blankTapDecision(screen, true)
    assert.strictEqual(decision.ok, true, `${screen} with a visible 出撃 must allow the press`)
    assert.strictEqual(decision.via, screen === 'port' ? 'api' : 'template')
  }
})

test('the port is still allowed, including under a report that hides its buttons', () => {
  // A returning expedition draws its report *over* the port: the API has announced `port` while 出撃
  // is covered, and that is exactly when the report has to be dismissed.
  assert.strictEqual(flow.blankTapDecision('port', false).ok, true)
  assert.strictEqual(flow.blankTapDecision('port', true).ok, true)
})

test('a stale signal only allows the press when 出撃 is visibly there', () => {
  assert.strictEqual(flow.blankTapDecision('unknown', false).ok, false, 'unknown is not permission')
  assert.strictEqual(flow.blankTapDecision('unknown', true).ok, true, 'but a visible 出撃 is')
})

test('工廠 announces itself over the API, so the check above can actually fire', () => {
  // 工廠 sends nothing else, so before this the last event stayed `port` while the dock column was on
  // screen — every guard above believed it was home.
  const src = fs.readFileSync(path.join(SRC, 'expedition-flow.js'), 'utf8')
  assert.match(src, /\['api_get_member\/preset_dev_items', 'factory'\]/)
  assert.match(src, /'factory',/, 'and the factory screen is in the blocked set')
})

test('no caller presses REPORT_TAP without asking first', () => {
  const src = fs.readFileSync(path.join(SRC, 'expedition-flow.js'), 'utf8')
  const presses = src.split('clickGameDirect(REPORT_TAP').length - 1
  assert.strictEqual(presses, 1, 'the blank spot is pressed in exactly one place')
  const at = src.indexOf('async function tapPortBlank')
  assert.ok(at > 0, 'and that place is tapPortBlank')
  assert.match(src.slice(at, at + 1200), /clickGameDirect\(REPORT_TAP/)
  const quest = fs.readFileSync(path.join(SRC, 'quest-flow.js'), 'utf8')
  assert.doesNotMatch(quest, /gx: 900, gy: 430/, 'quest-flow used to press it blindly')
  assert.match(quest, /expedition\.tapPortBlank/, 'and now asks the same question')
})

console.log(`\n${passed} tests passed`)

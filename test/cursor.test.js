'use strict'

/**
 * Every press must leave the cursor somewhere inert.
 *
 * This is a regression guard for a bug that cost several rounds of debugging.  A button left under
 * the pointer is drawn in its hover state, and that state is animated.  `portIsShowing()` identifies
 * the port by template-matching the 出撃 button, so a cursor resting on it makes the port
 * unrecognisable — the measured symptom was the port refusing to register immediately after
 * `api_port/port`, which stalled whatever flow asked "am I home?".
 *
 * The fix has to hold for the whole codebase, not per call site, so the assertion is structural:
 * every `clickGameDirect` in a flow module must be followed by a `hoverAway` a line or two later.
 * Flows keep one `tap()`/`press()` helper each, so this covers every press they make.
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
const FLOWS = ['sortie-flow.js', 'formation-flow.js', 'remodel-flow.js', 'modernize-flow.js', 'quest-flow.js', 'dock-flow.js', 'resupply-flow.js']

console.log('the parking point')

const bridgeSource = fs.readFileSync(path.join(SRC, 'bridge.js'), 'utf8')

test('the cursor is parked in a corner, not over the UI', () => {
  // (600,60) sat near the port's top bar; (10,10) is bare canvas
  assert.match(bridgeSource, /options\.point \|\| \{ gx: 10, gy: 10 \}/, 'the default park point')
})

test('hoverAway moves without clicking', () => {
  // a click here would press whatever happens to be in the corner
  const fn = bridgeSource.slice(bridgeSource.indexOf('async function hoverAway'))
  const body = fn.slice(0, fn.indexOf('\n}'))
  assert.match(body, /sendInputEvent\(\{ type: 'mouseMove'/, 'it is a move, not a click')
  assert.doesNotMatch(body, /clickGameDirect|mouseDown|mouseUp/, 'nothing is pressed')
})

console.log('every flow parks after pressing')

for (const flow of FLOWS) {
  test(`${flow} parks the cursor after each press`, () => {
    const lines = fs.readFileSync(path.join(SRC, flow), 'utf8').split(/\r?\n/)
    const misses = []
    for (let i = 0; i < lines.length; i += 1) {
      if (!lines[i].includes('clickGameDirect')) continue
      // look a few lines ahead: a comment may sit between the press and the park
      const window = lines.slice(i + 1, i + 5).join('\n')
      if (!window.includes('hoverAway')) misses.push(i + 1)
    }
    assert.deepStrictEqual(misses, [], `presses without a park at line(s) ${misses.join(', ')}`)
  })
}

test('an anchor click parks the cursor too', () => {
  // Measured cascade: leaving the dock pressed 母港 and left the pointer on it.  The animation made the
  // port read as "unknown", the recovery decided a report must be covering it, and four blind taps
  // went into the middle of the screen.  One missing park caused all of it, so it gets its own test.
  const source = fs.readFileSync(path.join(SRC, 'ui-anchors.js'), 'utf8')
  const at = source.indexOf('async function click(')
  assert.ok(at > 0, 'the anchor click exists')
  const body = source.slice(at, source.indexOf('\n}', at))
  const clickAt = body.indexOf('bridge.clickGameDirect(')
  const parkAt = body.indexOf('hoverAway()', clickAt)
  assert.ok(clickAt > 0, 'it presses')
  assert.ok(parkAt > clickAt, 'and parks afterwards')
})

test('a missing port button is re-checked before calling it a report', () => {
  // The 出撃 button is drawn a beat after the screen switches; one look turned "still settling" into
  // "covered by a report" and the recovery tapped the middle of the screen
  const source = fs.readFileSync(path.join(SRC, 'expedition-flow.js'), 'utf8')
  const at = source.indexOf('async function reportOverlayUp')
  assert.ok(at > 0, 'the check exists')
  const body = source.slice(at, at + 2200)
  assert.match(body, /for \(let attempt = 0; attempt < 3/, 'it retries')
  assert.match(body, /if \(hit\.ok\) return false/, 'and a hit still means "not a report"')
})

test('no flow presses the game without going through its own helper', () => {
  // a stray direct click would bypass the park, so each module keeps exactly one
  for (const flow of FLOWS) {
    const source = fs.readFileSync(path.join(SRC, flow), 'utf8')
    const clicks = (source.match(/bridge\.clickGameDirect\(/g) || []).length
    assert.strictEqual(clicks, 1, `${flow} should have one press point, found ${clicks}`)
  }
})

console.log('the reason it matters')

test('the port test needs both the API and the sortie button', () => {
  // Neither signal is enough alone, and both failures are measured:
  //
  //   - the API alone: `apiScreen()` still says "port" while the expedition result page covers the
  //     screen, so presses aimed at the port land in the artwork
  //   - the template alone: `api_port/port` arrives before the bottom bar is painted, the template
  //     returns false, and `returnToPort` walks off the port it was already standing on
  //
  // So both are required, and the template is retried once to cover a port that is still painting.
  const expedition = fs.readFileSync(path.join(SRC, 'expedition-flow.js'), 'utf8')
  const fn = expedition.slice(expedition.indexOf('async function portIsShowing'))
  const body = fn.slice(0, fn.indexOf('\n}'))
  assert.match(body, /apiScreen\(\)/, 'the API is asked')
  assert.match(body, /REQUIRED\.portSortie/, 'and the button is looked for')
  assert.match(body, /if \(hit\.ok\) return true/, 'the button decides')
  assert.match(body, /pacing\.pause\(500\)/, 'with one retry for a port still painting')
})

test('the template is still consulted, for screens that announce nothing', () => {
  // the supply screen and the sortie map fire no response, so apiScreen keeps pointing at the last
  // screen that did; without the template those would read as "still at the port"
  const expedition = fs.readFileSync(path.join(SRC, 'expedition-flow.js'), 'utf8')
  const fn = expedition.slice(expedition.indexOf('async function portIsShowing'))
  const body = fn.slice(0, fn.indexOf('\n}'))
  assert.match(body, /verify\(bridge, REQUIRED\.portSortie/, 'the port test still matches a picture')
})

test('the resupply shares that one test rather than its own copy', () => {
  // two implementations of "am I home" is how the two flows came to disagree
  const resupply = fs.readFileSync(path.join(SRC, 'resupply-flow.js'), 'utf8')
  const fn = resupply.slice(resupply.indexOf('async function atPort'))
  const body = fn.slice(0, fn.indexOf('\n}'))
  assert.match(body, /sortieFlow\.portIsShowing\(\)/, 'delegated')
  assert.doesNotMatch(body, /apiScreen/, 'no second copy of the rule')
})

console.log(`\n${passed} tests passed`)

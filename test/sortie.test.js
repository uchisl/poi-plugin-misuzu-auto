'use strict'

/**
 * Checks for the sortie decision rules.
 *
 * The 大破 cases are the important ones: advancing with a 大破 fleet is the only way to
 * lose a ship, so "retreat" has to win against every other input and cannot be reached by
 * accident.  The rest of the file pins the ordinary routing down.
 */

const assert = require('assert')
const fs = require('fs')
const path = require('path')
const SRC = path.join(__dirname, '..', 'src')
const { decideAfterBattle, decideNightFight, decideBeforeSortie, formationForNode, BATTLE } = require('../src/sortie-plan')
const sortieUi = require('../src/sortie-ui')

let passed = 0
function test(name, body) {
  body()
  passed += 1
  console.log(`  ok  ${name}`)
}

/** A fleet where every ship is healthy. */
const healthy = [
  { name: '时雨改二', hp: 31, maxHp: 31 },
  { name: '夕立改二', hp: 30, maxHp: 30 },
]

/** A fleet with one 大破 ship (≤25% HP). */
const taiha = [
  { name: '时雨改二', hp: 31, maxHp: 31 },
  { name: '夕立改二', hp: 4, maxHp: 30 },
]

console.log('the morale floor')

test('a fleet at 45 sails when the floor is 40', () => {
  // Measured bug: the reading and the setting were both called `minCond`, so the check compared 45
  // against its own default of 49 and refused a fleet the player had explicitly allowed.
  const fleet = [{ name: 'A', hp: 30, maxHp: 30, cond: 45 }]
  assert.strictEqual(decideBeforeSortie({ ships: fleet, minCond: 45, condFloor: 40 }).action, 'sortie')
})

test('a fleet at 39 is refused when the floor is 40', () => {
  const fleet = [{ name: 'A', hp: 30, maxHp: 30, cond: 39 }]
  const verdict = decideBeforeSortie({ ships: fleet, minCond: 39, condFloor: 40 })
  assert.strictEqual(verdict.action, 'skip')
  assert.match(verdict.reason, /士气不足/)
  assert.match(verdict.reason, /39/, 'the reason names the reading')
  assert.match(verdict.reason, /40/, 'and the floor, so the player can see the gap')
})

test('the reading and the floor are compared, not the floor with itself', () => {
  // the exact shapes that were wrong before: a healthy fleet with a low floor must pass
  assert.strictEqual(decideBeforeSortie({ ships: [{ name: 'A', hp: 9, maxHp: 10 }], minCond: 49, condFloor: 40 }).action, 'sortie')
  assert.strictEqual(decideBeforeSortie({ ships: [{ name: 'A', hp: 9, maxHp: 10 }], minCond: 41, condFloor: 40 }).action, 'sortie')
  assert.strictEqual(decideBeforeSortie({ ships: [{ name: 'A', hp: 9, maxHp: 10 }], minCond: 40, condFloor: 40 }).action, 'sortie')
})

test('no floor set means morale does not block the sortie', () => {
  // 0 is "the player did not set a limit", not "a limit of zero"
  assert.strictEqual(decideBeforeSortie({ ships: [{ name: 'A', hp: 9, maxHp: 10 }], minCond: 20, condFloor: 0 }).action, 'sortie')
})

console.log('大破 guard')

test('a 大破 fleet always retreats', () => {
  const result = decideAfterBattle({ ships: taiha, fought: true, guardTaiha: true })
  assert.strictEqual(result.action, 'retreat')
  assert.match(result.reason, /大破/)
  assert.strictEqual(result.taiha.length, 1)
})

test('a 大破 fleet retreats even when more nodes were wanted', () => {
  const result = decideAfterBattle({ ships: taiha, fought: true, runsLeft: 5, guardTaiha: true })
  assert.strictEqual(result.action, 'retreat')
})

test('a 大破 fleet retreats before any battle has happened', () => {
  // The fleet can already be hurt when the sortie starts (damage carried over), and
  // advancing then is just as fatal.
  const result = decideAfterBattle({ ships: taiha, fought: false, guardTaiha: true })
  assert.strictEqual(result.action, 'retreat')
})

test('the boundary is 25% of max HP', () => {
  const atLimit = [{ name: 'x', hp: 7, maxHp: 30 }] // 23%
  assert.strictEqual(decideAfterBattle({ ships: atLimit, guardTaiha: true }).action, 'retreat')
  const above = [{ name: 'x', hp: 8, maxHp: 30 }] // 26%
  assert.strictEqual(decideAfterBattle({ ships: above, fought: true, guardTaiha: true }).action, 'advance')
})

test('only an explicit setting disables the guard', () => {
  // Default (undefined) must guard, i.e. the safe behaviour is the one you get by doing
  // nothing.  This is the setting the panel calls 大破立即撤退.
  assert.strictEqual(decideAfterBattle({ ships: taiha, fought: true }).action, 'retreat')
  assert.strictEqual(decideAfterBattle({ ships: taiha, fought: true, guardTaiha: false }).action, 'advance')
})

test('a healthy fleet advances', () => {
  const result = decideAfterBattle({ ships: healthy, fought: true, guardTaiha: true })
  assert.strictEqual(result.action, 'advance')
})

test('a damaged-only fleet turns back when asked to', () => {
  const scratched = [{ name: 'x', hp: 20, maxHp: 30 }]
  const result = decideAfterBattle({ ships: scratched, fought: true, damagedOnly: true })
  assert.strictEqual(result.action, 'retreat')
})

test('the target node count ends the run', () => {
  const result = decideAfterBattle({ ships: healthy, fought: true, runsLeft: 0 })
  assert.strictEqual(result.action, 'retreat')
  assert.match(result.reason, /节点/)
})

console.log('night battle')
test('an unset policy never fights at night', () => {
  // Deliberately not defaulted: whether a night battle is worth taking depends on the map and on
  // what the run is for, so a wrong guess either wastes ammunition or skips the boss kill.  The
  // player ticks it per node on the sortie screen; until they do, the answer is no.
  assert.strictEqual(decideNightFight({}).action, 'noNight')
  assert.match(decideNightFight({}).reason, /未设置夜战策略/)
})

test('a 大破 fleet may still fight at night — the night is the same engagement', () => {
  // What sinks a ship is *advancing* while 大破, not staying in the fight already under way.  The
  // night battle is part of the engagement the day battle started, so declining it saves nothing —
  // and for sparkling it throws away the second S rank and MVP chance the policy exists for.
  assert.strictEqual(decideNightFight({ policy: 'sparkle', taiha: true }).action, 'night')
  assert.strictEqual(
    decideNightFight({ policy: 'perNode', nodes: [{ night: true }], node: 1, taiha: true }).action,
    'night',
  )
})

test('a 大破 fleet must not advance — the absolute rule', () => {
  // Two different questions, and confusing them is how a ship gets sunk:
  //   夜戦 (this engagement, already under way) — allowed, the fleet is already committed
  //   進撃 (a fresh engagement)                  — forbidden, always
  // This test pins the forbidden half.  There is no setting that turns it off, and `runsLeft` cannot
  // talk it into one more node.
  assert.strictEqual(decideAfterBattle({ ships: taiha, fought: true }).action, 'retreat')
  assert.strictEqual(decideAfterBattle({ ships: taiha, fought: true, runsLeft: 99 }).action, 'retreat')
  assert.strictEqual(decideAfterBattle({ ships: taiha, fought: false }).action, 'retreat')
  assert.match(decideAfterBattle({ ships: taiha, fought: true }).reason, /大破/)
})

test('an explicit no-night still wins over everything', () => {
  assert.strictEqual(decideNightFight({ policy: 'sparkle', wantsNight: false }).action, 'noNight')
})

test('the sparkle policy always takes the night battle', () => {
  assert.strictEqual(decideNightFight({ policy: 'sparkle', taiha: false }).action, 'night')
})

test('per-node ticks decide each node independently', () => {
  const nodes = [false, true, false, true, false, false].map(night => ({ formation: 1, night }))
  const got = [1, 2, 3, 4, 5, 6].map(node => decideNightFight({ policy: 'perNode', nodes, node }).action)
  assert.deepStrictEqual(got, ['noNight', 'night', 'noNight', 'night', 'noNight', 'noNight'])
})

test('a node beyond the plan is not fought at night', () => {
  const nodes = [{ formation: 1, night: true }]
  assert.strictEqual(decideNightFight({ policy: 'perNode', nodes, node: 5 }).action, 'noNight')
})

test('the formation comes from the same plan', () => {
  const nodes = [{ formation: 1 }, { formation: 2 }, { formation: 4 }]
  assert.strictEqual(formationForNode({ nodes }, 1), 1)
  assert.strictEqual(formationForNode({ nodes }, 3), 4)
  // past the end of the plan it falls back to the single setting
  assert.strictEqual(formationForNode({ nodes, formation: 3 }, 9), 3)
})


console.log('before sortie')

test('a fleet already 大破 never leaves port', () => {
  const result = decideBeforeSortie({ ships: taiha, runsDone: 0, runsWanted: 10 })
  assert.strictEqual(result.action, 'skip')
  assert.match(result.reason, /大破/)
})

test('low morale does not sortie', () => {
  const result = decideBeforeSortie({ ships: healthy, minCond: 30, condFloor: 49 })
  assert.strictEqual(result.action, 'skip')
})

test('an exhausted run budget stops', () => {
  const result = decideBeforeSortie({ ships: healthy, runsDone: 10, runsWanted: 10 })
  assert.strictEqual(result.action, 'done')
})

test('the normal case sorties', () => {
  const result = decideBeforeSortie({ ships: healthy, minCond: 60, runsDone: 0, runsWanted: 10 })
  assert.strictEqual(result.action, 'sortie')
})

test('an empty fleet is refused', () => {
  assert.strictEqual(decideBeforeSortie({ ships: [] }).action, 'skip')
})

console.log('layout')

test('every coordinate the flow presses is present', () => {
  // A guessed coordinate in a sortie can advance a 大破 fleet, so the flow refuses to run
  // until the layout is complete.  This asserts the layout *is* complete, and names what
  // is missing if it ever stops being so.
  const missing = sortieUi.missing()
  assert.deepStrictEqual(missing, [], `出击坐标缺失：${missing.join('、')}`)
  assert.strictEqual(sortieUi.ready(), true)
})

test('the section list has two layouts, as the client draws them', () => {
  // First page: 2×2 pictures (1-1 … 1-4).  Later pages: one column of three (1-5 …).
  const first = sortieUi.mapPoint(0)
  assert.deepStrictEqual(first, { point: { gx: 400, gy: 300 }, page: 1, onPage: 0 })
  const second = sortieUi.mapPoint(1)
  assert.deepStrictEqual(second.point, { gx: 900, gy: 300 })
  const fourth = sortieUi.mapPoint(3)
  assert.deepStrictEqual(fourth.point, { gx: 900, gy: 500 })
  // 1-5 starts the column layout, on its own page
  const fifth = sortieUi.mapPoint(4)
  assert.deepStrictEqual(fifth, { point: { gx: 660, gy: 270 }, page: 2, onPage: 0 })
  const sixth = sortieUi.mapPoint(5)
  assert.deepStrictEqual(sixth.point, { gx: 660, gy: 410 })
  // and the third slot of the column page is the last of those three
  const seventh = sortieUi.mapPoint(6)
  assert.deepStrictEqual(seventh.point, { gx: 660, gy: 550 })
  assert.strictEqual(seventh.page, 2)
  // the next area starts a new column page
  const eighth = sortieUi.mapPoint(7)
  assert.strictEqual(eighth.page, 3)
  assert.deepStrictEqual(eighth.point, { gx: 660, gy: 270 })
})

test('fleet and formation lookups are 1-based', () => {
  assert.deepStrictEqual(sortieUi.fleetPoint(1), { gx: 545, gy: 170 })
  assert.deepStrictEqual(sortieUi.fleetPoint(4), { gx: 680, gy: 170 })
  assert.strictEqual(sortieUi.fleetPoint(5), null)
  assert.deepStrictEqual(sortieUi.formationPoint(1), { gx: 670, gy: 277 })
  assert.deepStrictEqual(sortieUi.formationPoint(5), { gx: 968, gy: 515 })
  assert.strictEqual(sortieUi.formationPoint(6), null)
})

test('the formation label band excludes the battle screen', () => {
  // The teal-button reading turned out to fire on battle result screens too, and so did the
  // *upper* part of the prompt line: that screen draws light content in y 590–612 of the
  // same columns (913 white pixels measured), which made a successful formation press look
  // like a failed one and the flow retried three times on a battle already under way.
  //
  // Below y 614 the two are clean apart — battle screen 23 pixels, formation prompt ~1200 —
  // so the band must start there. This asserts the geometry, because getting it wrong is
  // silent: the flow simply keeps pressing a screen that is gone.
  const band = sortieUi.FORMATION_LOOK.label
  assert.ok(band.y0 >= 614, `band must start at or below 614, got ${band.y0}`)
  assert.ok(band.y1 > band.y0, 'band must have height')
  assert.ok(band.x0 <= 420 && band.x1 >= 750, 'band must cover the whole prompt')
  const min = sortieUi.FORMATION_LOOK.minLabelWhite
  assert.ok(min > 23, `threshold ${min} must clear the 23 a battle screen shows`)
  assert.ok(min < 1200, `threshold ${min} must be reachable by the real prompt (~1200)`)
})

test('the formation screen is found by template match on its prompt', () => {
  // Measured over 37 saved frames: the three formation screenshots score 1.000 at (414,604)
  // and every other frame scores 0.000.  That margin is why a template replaced the colour
  // counting that came before it — a white-pixel count could not tell the prompt from any
  // other bright area in the same rows, and mis-fired during the transition into a node.
  const flow = require('../src/sortie-flow')
  const template = flow.formationPrompt()
  assert.ok(template, 'the prompt template must load')
  assert.ok(template.width > 200 && template.height > 10, `odd template size ${template.width}x${template.height}`)
  assert.ok(flow.FORMATION_PROMPT_SCORE >= 0.7, 'the bar must be high enough to reject a half-drawn prompt')

  const fs = require('fs')
  const path = require('path')
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'sortie-flow.js'), 'utf8')
  const fn = source.slice(source.indexOf('async function formationScreenShowing'))
  const body = fn.slice(0, fn.indexOf('/**', 10) > 0 ? fn.indexOf('/**', 10) : fn.length)
  assert.match(body, /formationPrompt\(\)/, 'it uses the template')
  assert.match(body, /match\(image, template/, 'through the vision matcher')
  assert.doesNotMatch(body, /minLabelWhite|requiredTeal/, 'and no longer counts pixels')
})

test('the prompt must match twice before the formation is pressed', () => {
  // A single reading let the flow press four seconds after the sortie began, while the screen
  // was still appearing, and the press was lost.
  const fs = require('fs')
  const path = require('path')
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'sortie-flow.js'), 'utf8')
  const choose = source.slice(source.indexOf('async function chooseFormation'))
  const body = choose.slice(0, choose.indexOf('for (let attempt'))
  assert.match(body, /const again = await formationScreenShowing\(\)/, 'a second reading is taken')
  assert.match(body, /confirmed = again\.ok/, 'and it has to agree')
  assert.match(body, /if \(!confirmed\)/, 'otherwise the wait continues instead of pressing')
})

test('the 進撃/撤退 choice is found by matching both button templates', () => {
  // Counting bright pixels could not tell this screen from the battle report above it, which
  // draws light content in the same rows — the flow then "found" the choice on a report page
  // and pressed 進撃 into a battle that was still finishing.
  const choice = require('../src/choice-screen')
  const templates = choice.choiceTemplates()
  assert.ok(templates, 'both button templates must load')
  assert.ok(templates.advance.width > 100 && templates.retreat.width > 100, 'templates look too small')
  assert.ok(choice.CHOICE_SCORE >= 0.7, 'strict enough to reject a fade')
  // concrete click points exist for both, used when a match reports no coordinates
  assert.ok(Number.isFinite(choice.CHOICE_AT.advance.gx) && Number.isFinite(choice.CHOICE_AT.retreat.gx))

  const fs = require('fs')
  const path = require('path')
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'sortie-flow.js'), 'utf8')
  const fn = source.slice(source.indexOf('async function advanceScreenShowing'))
  const body = fn.slice(0, fn.indexOf('async function', 10))
  assert.match(body, /choiceScreen\.choiceShowing/, 'the flow delegates to the template detector')
})

test('after battleresult the flow taps until the choice appears, without counting', () => {
  // The result sequence has no fixed length — a drop adds a screen, a night battle adds more.
  // Tapping and re-checking after every tap is what makes the variable length irrelevant.
  const fs = require('fs')
  const path = require('path')
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'sortie-flow.js'), 'utf8')
  const fn = source.slice(source.indexOf('async function settleBattle'))
  const body = fn.slice(0, fn.indexOf('async function runSortie') > 0 ? fn.indexOf('async function runSortie') : fn.length)
  // The wait is a poll now, because the night-battle prompt has to be answered in the same window.
  // The guarantee is the same and stricter: the loop reads `packets.result` before it may tap.
  assert.match(body, /if \(packets\.result > 0\)/, 'it stops as soon as battleresult arrives')
  assert.match(body, /while \(taps <= maxTaps\)/, 'then loops')
  assert.match(body, /if \(choiceSeen\.ok\)/, 'checking for the choice after each tap, through .ok')
  assert.match(body, /outcome = 'choice'/, 'and stopping when it appears')
  assert.match(body, /outcome = 'port'/, 'or when the fleet is home')
})

test('every node reports how many packets the client actually sent', () => {
  // The run used to claim completed nodes on nothing but the detector's opinion: it pressed
  // 進撃 four seconds after a battle started, the animation was still playing, and it
  // reported two finished nodes while the fleet had not completed one fight.  Counting the
  // packets makes the claim checkable against the log instead of inferred.
  const fs = require('fs')
  const path = require('path')
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'sortie-flow.js'), 'utf8')
  const fn = source.slice(source.indexOf('async function settleBattle'))
  const body = fn.slice(0, fn.indexOf('async function runSortie') > 0 ? fn.indexOf('async function runSortie') : fn.length)
  assert.match(body, /const packets = \{ battle: 0, result: 0 \}/, 'the counter exists')
  assert.match(body, /packets\.battle \+= 1/, 'battles are counted')
  assert.match(body, /packets\.result \+= 1/, 'results are counted separately')
  assert.match(body, /packets,/, 'and reported to the caller')

  // the trail carries them too, so a finished run can be audited afterwards
  const loop = source.slice(source.indexOf('async function runSortie'))
  assert.match(loop, /battlePackets: battle\.packets\.battle/)
  assert.match(loop, /resultPackets: battle\.packets\.result/)
})

test('screen detectors are checked through .ok, never for truthiness', () => {
  // `advanceScreenShowing`, `formationScreenShowing`, `choiceShowing` and friends all return
  // an object, and an object is always truthy.  `if (await advanceScreenShowing())` therefore
  // read as "the choice is up" on every single frame — the loop broke on its first pass
  // without tapping, and the run reported a finished node while the fleet was still on the
  // battle report.  The check has to go through `.ok`.
  const fs = require('fs')
  const path = require('path')
  const files = ['sortie-flow.js', 'choice-screen.js', 'result-next.js']
  const offenders = []
  for (const name of files) {
    const source = fs.readFileSync(path.join(__dirname, '..', 'src', name), 'utf8')
    const lines = source.split('\n')
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i]
      // `if (await someShowing())` with no property access is the mistake
      // portIsShowing resolves to a plain boolean, so testing it directly is correct;
      // the object-returning detectors must not be used that way.
      if (/if \(\s*await (?!(?:port|login)IsShowing)\w*Showing\([^)]*\)\s*\)/.test(line)) {
        offenders.push(`${name}:${i + 1} ${line.trim()}`)
      }
    }
  }
  assert.deepStrictEqual(offenders, [], `detectors used as booleans:\n${offenders.join('\n')}`)
})

test('the paging loop taps until the choice really appears', () => {
  const fs = require('fs')
  const path = require('path')
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'sortie-flow.js'), 'utf8')
  const fn = source.slice(source.indexOf('async function settleBattle'))
  const body = fn.slice(0, fn.indexOf('async function runSortie') > 0 ? fn.indexOf('async function runSortie') : fn.length)
  assert.match(body, /const choiceSeen = await advanceScreenShowing\(\)/, 'the reading is kept in a variable')
  assert.match(body, /if \(choiceSeen\.ok\)/, 'and tested through .ok')
  assert.match(body, /await tap\(sortieUi\.SORTIE_UI\.battleTap/, 'it actually taps between checks')
  assert.match(body, /taps \+= 1/, 'and counts the taps it made')
})

console.log('battle paths')

test('the result packets count as part of the fight', () => {
  // `battleresult` was missing from the battle-path list, so the watcher dropped it before the
  // counter could see it: `packets.result` read 0 for every battle, `rememberBattle` was never
  // called, and the panel kept showing poi's pre-battle HP.  It has to be in the list.
  const flow = require('../src/sortie-flow')
  assert.strictEqual(flow.isBattlePath('api_req_sortie/battle'), true)
  assert.strictEqual(
    flow.isBattlePath('api_req_sortie/battleresult'),
    true,
    'the result packet belongs to the fight',
  )
  assert.strictEqual(flow.isBattlePath('api_req_combined_battle/battleresult'), true)
  // and something unrelated still is not
  assert.strictEqual(flow.isBattlePath('api_port/port'), false)
})

test('the two battle-path lists agree', () => {
  // `guard.js` keeps its own copy for the damage check. Two copies is already a smell; a test
  // that they match at least keeps them from drifting apart silently.
  const flow = require('../src/sortie-flow')
  const guard = require('../src/guard')
  const flowPaths = new Set(guard.BATTLE_PATHS.filter(p => flow.isBattlePath(p)))
  assert.deepStrictEqual(
    [...flowPaths].sort(),
    [...guard.BATTLE_PATHS].sort(),
    'every path the guard knows must also be a battle path here',
  )
})

test('a result packet is counted as a result, not as a battle', () => {
  const fs = require('fs')
  const path = require('path')
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'sortie-flow.js'), 'utf8')
  const fn = source.slice(source.indexOf('async function settleBattle'))
  const body = fn.slice(0, fn.indexOf('async function', 10))
  const resultAt = body.indexOf('packets.result += 1')
  const battleAt = body.indexOf('packets.battle += 1')
  assert.ok(resultAt > 0 && battleAt > resultAt, 'the result check must come first, or a result also counts as a battle')
  assert.match(body, /RESULT_PATHS\.some/, 'and it is keyed on the result paths')
})

console.log('compass')


test('the compass is recognised by a static slice of its ring', () => {
  // The needle turns, so the centre of the dial cannot be matched — the template has to come
  // from the outer ring, which was measured to be byte-identical across frames 1.2s apart.
  // The needle stays within 150px of the centre; the sample sits on the west side of the ring.
  const compass = require('../src/compass-screen')
  const template = compass.compassTemplate()
  assert.ok(template, 'the ring template must load')
  assert.ok(template.width >= 100 && template.height >= 100, `odd template size ${template.width}x${template.height}`)
  assert.ok(compass.COMPASS_SCORE >= 0.8, 'strict, because the ring does not move')

  // The sample sits on the west side of the outer ring.  It is *not* required to clear the
  // needle's radius as a whole rectangle — the needle rests north and swings between north and
  // south, so the west side is never visited, and West is where the measurement showed zero
  // changed pixels.  What is required is that the sample reaches into the outer ring, which is
  // the only part that is still.
  const c = compass.COMPASS_CENTER
  const s = compass.COMPASS_SAMPLE
  const farX = Math.max(Math.abs(s.x0 - c.gx), Math.abs(s.x1 - c.gx))
  const farY = Math.max(Math.abs(s.y0 - c.gy), Math.abs(s.y1 - c.gy))
  assert.ok(Math.hypot(farX, farY) > 150, 'sample must reach the outer ring, which is the still part')
  assert.ok(s.x1 < c.gx, 'sample must sit west of the centre, where the needle never points')

  assert.ok(Math.hypot(farX, farY) <= compass.COMPASS_RADIUS + 40, 'sample must lie on the dial')
})

test('the flow recognises the compass instead of pausing and hoping', () => {
  // A fixed 2.5s pause was not enough: the run then waited 45s for a battle that had not begun
  // and appeared to hang on the dial. The dial is matched, tapped, and re-checked.
  const fs = require('fs')
  const path = require('path')
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'sortie-flow.js'), 'utf8')
  const fn = source.slice(source.indexOf('async function waitForFormationOrBattle'))
  const body = fn.slice(0, fn.indexOf('async function playNode') > 0 ? fn.indexOf('async function playNode') : fn.length)
  assert.match(body, /compassShowing\(\)/, 'the dial is recognised')
  // the tap goes where the ring was actually found, falling back to the measured centre
  assert.match(body, /compass\.at/, 'and tapped where the ring was found')
  assert.match(body, /compassTap\(\)/, 'with the measured centre as the fallback')
  assert.match(body, /maxCompassAppearances/, 'with a cap so a stuck dial cannot loop forever')

  // and the old blind compass tap is gone from the loop
  const loop = source.slice(source.indexOf('async function runSortie'))
  assert.doesNotMatch(loop, /tap\(sortieUi\.SORTIE_UI\.battleTap, '罗盘'\)/, 'no fixed-point compass tap remains')
})

test('two compass appearances half a minute apart both get handled', () => {
  // The dial can appear before the first battle of a map, and again between nodes.  A cap of three
  // taps and a 30 s deadline reported "the compass will not advance" on a map that was still turning.
  const fs = require('fs')
  const path = require('path')
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'sortie-flow.js'), 'utf8')
  const fn = source.slice(source.indexOf('async function waitForFormationOrBattle'))
  const body = fn.slice(0, fn.indexOf('async function playNode'))
  assert.match(body, /options\.handles === undefined \? 12/, 'the runaway guard is well above normal play')
  assert.match(body, /options\.timeoutMs === undefined \? 120000/, 'and the deadline is minutes, not seconds')
  // the dial is given time to leave before the next reading, rather than a fixed hurry-up
  assert.match(body, /goneBy/, 'it waits for the dial to disappear')
})

test('the node wait is long enough for the compass to come back', () => {
  const fs = require('fs')
  const path = require('path')
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'sortie-flow.js'), 'utf8')
  const loop = source.slice(source.indexOf('const battle = await playNode'))
  assert.match(loop.slice(0, 400), /timeoutMs: 120000/, 'not the old 30 s that cut a turning dial off')
})

test('the compass detector is used through .ok like the other screen detectors', () => {
  const fs = require('fs')
  const path = require('path')
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'sortie-flow.js'), 'utf8')
  const lines = source.split('\n')
  const offenders = lines.filter(line => /if \(\s*await (?!(?:port|login)IsShowing)\w*Showing\([^)]*\)\s*\)/.test(line))
  assert.deepStrictEqual(offenders, [], `detectors used as booleans:\n${offenders.join('\n')}`)
})

console.log('formation or battle')

test('a small fleet skips the formation screen and the flow follows the API', () => {
  // After 進撃 the next node normally opens on the formation screen, but a fleet below a
  // certain size drops straight into battle.  Waiting only for the formation screen burned
  // the whole timeout while the fight was already running, and the taps that followed landed
  // on the animation.  Both possibilities are watched at once now, and the battle packet —
  // the client's own announcement — settles it.
  const flow = require('../src/sortie-flow')
  assert.strictEqual(typeof flow.waitForFormationOrBattle, 'function')
  assert.strictEqual(typeof flow.playNode, 'function')

  const fs = require('fs')
  const path = require('path')
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'sortie-flow.js'), 'utf8')
  const fn = source.slice(source.indexOf('async function waitForFormationOrBattle'))
  const body = fn.slice(0, fn.indexOf('async function playNode') > 0 ? fn.indexOf('async function playNode') : fn.length)
  assert.match(body, /isBattlePath/, 'a battle packet is watched for')
  assert.match(body, /state: 'battle'/, 'and ends the wait as a battle')
  assert.match(body, /state: 'formation'/, 'the formation screen also ends it')
  assert.match(body, /formationScreenShowing\(\)/, 'the screen is polled')
})

test('the node entry is recorded, so a skipped formation is visible in the trail', () => {
  const fs = require('fs')
  const path = require('path')
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'sortie-flow.js'), 'utf8')
  const loop = source.slice(source.indexOf('async function runSortie'))
  assert.match(loop, /await playNode\(deckId/, 'the loop plays a node through playNode')
  assert.match(loop, /entry: battle\.entry/, 'and records how the node was entered')
})

test('no battleresult means no taps on the result screens', () => {
  // Measured failure: fourteen taps went out on a report page while `packets.result` was 0,
  // which also hid the fact that nothing had been fought.  Reporting the absence is the
  // honest answer; pressing buttons on a screen whose state is unknown is not.
  const fs = require('fs')
  const path = require('path')
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'sortie-flow.js'), 'utf8')
  const fn = source.slice(source.indexOf('async function settleBattle'))
  const body = fn.slice(0, fn.indexOf('async function', 10))
  const guardAt = body.indexOf("if (!sawBattle) {")
  assert.ok(guardAt > 0, 'there must be a guard for a missing battleresult')
  const guard = body.slice(guardAt, body.indexOf('}', guardAt) + 1)
  assert.match(guard, /outcome: 'no-battle'/, 'it reports the absence')
  // and it returns before the tapping loop
  const tapAt = body.indexOf('await tap(sortieUi.SORTIE_UI.battleTap')
  assert.ok(guardAt < tapAt, 'the guard has to come before any tap')
})

console.log('truthiness')

console.log('result paging')

test('the result marker template is still available, but paging no longer depends on it', () => {
  // The marker was the first attempt at paging. It works, but the simpler rule — tap and
  // re-check for the choice after every tap — does not need it, because the choice screen has
  // its own templates. The module is kept because its template is a useful extra signal.
  const next = require('../src/result-next')
  const template = next.resultNextTemplate()
  assert.ok(template, 'the marker template must still load')
  assert.ok(template.width > 40 && template.height > 40, `odd template size ${template.width}x${template.height}`)

  const fs = require('fs')
  const path = require('path')
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'sortie-flow.js'), 'utf8')
  const fn = source.slice(source.indexOf('async function settleBattle'))
  const body = fn.slice(0, fn.indexOf('async function runSortie') > 0 ? fn.indexOf('async function runSortie') : fn.length)
  // paging is driven by the choice templates now, not by the marker
  assert.match(body, /advanceScreenShowing\(\)/)
  assert.doesNotMatch(body, /marker\.ok/, 'no longer waits on the marker to decide')
})


console.log('battle timing')

test('the flow waits for the fight to end, not for it to start', () => {
  // pi_req_sortie/battle arrives when the battle *begins*, and the animations then run for
  // twenty to thirty seconds.  Waiting on it and pressing straight away put 「進撃」 and the
  // compass taps into an animation that was still playing — the run appeared to skip a node
  // while the fleet was in fact still fighting.  attleresult is the client's own "the
  // fight is over" message, so that is what settleBattle has to wait for.
  const fs = require('fs')
  const path = require('path')
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'sortie-flow.js'), 'utf8')
  assert.match(source, /const RESULT_PATHS = \[[^\]]*battleresult/, 'the result paths exist')
  const fn = source.slice(source.indexOf('async function settleBattle'))
  const body = fn.slice(0, fn.indexOf('const outcome') > 0 ? fn.indexOf('let outcome') : fn.length)
  assert.match(body, /packets\.result > 0/, 'the wait is on the result count, not the start packet')
  assert.doesNotMatch(body, /waitForResponse\(BATTLE_PATHS/, 'never on the start of the fight')
  // Nothing may be tapped before the client says the fight is over, so the check has to come
  // before the tap inside the loop body.
  const checkAt = body.indexOf('packets.result > 0')
  const tapAt = body.indexOf('battleTap')
  assert.ok(checkAt > 0 && tapAt > checkAt, 'the result check must precede any tap')
})

console.log('node loop')

test('a sortie walks nodes until the map ends or the guard sends it home', () => {
  const fs = require('fs')
  const path = require('path')
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'sortie-flow.js'), 'utf8')
  const fn = source.slice(source.indexOf('async function runSortie'))
  const body = fn.slice(0, fn.indexOf('module.exports') > 0 ? fn.length : fn.length)

  // it is a loop, not a single fight
  assert.match(body, /for \(let node = 1; node <= nodeBudget; node \+= 1\)/)
  // the three ways a node ends
  assert.match(body, /outcome === 'port'/, 'reaching the 母港 ends the sortie')
  assert.match(body, /outcome !== 'choice'/, 'an unreadable screen stops rather than guesses')
  assert.match(body, /decision\.action === 'retreat'/, 'the guard can end it')
  // and every advance re-checks for 大破 before continuing
  assert.match(body, /进击后复查发现大破/)
  assert.match(body, /emergencyStop/)
  // a cap exists so a never-ending map cannot loop forever
  assert.match(body, /nodeBudget/)
})

test('settleBattle reports where a node ended, not just that it was fought', () => {
  const fs = require('fs')
  const path = require('path')
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'sortie-flow.js'), 'utf8')
  assert.match(source, /outcome = 'choice'/, 'the choice screen is one ending')
  assert.match(source, /outcome = 'port'/, 'the 母港 is the other')
  // a boss node offers no 進撃/撤退: a few taps simply return the fleet home
  assert.match(source, /reachedChoice: outcome === 'choice'/)
})

test('runOnce is still exported, as the whole sortie', () => {
  const flow = require('../src/sortie-flow')
  assert.strictEqual(typeof flow.runSortie, 'function')
  assert.strictEqual(flow.runOnce, flow.runSortie, 'the old name keeps meaning \"run a sortie\"')
})

console.log('which fleet is at sea')

test('the panel shows the sailing fleet, else the first fleet', () => {
  // While a fleet is out, the 母港 fleet is not the one taking damage, so the panel has to
  // follow the sortie rather than always showing the first fleet.
  const flow = require('../src/sortie-flow')
  assert.strictEqual(typeof flow.installSortieWatcher, 'function')
  assert.strictEqual(typeof flow.currentSortieDeck, 'function')
  assert.strictEqual(typeof flow.displayDeck, 'function')
  // with nothing sailing, the first fleet is the one to show
  assert.strictEqual(flow.currentSortieDeck(), null)
  assert.strictEqual(flow.displayDeck(), 1)
})

test('the fleet at sea is read from the battle packet, not from the settings', () => {
  // Measured: `api_req_map/start` carries the cell and the area but **no** `api_deck_id`,
  // while `api_req_sortie/battle` does.  A 3rd-fleet sortie reported `api_f_nowhps` of
  // exactly that fleet's hulls, so the battle packet is the authority.  Reading it from the
  // settings instead would be wrong precisely when a sortie was started by hand with a
  // different fleet — the case where the panel would lie about which ships are in danger.
  const fs = require('fs')
  const path = require('path')
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'sortie-flow.js'), 'utf8')
  const watcher = source.slice(source.indexOf('function installSortieWatcher'))
  const body = watcher.slice(0, watcher.indexOf('function deckFromHp'))
  assert.match(body, /isBattlePath/, 'the deck comes from a battle packet')
  assert.match(body, /api_deck_id/, 'which names the fleet')
  assert.match(body, /api_port\/port/, 'and the port response ends the sortie')
  assert.doesNotMatch(body, /sortie\.fleet|settings/, 'never from the configured fleet')
  const engine = fs.readFileSync(path.join(__dirname, '..', 'src', 'engine.js'), 'utf8')
  assert.match(engine, /installSortieWatcher/)
})

test('a packet without a deck id falls back to matching the hulls, only when unambiguous', () => {
  const flow = require('../src/sortie-flow')
  assert.strictEqual(typeof flow.deckFromHp, 'function')
  // no data, no answer — the panel must not invent a fleet
  assert.strictEqual(flow.deckFromHp(null), null)
  assert.strictEqual(flow.deckFromHp([]), null)
  // a list that matches nothing is not a fleet either
  assert.strictEqual(flow.deckFromHp([9999, 9999]), null)
})

test('displayDeck prefers the fleet at sea and otherwise uses the configured one', () => {
  const flow = require('../src/sortie-flow')
  // nothing sailing: the configured fleet is shown
  assert.strictEqual(flow.displayDeck(3), 3)
  assert.strictEqual(flow.displayDeck(undefined), 1, 'and the first fleet by default')
})

console.log('damage maths')

test('our damage is read from each phase of the battle response', () => {
  const { fleetHpFromBattle } = require('../src/battle-damage')
  // a real captured response: one enemy shelling hit of 1.1 on the third ship
  const body = {
    api_f_nowhps: [51, 15, 23, 28, 30, 31],
    api_f_maxhps: [56, 15, 23, 28, 30, 31],
    api_kouku: { api_stage1: { api_disp_seiku: 1 }, api_stage2: null, api_stage3: null },
    api_hougeki1: {
      // 1 marks an enemy attack, so the damage lands on api_df_list[i] in our fleet
      api_at_eflag: [0, 0, 1, 0, 1, 0, 1, 0, 0, 1],
      api_df_list: [[0], [5], [0], [3], [5], [4], [2], [1], [2], [2]],
      api_damage: [[158], [63], [0], [19], [0], [19], [1.1], [30], [44], [0]],
    },
    api_raigeki: { api_fdam: [0, 0, 0, 0, 0, 0, 0] },
  }
  const result = fleetHpFromBattle(body)
  assert.strictEqual(result.ok, true)
  // only slot 2 (third ship) was hit, for 1.1 -> truncated to 1
  assert.deepStrictEqual(result.taken, [0, 0, 1, 0, 0, 0])
  assert.deepStrictEqual(result.hp, [51, 15, 22, 28, 30, 31])
})

test('friendly attacks are not counted against us', () => {
  const { fleetHpFromBattle } = require('../src/battle-damage')
  // eflag 0 means we attacked: those numbers describe the *enemy* fleet, and counting them
  // would invent damage to our own ships
  const body = {
    api_f_nowhps: [30, 30],
    api_f_maxhps: [30, 30],
    api_hougeki1: { api_at_eflag: [0, 0], api_df_list: [[0], [1]], api_damage: [[99], [99]] },
  }
  const result = fleetHpFromBattle(body)
  assert.deepStrictEqual(result.hp, [30, 30])
  assert.deepStrictEqual(result.taken, [0, 0])
})

test('flat damage phases are summed, and HP never goes below zero', () => {
  const { fleetHpFromBattle } = require('../src/battle-damage')
  const body = {
    api_f_nowhps: [10, 10],
    api_f_maxhps: [30, 30],
    api_kouku: { api_stage3: { api_fdam: [5, 0] } },
    api_opening_atack: { api_fdam: [0, 100] },
    api_raigeki: { api_fdam: [1, 1] },
  }
  const result = fleetHpFromBattle(body)
  assert.deepStrictEqual(result.taken, [6, 101])
  assert.deepStrictEqual(result.hp, [4, 0], 'a ship cannot go below 0')
})

test('a response without HP is reported instead of guessed', () => {
  const { fleetHpFromBattle } = require('../src/battle-damage')
  const result = fleetHpFromBattle({})
  assert.strictEqual(result.ok, false)
  assert.ok(result.reason)
})

test('the night packet already carries the day damage', () => {
  const { fleetHpFromBattle } = require('../src/battle-damage')
  const night = {
    api_f_nowhps: [22, 15, 22, 28, 30, 31],
    api_f_maxhps: [56, 15, 23, 28, 30, 31],
    api_hougeki: { api_at_eflag: [1], api_df_list: [[0]], api_damage: [[3]] },
  }
  const result = fleetHpFromBattle(night)
  assert.strictEqual(result.hp[0], 19, 'night starts from the day result')
})

console.log('post-advance recheck')

test('the flow rechecks poi data after pressing 進撃 and can abort everything', () => {
  // Pressing 進撃 makes the client refetch the port snapshot, so poi's store is current at
  // exactly that moment.  It is the second line of defence: if it reports a 大破 the run
  // must stop and hand over, not keep pressing buttons.
  const fs = require('fs')
  const path = require('path')
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'sortie-flow.js'), 'utf8')
  const advanceBlock = source.slice(source.indexOf('await tap(sortieUi.SORTIE_UI.advance'))
  const upto = advanceBlock.slice(0, advanceBlock.indexOf('罗盘'))
  assert.match(upto, /fleetShips\(deckId\)/, 'the recheck must read the fleet again')
  assert.match(upto, /findTaiha/, 'and look for a 大破')
  assert.match(upto, /emergencyStop/, 'and stop everything when it finds one')
  assert.match(upto, /action: 'abort'/, 'and report the abort rather than pretending it advanced')
})

console.log('battle HP')
test('the guard reads HP from the battle response, not from poi\'s port snapshot', () => {
  // poi's `info.ships` is only refreshed by a full port snapshot.  Measured live: during
  // the result screens it still reported 有明 16/16 while the game showed 7/16, and only
  // caught up once the fleet was home.  Deciding to advance on that would let a 大破 fleet
  // keep going, so the flow zips `api_fnowhps` with the deck instead.
  const flow = require('../src/sortie-flow')
  assert.strictEqual(typeof flow.rememberBattle, 'function')
  assert.strictEqual(typeof flow.fleetShips, 'function')
  assert.strictEqual(typeof flow.forgetBattle, 'function')

  // before any battle is recorded, the live store is used as the fallback
  flow.forgetBattle()
  assert.strictEqual(flow.lastBattle(), null)

  // a recorded battle wins over the store
  flow.rememberBattle(1, { api_f_nowhps: [56, 20, 15, 52, 7, 45], api_f_maxhps: [56, 21, 15, 55, 16, 45], api_f_dam: [0, 1, 0, 0, 9, 0] })
  const record = flow.lastBattle()
  assert.ok(record, 'the battle must be remembered')
  assert.deepStrictEqual(record.nowHps, [56, 20, 15, 52, 7, 45])
  assert.deepStrictEqual(record.maxHps, [56, 21, 15, 55, 16, 45])

  // and the 大破 rule then fires on the real numbers: 7/16 is 43%, so still safe…
  const guard = require('../src/guard')
  const zipped = record.nowHps.map((hp, i) => ({ name: `s${i}`, hp, maxHp: record.maxHps[i] }))
  assert.strictEqual(guard.findTaiha(zipped).ok, true)

  // …but 3/16 (18%) is not, and that is what the old stale reading would have hidden
  flow.rememberBattle(1, { api_f_nowhps: [56, 20, 15, 52, 3, 45], api_f_maxhps: [56, 21, 15, 55, 16, 45] })
  const wounded = flow.lastBattle().nowHps.map((hp, i) => ({ name: `s${i}`, hp, maxHp: flow.lastBattle().maxHps[i] }))
  assert.strictEqual(guard.findTaiha(wounded).ok, false)

  flow.forgetBattle()
})

console.log('the finished-run popup ends the sortie')

test('the popup is recognised from the badge, not the background', () => {
  // The sea behind it changes from node to node; the badge is drawn by the interface and does not move.
  const np = fs.readFileSync(path.join(SRC, 'node-popup.js'), 'utf8')
  assert.match(np, /const POPUP_RECT = \{ x: 1100, y: 622, w: 50, h: 51 \}/)
  assert.match(np, /sortie-node-popup\.png/)
  const m = np.match(/const POPUP_SCORE = ([\d.]+)/)
  assert.ok(m, 'a threshold is set')
  // measured: 1.0000 on the popup, 0.4401 on the next best frame
  assert.ok(Number(m[1]) > 0.4401, 'above the best non-match')
  assert.ok(Number(m[1]) < 1, 'below an exact match')
})

test('the popup is checked before the compass', () => {
  // the popup covers the dial, so a compass reading through it reads the wrong screen
  const sf = fs.readFileSync(path.join(SRC, 'sortie-flow.js'), 'utf8')
  const at = sf.indexOf('async function waitForFormationOrBattle')
  const body = sf.slice(at, sf.indexOf('async function playNode', at))
  const popupAt = body.indexOf('nodePopupShowing()')
  const compassAt = body.indexOf('compassShowing()')
  assert.ok(popupAt > 0, 'the popup is checked')
  assert.ok(compassAt > 0, 'and the compass')
  assert.ok(popupAt < compassAt, 'the popup comes first')
})

test('a finished run goes home instead of waiting for a battle', () => {
  // the tap sends the fleet home; there is no next battle, so waiting only burns the deadline
  const sf = fs.readFileSync(path.join(SRC, 'sortie-flow.js'), 'utf8')
  const at = sf.indexOf('async function waitForFormationOrBattle')
  const body = sf.slice(at, sf.indexOf('async function playNode', at))
  assert.match(body, /state: 'finished'/, 'it reports the run as finished')
  assert.ok(!/节点已通过，点击继续/.test(body), 'it does not treat the popup as another node')
})

test('playNode answers in the shape the caller reads', () => {
  // the loop reads battle.outcome, battle.packets.battle and battle.ships; a short answer throws there
  const sf = fs.readFileSync(path.join(SRC, 'sortie-flow.js'), 'utf8')
  const at = sf.indexOf('async function playNode')
  const body = sf.slice(at, at + 1200)
  assert.match(body, /outcome: 'port'/, 'the outcome is port')
  assert.match(body, /packets: \{ battle: 0, result: 0 \}/, 'packets are present')
  assert.match(body, /ships: \[\]/, 'and ships')
})

console.log(`\n${passed} tests passed`)

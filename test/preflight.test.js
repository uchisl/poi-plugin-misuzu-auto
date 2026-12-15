'use strict'

/**
 * Checks for the pre-sortie gates and the idle port refresh.
 *
 * Three things are pinned here, each of which is invisible when it goes wrong:
 *
 *   - the roster gate: a sortie that drops a ship while the roster is full loses the drop, and a run
 *     that was farming for it reports success having gained nothing;
 *   - the repair gate: a ship below half HP that sorties is a retreat waiting to happen, and the repair
 *     has to use 高速修復材 or the fleet sits in port for hours;
 *   - the idle refresh: moral recovers on a timer but poi's copy only moves when the client re-reads
 *     the port, so an idle client shows a stale number.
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

// the modules under test pull in poi/electron; read them as text for the structural assertions and
// load only the pure helpers by stubbing the client
const preflightSrc = fs.readFileSync(path.join(SRC, 'preflight.js'), 'utf8')
const dockSrc = fs.readFileSync(path.join(SRC, 'dock-flow.js'), 'utf8')
const engineSrc = fs.readFileSync(path.join(SRC, 'engine.js'), 'utf8')

console.log('the roster gate')

test('a full roster refuses the sortie', () => {
  // the reason has to name the numbers, or the player cannot tell what to do about it
  assert.match(preflightSrc, /舰娘位置不足/)
  assert.match(preflightSrc, /cap\.current\}\/\$\{cap\.max\}/)
})

test('the threshold is five free slots', () => {
  assert.match(preflightSrc, /const MIN_FREE_SLOTS = 5/)
  assert.match(preflightSrc, /cap\.free < need/)
})

test('the ceiling is read from the client', () => {
  // `info.basic.api_max_chara` is the game's own number; the roster is `info.ships`
  const domain = fs.readFileSync(path.join(SRC, 'domain.js'), 'utf8')
  assert.match(domain, /function shipCapacity/)
  assert.match(domain, /api_max_chara/)
  assert.match(domain, /Object\.keys\(ships\)\.length/)
})

test('an unknown ceiling refuses rather than guesses', () => {
  // treating a missing limit as "unlimited" would let the run start and silently lose drops
  assert.match(preflightSrc, /if \(!cap\.known\)/)
  assert.match(preflightSrc, /读不到舰娘上限/)
})

console.log('repairs before a sortie')

test('a ship below its threshold is repaired', () => {
  assert.match(preflightSrc, /const REPAIR_BELOW = 0\.5/)
  // per-ship override wins, otherwise the fleet threshold; both feed `ship.threshold`
  assert.match(preflightSrc, /ship\.ratio < ship\.threshold/)
  assert.match(preflightSrc, /function thresholdFor\(/)
})

test('the instant-repair material is used only when it is switched on', () => {
  // buckets are a finite resource, so using them is the player's choice rather than a convenience the
  // automation takes for granted.  With it off the run waits for the timer instead.
  // the fleet-wide flag is still the fallback (shipUsesBucket), and per ship it now also honours a
  // repair-time bar; dockShip receives the per-ship decision
  assert.match(preflightSrc, /if \(!\(minutes > 0\)\) return options\.useSpeedup !== false/)
  assert.match(preflightSrc, /useSpeedup: ship\.useSpeedup !== undefined \? ship\.useSpeedup/)
  assert.match(dockSrc, /高速修復/)
})

test('with buckets off the flow waits for the repair instead of failing', () => {
  // the fleet cannot sail until it is repaired, and waiting is the plan — not an error
  assert.match(preflightSrc, /async function waitForDocks/)
  assert.match(preflightSrc, /const shouldWait =/)
  assert.match(preflightSrc, /getDockStatus/)
})

test('the fleet slot floor can be switched off', () => {
  // 0 means "do not check": some players would rather keep going and clean up later
  assert.match(preflightSrc, /if \(configured === 0\)/)
  const settings = fs.readFileSync(path.join(SRC, 'settings.js'), 'utf8')
  assert.match(settings, /minFreeSlots: 5/)
})

test('both options reach the flow from the settings', () => {
  const sortie = fs.readFileSync(path.join(SRC, 'sortie-flow.js'), 'utf8')
  assert.match(sortie, /useBucket: options\.useBucket === undefined \? sortieCfg\.useBucket/)
  assert.match(sortie, /minFree: options\.minFreeSlots === undefined \? Number\(sortieCfg\.minFreeSlots\)/)
})

test('the panel offers both, in the sortie tab', () => {
  const panel = fs.readFileSync(path.join(SRC, 'ui/panel.js'), 'utf8')
  assert.match(panel, /label: '高速修復材'/)
  assert.match(panel, /label: '空船位下限'/)
  // and they read `sortie.*`: putting them in the repair tab used `sortie` where only `repair` existed,
  // which threw on render and took the whole panel down
  assert.match(panel, /sortie\.useBucket/)
  assert.match(panel, /sortie\.minFreeSlots/)
})

test('the speedup button is level with its dock', () => {
  // measured: the button sits at x=1130, at the same height as the dock row it belongs to
  assert.match(dockSrc, /speedup: \{ gx: 1130 \}/)
  assert.match(dockSrc, /gy: slotPoint\.gy/)
})

test('its confirmation reuses the dock confirmation', () => {
  // the second dialog is the same dialog; there is no separate speedup confirm position
  const at = dockSrc.indexOf("tap(speedupPoint, '高速修復')")
  assert.ok(at > 0, 'the speedup button is pressed')
  assert.match(dockSrc.slice(at, at + 600), /DOCK_UI\.confirm2/)
})

test('the repair threshold is a percentage the player can set', () => {
  // the panel offers a number in percent, because that is how the game shows HP and how the player
  // thinks about it; the flow converts it to the fraction its comparison uses
  assert.match(preflightSrc, /Number\.isFinite\(percent\) && percent > 0 \? percent \/ 100/)
  const settings = fs.readFileSync(path.join(SRC, 'settings.js'), 'utf8')
  assert.match(settings, /repairBelow: 50/, "the setting exists with a sensible default")
})

test('a repair-time bar splits bucket use across the whole chain', () => {
  const settings = fs.readFileSync(path.join(SRC, 'settings.js'), 'utf8')
  const panel = fs.readFileSync(path.join(SRC, 'ui/panel.js'), 'utf8')
  const sortieFlow = fs.readFileSync(path.join(SRC, 'sortie-flow.js'), 'utf8')
  const tasks = fs.readFileSync(path.join(SRC, 'tasks.js'), 'utf8')
  const engine = fs.readFileSync(path.join(SRC, 'engine.js'), 'utf8')

  // setting with an off-by-default (0) value
  assert.match(settings, /bucketRepairMinutes: 0/, 'the bar is defined and defaults to off')
  // UI control
  assert.match(panel, /label: '省桶时间阈值'/)
  assert.match(panel, /sortie\.bucketRepairMinutes/)
  // carried from the setting into both the rotation and plain sortie paths
  assert.match(sortieFlow, /bucketRepairMinutes:[\s\S]*sortieCfg\.bucketRepairMinutes/)
  assert.strictEqual((sortieFlow.match(/bucketRepairMinutes:/g) || []).length >= 2, true)
  // into the engine flow from both the standalone repair task and the sortie task
  assert.match(tasks, /bucketRepairMinutes: Number\(cfg\.bucketRepairMinutes\) \|\| 0/)
  assert.match(engine, /bucketRepairMinutes: Number\(flow\.bucketRepairMinutes\) \|\| 0/)
  // and into repairFleet via beforeSortie
  assert.match(preflightSrc, /bucketRepairMinutes: options\.bucketRepairMinutes/)
})

test('a short repair left to the timer still waits, but allowPending never blocks', () => {
  const src = preflightSrc
  const at = src.indexOf('const shouldWait')
  const body = src.slice(at, at + 260)
  assert.match(body, /!options\.allowPending/, 'the caller that only wants ships docked is respected')
  assert.match(body, /splitByTime && waiting\.length > 0/, 'split mode waits for the ships left to the timer')
})

test('zero disables the pre-sortie repair', () => {
  // a real choice for a fleet that is meant to be spent, not a special case to guard against
  assert.match(preflightSrc, /Number\(options\.thresholdPercent\) === 0/)
})

test('the separate 修理 task keeps its own threshold', () => {
  // `repair.hpThreshold` belongs to the standalone task that tidies the roster on its own schedule;
  // the pre-sortie repair is about the fleet that is about to sail, and the two are often different
  const settings = fs.readFileSync(path.join(SRC, 'settings.js'), 'utf8')
  assert.match(settings, /hpThreshold: 50/)
  assert.match(settings, /repairBelow: 50/)
})

test('the panel exposes the threshold with a hint', () => {
  const panel = fs.readFileSync(path.join(SRC, 'ui/panel.js'), 'utf8')
  assert.match(panel, /label: '修理阈值'/)
  assert.match(panel, /sortie\.repairBelow/)
  assert.match(panel, /0 = 不修/)
})

test('a ship already in a dock is left alone', () => {
  // the player may have put it there, and pulling it out loses the timer they already paid
  assert.match(preflightSrc, /docked\.has\(Number\(ship\.id\)\)/)
  assert.match(preflightSrc, /已在入渠中，跳过/)
})

test('repairing comes back to the port', () => {
  // every caller carries on pressing port buttons afterwards
  assert.match(preflightSrc, /returnToPort\(\)/)
})

console.log('the fourth dock is only borrowed by an automatic sortie')

test('the standalone repair task never borrows the reserve', () => {
  assert.match(dockSrc, /const DOCK_SLOTS = \[1, 2, 3\]/)
  assert.match(dockSrc, /const RESERVED_SLOT = 4/)
  const at = dockSrc.indexOf('async function repairAll')
  const body = dockSrc.slice(at, at + 1200)
  assert.ok(at > 0, 'the repair task exists')
  assert.match(body, /freeAutoSlots\(\)/, 'with no includeReserve option')
  assert.doesNotMatch(body, /includeReserve/, 'the fourth is never requested here')
})

test('the automatic pre-sortie repair asks for the reserve', () => {
  const at = preflightSrc.indexOf('const free = dockFlow.freeAutoSlots')
  assert.ok(at > 0, 'the slot query exists')
  assert.match(preflightSrc.slice(at, at + 120), /includeReserve: Boolean\(options\.includeReserve\)/)
  // opt-in, not the default: only callers that name a sortie may pass it
  assert.match(preflightSrc, /@param .*includeReserve\?: boolean/)
})

test('a manual sortie leaves the fourth dock alone', () => {
  const at = preflightSrc.indexOf('async function beforeSortie')
  const body = preflightSrc.slice(at, at + 2600)
  assert.match(body, /includeReserve: !options\.manual/)
})

test('the automatic sortie-repair task may borrow it', () => {
  // this task exists only because the sortie task needs the fleet repaired; it is part of the
  // automated sortie, so it gets the same permission
  const at = engineSrc.indexOf("flow.type === 'sortieRepair'")
  const body = engineSrc.slice(at, at + 1100)
  assert.match(body, /includeReserve: true/)
})

test('borrowing the reserve is announced in the log', () => {
  assert.match(preflightSrc, /slot === dockFlow\.RESERVED_SLOT/)
  assert.match(preflightSrc, /自动出击借用预留的第 4 栏位/)
})

console.log('morale is refreshed by the client, not by arithmetic')

test('the refresh is an 出撃 round trip', () => {
  // leaving the port makes the client refetch on arrival, which is the whole mechanism
  assert.match(preflightSrc, /async function refreshPortState/)
  assert.match(preflightSrc, /portSortie/)
  assert.match(preflightSrc, /刷新状态：返回母港/)
})

test('it only refreshes every five minutes', () => {
  assert.match(engineSrc, /const PORT_REFRESH_MS = 5 \* 60 \* 1000/)
  assert.match(engineSrc, /Date\.now\(\) - this\.lastPortRefreshAt < PORT_REFRESH_MS/)
})

test('it only runs while 周回出击 is enabled', () => {
  // the player asked for it in that context; pressing 出撃 on an idle client otherwise is just noise
  const at = engineSrc.indexOf('shouldRefreshPort(cfg)')
  const body = engineSrc.slice(at, at + 1200)
  assert.match(body, /cfg\.sortie && cfg\.sortie\.enabled/)
})

test('it never runs while another flow is working', () => {
  // the refresh is two clicks, and two flows clicking at once is the bug this whole file guards
  const at = engineSrc.indexOf('shouldRefreshPort(cfg)')
  const body = engineSrc.slice(at, at + 1200)
  for (const flow of ['sortie-flow', 'formation-flow', 'sparkle-flow', 'quest-flow', 'dock-flow', 'resupply-flow', 'expedition-flow']) {
    assert.ok(body.includes(flow), `the guard checks ${flow}`)
  }
})

console.log('the gates are wired into the sortie')

const sortieSrc = fs.readFileSync(path.join(SRC, 'sortie-flow.js'), 'utf8')

test('the sortie runs the preflight before it sails', () => {
  const preAt = sortieSrc.indexOf('preflight.beforeSortie')
  const beginAt = sortieSrc.indexOf('const begun = await beginSortie')
  assert.ok(preAt > 0, 'the preflight is called')
  assert.ok(beginAt > preAt, 'and before the fleet is sent out')
})

test('a failed preflight stops the run', () => {
  const at = sortieSrc.indexOf('preflight.beforeSortie')
  // read to the end of the call, not a fixed window: options were added and pushed the check out of range
  const call = sortieSrc.slice(at, sortieSrc.indexOf('})', at) + 200)
  assert.match(call, /if \(!ready\.ok\)/)
})

test('repairs run before the "may this fleet sail" test', () => {
  // Measured bug: the guard ran first, so a fleet with one ship in 大破 was refused outright and the
  // repairs that would have fixed it were never reached — the automation looked broken while doing
  // exactly what it was told. Repairing is what makes the fleet legal again, so it must come first,
  // and the guard must then judge the repaired numbers.
  const guardAt = sortieSrc.indexOf('sortiePlan.decideBeforeSortie')
  const repairAt = sortieSrc.indexOf('preflight.beforeSortie')
  assert.ok(guardAt > 0 && repairAt > 0, 'both steps exist')
  assert.ok(repairAt < guardAt, 'the repair is attempted before the fleet is judged')
})

test('the guard re-reads the fleet after the repair', () => {
  // judging the pre-repair numbers would refuse a fleet that had just been fixed
  const guardAt = sortieSrc.indexOf('sortiePlan.decideBeforeSortie')
  const block = sortieSrc.slice(guardAt, guardAt + 300)
  assert.match(block, /fleetShips\(deckId\)/, 'the ships are read again, not reused')
})

test('the dock is told which ship to repair', () => {
  // picking "the most damaged ship in the roster" repaired a stranger while the fleet's own 大破 ship
  // stayed ashore, so the sortie stayed refused after a repair pass that reported success
  assert.match(preflightSrc, /shipId: ship\.id/)
  assert.match(dockSrc, /options\.shipId/)
  assert.match(dockSrc, /pool\.find\(ship => Number\(ship\.id\) === wanted\)/)
})

test('a ship already in a dock is reported as a skip, not a failure', () => {
  // the repair loop must not treat "nothing to do" as "stop repairing"
  assert.match(dockSrc, /skip: true/)
  assert.match(preflightSrc, /result\.skip/)
})

test('the dock screen is opened before asking which slots are free', () => {
  // `api_get_member/ndock` is what fills poi's dock list; without it the slot query finds nothing
  // and the repair reports "no free slot" on an empty dock
  const at = preflightSrc.indexOf('dockFlow.goToDock')
  const slotAt = preflightSrc.indexOf('dockFlow.freeAutoSlots')
  assert.ok(at > 0, 'the dock is opened')
  assert.ok(slotAt > at, 'and the slots are read afterwards')
})

console.log('the task layer does not pre-empt the repair')

const tasksSrc = fs.readFileSync(path.join(SRC, 'tasks.js'), 'utf8')

test('the repair gets its own entry point, so morale cannot starve it', () => {
  // Measured: a fleet sat with Johnston at 3/17 for half an hour, log empty, because the sortie task
  // declined for low morale and the repair lives *inside* the sortie flow.  Anything that pre-empts
  // the flow also pre-empts the repair — the same shape as the 大破 bug before it.
  const at = tasksSrc.indexOf("id: 'sortie-repair'")
  assert.ok(at > 0, 'the task exists')
  const end = tasksSrc.indexOf('  },', at)
  const body = tasksSrc.slice(at, end)
  assert.match(body, /needRepair/, 'it looks at the fleet HP')
  assert.doesNotMatch(body, /minCond/, 'and never at morale, which is the point')
  assert.match(body, /type: 'sortieRepair'/, 'it has its own flow type')
})

test('a docking that is only started is not reported as a failure', () => {
  // the ships finish on the game's timer; saying "still damaged" would turn a job well started into
  // an error, and the task would retry the same docking forever
  assert.match(preflightSrc, /options\.allowPending/)
  assert.match(preflightSrc, /pending: after\.map\(ship => ship\.name\)/)
})

test('ships already in the dock still signal pending so rotation can move on', () => {
  // Measured bug: when every ship needing repair was ALREADY docked, todo was empty and repairFleet
  // returned early without pending ids. The fleet looked ready, so rotation never tried the next
  // entry whose ships were healthy. The early return must carry the skipped (docked) ships as pending.
  const at = preflightSrc.indexOf('if (!todo.length) {')
  assert.ok(at > 0, 'the early return exists')
  const body = preflightSrc.slice(at, at + 500)
  assert.match(body, /options\.allowPending && skipped\.length/, 'only the pending caller gets them')
  assert.match(body, /pending: skipped\.map\(ship => ship\.name\)/, 'names for the log')
  assert.match(body, /pendingIds: skipped\.map\(ship => Number\(ship\.id\)\)/, 'ids for the rotation wait')
})

test('rotation can put timed repairs aside and resume via a targeted wait', () => {
  // A rotation entry whose ships go in for a timed repair must not block the whole engine: it
  // returns repair-pending with ids, so pickFleet can try the next entry and only wait if all fail.
  assert.match(preflightSrc, /action: 'repair-pending'/)
  assert.match(preflightSrc, /pendingIds: repaired\.pendingIds/)
  assert.match(preflightSrc, /async function waitForShipsRepaired\(shipIds/)
  // beforeSortie passes allowPending down to repairFleet
  assert.match(preflightSrc, /allowPending: options\.allowPending/)
  const rot = fs.readFileSync(path.join(SRC, 'fleet-rotation.js'), 'utf8')
  assert.match(rot, /allowPending: true/, 'rotation checks never block on one entry')
  assert.match(rot, /check\.action === 'repair-pending'/, 'a pending entry is not a hard refusal')
  assert.match(rot, /waitForShipsRepaired\(Array\.from\(pendingIds\)/, 'waits for exactly the pending ships')
  assert.match(rot, /pickFleet\(sortieCfg, options, true\)/, 'retries once after the wait')
})

test('the engine does not block on a timed repair', () => {
  // a repair without buckets can be hours; blocking the tick that long would stall every other task
  const engine = fs.readFileSync(path.join(SRC, 'engine.js'), 'utf8')
  const at = engine.indexOf("flow.type === 'sortieRepair'")
  assert.ok(at > 0)
  const call = engine.slice(at, engine.indexOf('})', at) + 400)
  assert.match(call, /waitForRepair: false/)
  assert.match(call, /allowPending: true/)
})

test('the sortie task does not decline for damage', () => {
  // Measured bug: the task filtered the fleet out for 大破 before the sortie flow was called, so the
  // repair never ran and the log repeated "有大破舰，跳过出击" once a second.  Nothing in the task
  // layer may decide about damage: it cannot repair, so declining there makes repair impossible.
  const from = tasksSrc.indexOf('--------------------------- sortie -')
  const to = tasksSrc.indexOf('\n]', from)
  const sortieTask = tasksSrc.slice(from, to > from ? to : from + 3000)
  assert.ok(sortieTask.includes("id: 'sortie'"), 'the sortie task was found')
  // comments are stripped first: the explanation of the removed check names it
  const code = sortieTask.replace(/\/\/[^\n]*/g, '')
  assert.doesNotMatch(code, /minHpRatio/, 'no HP check in the task')
  assert.doesNotMatch(code, /有大破舰/, 'and no "skip for 大破" message')
})

test('a ship in the dock does not kill the whole sortie task / rotation', () => {
  // Measured bug: the task declined whenever any fleet ship sat in a dock, so with a省桶 timed
  // repair in progress the sortie flow — and its rotation — was never entered at all. The flow
  // already filters docked ships out of its 大破 judgement, so this task-level gate is redundant.
  const from = tasksSrc.indexOf('--------------------------- sortie -')
  const to = tasksSrc.indexOf('\n]', from)
  const code = tasksSrc
    .slice(from, to > from ? to : from + 4000)
    .replace(/\/\/[^\n]*/g, '')
  assert.doesNotMatch(code, /if \(inDock\.length\) return null/, 'no early decline for docked ships')
  assert.doesNotMatch(code, /const inDock =/, 'and the inDock filter is gone')
})

test('the task still declines for morale, which only time fixes', () => {
  const from = tasksSrc.indexOf('--------------------------- sortie -')
  const to = tasksSrc.indexOf('\n]', from)
  const sortieTask = tasksSrc.slice(from, to > from ? to : from + 4000)
  assert.match(sortieTask, /moraleFloor = Number\(cfg\.moraleMin\)/, 'morale floor is read from the setting')
  assert.match(sortieTask, /if \(!anyReady\) return null/, 'the task declines when no entry is ready')
  assert.match(sortieTask, /minCond >= moraleFloor/, 'and morale is still the gate')
})

test('a ship selected by its own threshold is docked, not re-rejected by the fleet bar', () => {
  // Measured: a ship at 37% with a per-ship bar of 50% under a 25% fleet bar was chosen by
  // needRepair, then dockShip re-filtered by the fleet bar and logged "不需要修理", so it was
  // never repaired.  Every ship in `todo` is already selected against its own threshold, so the
  // dock call must force (skip the threshold re-test) while still requiring real damage.
  const at = preflightSrc.indexOf('async function repairFleetInner')
  const fn = preflightSrc.slice(at, at + 8000)
  assert.match(fn, /force: true/, 'todo ships are docked with force so the fleet bar cannot reject them')
})

test('damage is still enforced inside the flow, twice', () => {
  // the rule has not been weakened, only moved to where a repair can happen first
  assert.match(preflightSrc, /beforeSortie/)
  assert.match(sortieSrc, /sortiePlan\.decideBeforeSortie/)
  // and the mid-run re-check after 進撃 is still there, now with a second opinion
  assert.match(sortieSrc, /进击后发现大破/)
  assert.match(sortieSrc, /poiFleetShips/)
})
console.log('expedition ordering')

test('dispatching waits while a report is still waiting to be collected', () => {
  // Measured: deck 3 came back, its report was collected at 00:35:35 and deck 3 was re-dispatched at
  // 00:36:46 — while deck 4's report had also returned but was never collected, leaving that deck at
  // state 2 and invisible to dispatch.  Supplies (30) and the sortie (60) then outranked dispatch (40)
  // and the fleet sat idle indefinitely.
  const tasksSrc2 = fs.readFileSync(path.join(SRC, 'tasks.js'), 'utf8')
  const at = tasksSrc2.indexOf("id: 'expedition-dispatch'")
  assert.ok(at > 0, 'the dispatch task exists')
  const body = tasksSrc2.slice(at, tasksSrc2.indexOf("id: 'quest'", at))
  assert.match(body, /decks\.some\(deck => deck\.state === 2 \|\| deck\.due\)/, 'it yields to recall')
})

test('the yield is only in place when collection is enabled', () => {
  // with autoRecall off nothing drains those decks, and yielding to a queue nobody serves would stall
  // dispatching forever
  const tasksSrc2 = fs.readFileSync(path.join(SRC, 'tasks.js'), 'utf8')
  const at = tasksSrc2.indexOf("id: 'expedition-dispatch'")
  const body = tasksSrc2.slice(at, tasksSrc2.indexOf("id: 'quest'", at))
  assert.match(body, /if \(cfg\.autoRecall && decks\.some/)
})
console.log('the sortie steps aside for expeditions')

test('a sortie waits while a fleet is ready to be dispatched', () => {
  // A sortie holds the client for a minute or more.  Ordering them with a cooldown does not work:
  // measured, deck 2 was dispatched at 00:59:24 and the sortie took the next tick at 00:59:25, leaving
  // deck 4 idle with a mission assigned.
  const tasksSrc3 = fs.readFileSync(path.join(SRC, 'tasks.js'), 'utf8')
  const at = tasksSrc3.indexOf("id: 'sortie'")
  assert.ok(at > 0, 'the sortie task exists')
  const body = tasksSrc3.slice(at, tasksSrc3.indexOf("id: 'sortie-repair'", at) > at
    ? tasksSrc3.indexOf("id: 'sortie-repair'", at)
    : at + 7000)
  assert.match(body, /idleWithMission/, 'it looks for a fleet waiting to go out')
  assert.match(body, /if \(idleWithMission \|\| waitingReport\) return null/, 'and steps aside')
})

test('it only steps aside for a dispatch that can actually happen', () => {
  // yielding to a fleet whose composition will never satisfy its mission would stop the sortie for
  // good — the deadlock this guard exists to prevent
  const tasksSrc3 = fs.readFileSync(path.join(SRC, 'tasks.js'), 'utf8')
  const at = tasksSrc3.indexOf('const idleWithMission')
  const body = tasksSrc3.slice(at, at + 1400)
  assert.match(body, /checkDeck/, 'the same composition test dispatch uses')
  assert.match(body, /readiness/, 'and the same anchor test')
})

console.log('the quest task stays out of the way')

test('the screen is opened only to collect or to accept', () => {
  // The player's rule: a visit has to do something.  A finished quest is visible from poi's store, so
  // the common case — nothing to collect, nothing worth accepting — never opens the screen at all.
  const tasksSrc4 = fs.readFileSync(path.join(SRC, 'tasks.js'), 'utf8')
  const at = tasksSrc4.indexOf("id: 'quest'")
  const body = tasksSrc4.slice(at, tasksSrc4.indexOf("id: 'sparkle'", at))
  assert.match(body, /questData\.completed\(\)/, 'it asks which quests are ready to collect')
  assert.match(body, /if \(!decision && !firstLook\)/, 'and does nothing when there is neither')
  assert.match(body, /不打开任务界面/, 'saying so rather than idling silently')
})

test('a claimable quest is collected from the store alone', () => {
  // activeQuests reports state 3 the moment a quest is ready, so the decision needs no screen read
  const tasksSrc4 = fs.readFileSync(path.join(SRC, 'tasks.js'), 'utf8')
  const at = tasksSrc4.indexOf("id: 'quest'")
  const body = tasksSrc4.slice(at, tasksSrc4.indexOf("id: 'sparkle'", at))
  const claimAt = body.indexOf('claimable.length')
  const planAt = body.indexOf('questPlan.nextAction')
  assert.ok(claimAt > 0, 'the claim path comes first')
  assert.ok(claimAt < planAt, 'before the accepting path')
})

test('the board is read once, not on a timer', () => {
  // ageMs() is Infinity until a list has arrived, which is what makes the first look different from
  // every later one.  Nothing re-reads the board because time has passed.
  const questDataSrc = fs.readFileSync(path.join(SRC, 'quest-data.js'), 'utf8')
  assert.match(questDataSrc, /let fetchedAt = 0/)
  assert.match(questDataSrc, /function ageMs\(\)/)
  const tasksSrc4 = fs.readFileSync(path.join(SRC, 'tasks.js'), 'utf8')
  const at = tasksSrc4.indexOf("id: 'quest'")
  const body = tasksSrc4.slice(at, tasksSrc4.indexOf("id: 'sparkle'", at))
  assert.match(body, /const firstLook = !Number\.isFinite\(questData\.ageMs\(\)\)/)
  assert.ok(!/const stale = /.test(body), 'no staleness timer re-opens the screen')
})


console.log('the quest list is heard from the start')

test('the quest watcher is installed when the plugin loads', () => {
  // Measured: the player opened the quest screen and the client sent all 124 quests in one packet
  // while nothing was listening, because the watcher was only installed by the first automation run.
  // The plugin then held two quests and announced that the dailies were all finished.
  const indexSrc = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8')
  const at = indexSrc.indexOf('function pluginDidLoad')
  assert.ok(at > 0, 'the load hook exists')
  const body = indexSrc.slice(at, indexSrc.indexOf('\n}', at))
  assert.match(body, /installQuestWatcher\(\)/, 'the watcher is installed there')
  assert.ok(
    body.indexOf('installQuestWatcher()') < body.indexOf('engine.start()'),
    'and before the engine can run anything',
  )
})

test('a list is only waited for after it has arrived at least once', () => {
  // Infinity means "never fetched".  That is the one thing that makes a first look different from every
  // later one; an *empty* daily/weekly set does not, and treating it as "not looked yet" is what once made
  // a finished period refresh every sixty seconds forever.
  const questDataSrc = fs.readFileSync(path.join(SRC, 'quest-data.js'), 'utf8')
  assert.match(questDataSrc, /return fetchedAt \? Date\.now\(\) - fetchedAt : Infinity/)
  const tasksSrc4 = fs.readFileSync(path.join(SRC, 'tasks.js'), 'utf8')
  assert.match(tasksSrc4, /const firstLook = !Number\.isFinite\(questData\.ageMs\(\)\)/)
  assert.ok(
    !/!relevant\.length/.test(tasksSrc4),
    'an empty set is not treated as "not looked yet"',
  )
})
console.log('the quest screen waits for the client')

test('the port is confirmed before the quest button is pressed', () => {
  // Measured: the click went out one second after the game finished loading, the port had not drawn,
  // and pressing 任務 did nothing.
  const qf = fs.readFileSync(path.join(SRC, 'quest-flow.js'), 'utf8')
  const at = qf.indexOf('async function openQuestScreen')
  const body = qf.slice(at, qf.indexOf('async function refreshQuestList', at))
  assert.match(body, /portIsShowing\(\)/, 'it checks for the port')
  assert.ok(
    body.indexOf('portIsShowing()') < body.indexOf('QUEST_ENTRY'),
    'before pressing 任務',
  )
})

test('the list is awaited first and the artwork dismissed only afterwards', () => {
  // The artwork covers the list but does not stop the client sending it, so the packet is the proof
  // that the press worked.  Dismissing first solved the wrong problem: with no screen up there was
  // nothing to dismiss, and the tap went into the port while the log blamed a missing list.
  const qf = fs.readFileSync(path.join(SRC, 'quest-flow.js'), 'utf8')
  const at = qf.indexOf('async function openQuestScreen')
  const body = qf.slice(at, qf.indexOf('async function refreshQuestList', at))
  assert.match(body, /for \(let attempt = 0; attempt < 3/, 'three attempts')
  // the retry guard has its own dismissal (it fires when the *previous* press turned out to have
  // worked), so look for the one on the main path, after the wait
  const waitAt = body.indexOf('if (lastList && lastList.at >= before) { listed = true; break }')
  assert.ok(waitAt > 0, 'it waits for the list')
  const dismissAt = body.indexOf('await dismissArtworkIfCovering()', waitAt)
  assert.ok(dismissAt > waitAt, 'and dismisses the artwork only after the list has arrived')
})

test('a retry presses 任務 again rather than the artwork', () => {
  // a retry aimed at the port's 任務 button lands mid-list when the screen is already up, which would
  // accept whatever quest sits there
  const qf = fs.readFileSync(path.join(SRC, 'quest-flow.js'), 'utf8')
  const at = qf.indexOf('async function openQuestScreen')
  const body = qf.slice(at, qf.indexOf('async function refreshQuestList', at))
  assert.match(body, /if \(attempt > 0 && lastList && lastList\.at >= pressedAt\)/, 'it re-checks first')
  assert.match(body, /await tap\(questUi\.QUEST_ENTRY, `母港「任務」 \$\{attempt \+ 1\}\/3`\)/)
})

test('a screen that never answers is reported instead of silently reusing old data', () => {
  // pressing rows against a stale mapping is how the wrong quest gets accepted
  const qf = fs.readFileSync(path.join(SRC, 'quest-flow.js'), 'utf8')
  const at = qf.indexOf('async function refreshQuestList')
  const body = qf.slice(at, at + 1200)
  assert.match(body, /no longer|waiting another six seconds/i, 'it explains why it does not wait again')
  assert.match(body, /ok: false, reason: '没有收到任务列表/)
})
console.log('the quest screen is given time to draw')

test('the screen settles after the list arrives, before anything is pressed', () => {
  // The packet proves the screen opened, not that it finished drawing.  A press sent the instant the
  // list arrived was swallowed by the artwork still animating in.
  const qf = fs.readFileSync(path.join(SRC, 'quest-flow.js'), 'utf8')
  const at = qf.indexOf('async function openQuestScreen')
  const body = qf.slice(at, qf.indexOf('async function refreshQuestList', at))
  const listedAt = body.indexOf('if (listed) {')
  const settleAt = body.indexOf('QUEST_SETTLE_MS', listedAt)
  assert.ok(settleAt > listedAt, 'it waits')
  assert.ok(body.indexOf('await dismissArtworkIfCovering()', listedAt) > settleAt, 'and only then dismisses')
})

test('a tab is never pressed through the artwork', () => {
  // Clicking a category sends no request and no response, so a swallowed press cannot be noticed
  // afterwards — it has to be avoided beforehand.
  const qf = fs.readFileSync(path.join(SRC, 'quest-flow.js'), 'utf8')
  const at = qf.indexOf('async function readTab')
  const body = qf.slice(at, at + 1400)
  const dismissAt = body.indexOf('dismissArtworkIfCovering()')
  const pressAt = body.indexOf('await tap({ gx: entry.gx, gy: entry.gy }')
  assert.ok(dismissAt > 0, 'the helper is used')
  assert.ok(pressAt > dismissAt, 'and runs before the tab press')
})

test('the constant exists and is long enough to matter', () => {
  const ui = fs.readFileSync(path.join(SRC, 'quest-ui.js'), 'utf8')
  const m = ui.match(/const QUEST_SETTLE_MS = (\d+)/)
  assert.ok(m, 'it is defined')
  assert.ok(Number(m[1]) >= 1000, 'at least a second')
})

console.log('an expedition waits for its own quest')

test('dispatching holds while an expedition quest is unaccepted', () => {
  // Priority alone is not enough: the quest task takes one quest and then sits out a six-second
  // cooldown, and that gap is long enough for a dispatch to leave.  Measured — the fleets went out
  // with the 遠征 daily still unaccepted, so that trip counted for nothing.
  const src = fs.readFileSync(path.join(SRC, 'tasks.js'), 'utf8')
  const at = src.indexOf("id: 'expedition-dispatch'")
  const body = src.slice(at, src.indexOf("id: 'quest'", at))
  assert.match(body, /if \(questWaitingToAccept\(ctx\)\)/, 'the dispatch asks')
  assert.match(body, /return null/, 'and stands down')
})

test('the hold is bounded, so a stuck quest flow cannot stall expeditions', () => {
  const src = fs.readFileSync(path.join(SRC, 'tasks.js'), 'utf8')
  assert.match(src, /const DISPATCH_HOLD_MS = \d+/)
  const m = src.match(/const DISPATCH_HOLD_MS = (\d+)/)
  assert.ok(Number(m[1]) >= 10000, 'long enough for a quest to be accepted')
  assert.ok(Number(m[1]) <= 60000, 'short enough not to starve expeditions')
  assert.match(src, /等待接取远征任务超时，先派远征/)
})

test('only expedition-category quests make the dispatch wait', () => {
  // a 出撃 daily must not hold expeditions back — it is finished by sorties, not by dispatches
  const src = fs.readFileSync(path.join(SRC, 'tasks.js'), 'utf8')
  const at = src.indexOf('function questWaitingToAccept')
  const body = src.slice(at, at + 1600)
  assert.match(body, /Number\(quest\.category\) !== EXPEDITION_CATEGORY/)
  assert.match(body, /quest\.state !== questData\.STATE\.UNSELECTED/, 'only unaccepted ones count')
  // the constant lives beside the helper, not inside it
  assert.match(src, /const EXPEDITION_CATEGORY = 4/)
})

console.log('a whole pass, not one thing at a time')

test('the dispatch sends every ready fleet in one run', () => {
  // Returning one deck at a time freed the client between dispatches and the sortie took it —
  // measured, deck 4 stayed idle because its proposal was still inside the previous cooldown.
  const src = fs.readFileSync(path.join(SRC, 'tasks.js'), 'utf8')
  const at = src.indexOf("id: 'expedition-dispatch'")
  const body = src.slice(at, src.indexOf("id: 'quest'", at))
  assert.match(body, /const ready = \[\]/, 'it collects the ready decks')
  assert.match(body, /flow: \{ type: 'dispatchAll'/, 'and proposes them together')
})

test('the engine knows dispatchAll', () => {
  const src = fs.readFileSync(path.join(SRC, 'engine.js'), 'utf8')
  assert.match(src, /flow\.type === 'dispatchAll'/)
  assert.match(src, /expeditionFlow\.dispatchAll\(flow\.batch\)/)
})

test('dispatchAll stops one bad deck from derailing the rest', () => {
  const src = fs.readFileSync(path.join(SRC, 'expedition-flow.js'), 'utf8')
  const at = src.indexOf('async function dispatchAll')
  const body = src.slice(at, at + 1400)
  assert.match(body, /failed\.push/, 'it records failures')
  const dispatch = src.slice(src.indexOf('async function dispatch('), at)
  assert.match(dispatch, /finally\s*\{\s*if \(result\?\.ok !== true \|\| !options\.stayInList\)/,
    'a failed dispatch returns home even when the next expedition is queued')
  assert.match(dispatch, /await returnToPort\(3, \{ verifiedOnly: true \}\)/,
    'the return action is verified')
})

test('accepting a quest does not shift the rows below it', () => {
  // The quest stays on its row and only changes state; removing it from the local board would move
  // every later index up by one and press the wrong row.  Collecting is the case that removes it.
  const src = fs.readFileSync(path.join(SRC, 'quest-flow.js'), 'utf8')
  const at = src.indexOf('async function runOne')
  const body = src.slice(at, src.indexOf('module.exports', at))
  assert.match(body, /if \(decision\.action === 'claim'\) \{/, 'only a claim removes the row')
  assert.match(body, /state: questData\.STATE\.IN_PROGRESS/, 'an accept just marks it in progress')
})

test('one opening handles several quests', () => {
  const src = fs.readFileSync(path.join(SRC, 'quest-flow.js'), 'utf8')
  const at = src.indexOf('async function runOne')
  const body = src.slice(at, src.indexOf('module.exports', at))
  assert.match(body, /for \(let step = 0; step < \d+/, 'it loops')
  assert.match(body, /本次处理了/, 'and reports the count')
  // the screen is opened once, before the loop
  assert.ok(body.indexOf('refreshQuestList()') < body.indexOf('for (let step'), 'the board is read before the loop')
})

console.log('a batch stays on the expedition list')

test('only the last fleet of a batch returns to the port', () => {
  // Going home and walking back costs about nine seconds per fleet, all of it on screens that are
  // about to be reopened.  The list is already where the next dispatch begins.
  const src = fs.readFileSync(path.join(SRC, 'expedition-flow.js'), 'utf8')
  const at = src.indexOf('async function dispatchAll')
  const body = src.slice(at, src.indexOf('async function dispatchInner', at))
  assert.match(body, /const isLast = index === list\.length - 1/, 'it knows which one is last')
  assert.match(body, /stayInList: !isLast/, 'and stays for the others')
})

test('the port is still reached after the batch, whichever way it ended', () => {
  const src = fs.readFileSync(path.join(SRC, 'expedition-flow.js'), 'utf8')
  const at = src.indexOf('async function dispatchAll')
  const body = src.slice(at, src.indexOf('async function dispatchInner', at))
  assert.match(body, /however the batch ended/, 'it says so')
  assert.match(body, /await returnToPort\(3, \{ verifiedOnly: true \}\)/, 'and confirms the way back')
})

test('a single dispatch still goes home', () => {
  // the old behaviour is right for one fleet: leaving the screens open makes the next independent flow
  // start from the wrong place
  const src = fs.readFileSync(path.join(SRC, 'expedition-flow.js'), 'utf8')
  const at = src.indexOf('async function dispatch(')
  const body = src.slice(at, src.indexOf('async function dispatchAll', at))
  assert.match(body, /options = \{\}/)
  assert.match(body, /!options\.stayInList/)
  assert.match(body, /await returnToPort\(3, \{ verifiedOnly: true \}\)/)
  // waitForDispatch resolves while the client is still fading out of 遠征開始, and the verified
  // return gives up on the first frame it cannot read: wait for the screen before asking
  assert.match(body, /await waitForReturnScreen\(\)/, 'the post-dispatch screen is waited for')
  assert.ok(body.indexOf('waitForReturnScreen()') < body.indexOf('returnToPort(3, { verifiedOnly: true })'),
    'before the verified return decides')
})

test('the list is given a moment before the next row is pressed', () => {
  const src = fs.readFileSync(path.join(SRC, 'expedition-flow.js'), 'utf8')
  const at = src.indexOf('async function dispatchInner')
  const body = src.slice(at, at + 6000)
  assert.match(body, /options\.settleMs \|\| 5000/, 'five seconds after the fleet leaves')
})

console.log('a waiting report is pressed, not waited for')

test('being on the port does not count as having collected the report', () => {
  // While a report is *waiting* the port is exactly what is on screen and the result page is not up
  // yet.  Treating that as "finished" meant the flow pressed nothing and then waited seventeen seconds
  // for an api_req_mission/result that could never arrive.
  const src = fs.readFileSync(path.join(SRC, 'expedition-flow.js'), 'utf8')
  const at = src.indexOf('async function recallInner')
  const body = src.slice(at, src.indexOf('async function clearPendingReports', at))
  const loopAt = body.indexOf('for (let i = 0; i < 4')
  const loop = body.slice(loopAt, loopAt + 2400)
  assert.ok(!/if \(home && !onResult\.ok\)/.test(loop), 'no port-based stop')
  assert.match(loop, /if \(now && poi\.fleetMission\(now\)\.state !== 2\)/, 'the fleet state is the only stop')
})

test('every pass through the loop presses', () => {
  const src = fs.readFileSync(path.join(SRC, 'expedition-flow.js'), 'utf8')
  const at = src.indexOf('async function recallInner')
  const body = src.slice(at, src.indexOf('async function clearPendingReports', at))
  const loopAt = body.indexOf('for (let i = 0; i < 4')
  const loop = body.slice(loopAt, loopAt + 2400)
  // Through `tapPortBlank`: the point is blank on the port and a real control elsewhere, so the
  // press is refused rather than redirected when the screen is not the port.
  assert.match(loop, /tapPortBlank\(\{/, 'it presses the report')
  assert.match(loop, /if \(!pressed\.tapped\) break/, 'and stops when the press is refused')
  assert.match(loop, /pacing\.pause\(2000\)/, 'and gives the press time to land')
})

test('the quest lock ages out, so a stuck run cannot wedge the engine', () => {
  // Measured: the flag stayed set, every tick was refused with "任务流程已在执行", and nothing happened
  // at all until the plugin was reloaded.
  const src = fs.readFileSync(path.join(SRC, 'quest-flow.js'), 'utf8')
  assert.match(src, /let busyUntil = 0/)
  assert.match(src, /const BUSY_STALE_MS = \d+/)
  assert.match(src, /return Date\.now\(\) < busyUntil/, 'the answer is an age, not a bare flag')
  assert.ok(!/busy = true/.test(src), 'no bare flag is set anywhere')
})

console.log('the login screen is not the port')

test('portIsShowing rejects the login screen first', () => {
  // Measured: the flow pressed 母港 six times into the login screen, reported "没能确认回到母港" twice, and
  // then failed the task with "打开任务界面前没能确认在母港" while the game had not been entered at all.
  // The login artwork resembles the port closely enough for the 出撃 template to match, and apiScreen()
  // can still hold "port" from before a client reload.
  const src = fs.readFileSync(path.join(SRC, 'expedition-flow.js'), 'utf8')
  const at = src.indexOf('async function portIsShowing')
  const body = src.slice(at, at + 1600)
  const loginAt = body.indexOf('await gameNotStarted()')
  const buttonAt = body.indexOf('REQUIRED.portSortie')
  assert.ok(loginAt > 0, 'it asks about the login screen')
  assert.ok(buttonAt > 0, 'and looks for the sortie button')
  assert.ok(loginAt < buttonAt, 'the login check comes first')
})

console.log('the second dismissal press is conditional')

test('the confirm dialog is recognised by its button, not its contents', () => {
  // the reward above the button differs from quest to quest, so it cannot be a template
  const qc = fs.readFileSync(path.join(SRC, 'quest-confirm.js'), 'utf8')
  assert.match(qc, /const CONFIRM_RECT = \{ x: 510, y: 585, w: 190, h: 38 \}/)
  assert.match(qc, /quest-confirm-button\.png/)
  const m = qc.match(/const CONFIRM_SCORE = ([\d.]+)/)
  assert.ok(m, 'a threshold is set')
  // measured: 1.0000 on the dialog, 0.0689 on the next best frame
  assert.ok(Number(m[1]) > 0.0689, 'above the best non-match')
  assert.ok(Number(m[1]) < 1, 'below an exact match')
})

test('the second press only happens while the dialog is up', () => {
  // pressing twice regardless lands on the quest list and can accept a quest by accident
  const qf = fs.readFileSync(path.join(SRC, 'quest-flow.js'), 'utf8')
  const at = qf.indexOf('async function dismissConfirm')
  const body = qf.slice(at, qf.indexOf('async function claimReward', at))
  const checkAt = body.indexOf('confirmShowing()')
  const secondAt = body.indexOf('关闭任务确认框 2/2')
  assert.ok(checkAt > 0, 'it looks for the dialog')
  assert.ok(secondAt > 0, 'and has a second press')
  assert.ok(checkAt < secondAt, 'the look comes before the press')
  assert.match(body, /if \(still\.ok\)/, 'the press is behind that check')
})

test('a failed reading means "do not press"', () => {
  const qf = fs.readFileSync(path.join(SRC, 'quest-flow.js'), 'utf8')
  const at = qf.indexOf('async function dismissConfirm')
  const body = qf.slice(at, qf.indexOf('async function claimReward', at))
  assert.match(body, /catch\(\(\) => \(\{ ok: false, score: 0 \}\)\)/, 'a miss falls back to not pressing')
})

/* ------------------------------------------------------------------ *
 * a ship in a dock cannot sail
 * ------------------------------------------------------------------ */

console.log('\n入渠中的舰娘不能出击')

const sortiePlan = require('../src/sortie-plan')

test('the docked ships are the ones poi reports, with their slot', () => {
  const ships = [{ id: 1, name: '甲' }, { id: 2, name: '乙' }, { id: 3, name: '丙' }]
  const docks = [{ id: 1, shipId: 2 }, { id: 2, shipId: 0 }, { id: 3, shipId: 0 }, { id: 4, shipId: 0 }]
  const out = sortiePlan.dockedInFleet(ships, docks)
  assert.deepStrictEqual(out.map(s => s.name), ['乙'], 'only the docked one')
  assert.strictEqual(out[0].slot, 1, 'and it knows which dock holds it')
})

test('an empty dock list, or a fleet with nobody in it, is nobody docked', () => {
  assert.deepStrictEqual(sortiePlan.dockedInFleet([{ id: 1 }], []), [])
  assert.deepStrictEqual(sortiePlan.dockedInFleet([], [{ id: 1, shipId: 5 }]), [])
  // empty dock records are the normal state of the other three slots
  assert.deepStrictEqual(sortiePlan.dockedInFleet([{ id: 1 }], [{ id: 1, shipId: 0 }, { id: 2, shipId: null }]), [])
})

test('a docked ship is not judged by its stale HP — it is a separate gate', () => {
  // decideBeforeSortie keeps its 大破 rule; the sortie flow filters docked ships out of that input.
  // If the dock gate were folded into it, a docked ship would be reported as 大破 instead of
  // "waiting for a repair", and the run would stop instead of waiting.
  const verdict = sortiePlan.decideBeforeSortie({
    ships: [{ id: 1, name: '甲', hp: 1, maxHp: 30 }],
    minCond: 60,
    condFloor: 49,
  })
  assert.strictEqual(verdict.action, 'skip', 'the 大破 rule is unchanged for ships that are really hurt')
  assert.match(verdict.reason, /大破/)
})

test('beforeSortie gates on the dock after the repair pass', () => {
  const at = preflightSrc.indexOf('async function beforeSortie')
  const body = preflightSrc.slice(at, preflightSrc.indexOf('module.exports', at))
  const repairAt = body.indexOf('await repairFleet(')
  const dockAt = body.indexOf('dockedFleetShips(deckId)')
  const readyAt = body.indexOf("action: 'ready'")
  assert.ok(repairAt > 0 && dockAt > 0 && readyAt > 0, 'all three steps are there')
  assert.ok(repairAt < dockAt, 'the repair runs first — it is what puts ships in the dock')
  assert.ok(dockAt < readyAt, 'and the fleet is only ready after the dock gate')
})

test('a rotation caller is told, so it can sail another entry', () => {
  const at = preflightSrc.indexOf('async function beforeSortie')
  const body = preflightSrc.slice(at, preflightSrc.indexOf('module.exports', at))
  const gate = body.slice(body.indexOf('dockedFleetShips(deckId)'))
  assert.match(gate, /if \(options\.allowPending\)/, 'the pending answer comes first')
  assert.match(gate, /pendingIds: ids/, 'with the ids the rotation waits on')
})

test('buckets on means the repair is finished now, not waited out', () => {
  const at = preflightSrc.indexOf('async function beforeSortie')
  const body = preflightSrc.slice(at, preflightSrc.indexOf('module.exports', at))
  const gate = body.slice(body.indexOf('dockedFleetShips(deckId)'))
  assert.match(gate, /policy\.useBucket !== false/, 'only when the player allowed buckets')
  assert.match(gate, /speedUpDockedFleet/, 'and then the repair is sped up')
  const helperAt = preflightSrc.indexOf('async function speedUpDockedFleet')
  const helper = preflightSrc.slice(helperAt, preflightSrc.indexOf('\n}\n', helperAt))
  assert.match(helper, /bucketCount\(\) <= 0/, 'never presses 高速修復 without a bucket in hand')
  assert.match(helper, /speedUpDock/, 'it presses the dock row')
  assert.match(helper, /stillDocked/, 'and checks the press worked before moving on')
})

test('a run started by hand spends nothing and does not block', () => {
  const at = preflightSrc.indexOf('async function beforeSortie')
  const body = preflightSrc.slice(at, preflightSrc.indexOf('module.exports', at))
  const gate = body.slice(body.indexOf('dockedFleetShips(deckId)'))
  const manualAt = gate.indexOf('options.manual')
  const speedAt = gate.indexOf('speedUpDockedFleet')
  assert.ok(manualAt > 0, 'the manual case is handled')
  assert.ok(manualAt < speedAt, 'before any bucket is spent')
  assert.match(gate.slice(manualAt, speedAt), /action: 'repair-pending'/, 'and it reports instead of waiting')
})

test('without a bucket the sortie waits instead of sailing', () => {
  const at = preflightSrc.indexOf('async function beforeSortie')
  const body = preflightSrc.slice(at, preflightSrc.indexOf('module.exports', at))
  const gate = body.slice(body.indexOf('dockedFleetShips(deckId)'))
  assert.match(gate, /waitForShipsRepaired/, 'it waits for those ships')
  assert.match(gate, /入渠中，无法出击/, 'and says so if the wait gives up')
  assert.match(gate, /what: '出击编成'/, 'the log names the right reason for the wait')
})

test('the speed-up presses the measured dock row', () => {
  assert.match(dockSrc, /async function speedUpDock\(slot, label, options = \{\}\)/)
  assert.match(dockSrc, /gy: DOCK_UI\.slot1\.gy \+ \(row - 1\) \* DOCK_UI\.slotPitch/, 'same arithmetic as a docking')
  assert.match(dockSrc, /DOCK_UI\.confirm2/, 'the confirmation dialog is the same one')
})

console.log(`\n${passed} tests passed`)

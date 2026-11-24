const assert = require('assert')
const fs = require('fs')
const path = require('path')

const farmFlow = require('../src/farm-flow')
const SRC = path.join(__dirname, '..', 'src')
const ROOT = path.join(__dirname, '..')

let passed = 0
function test(name, fn) {
  fn()
  passed += 1
  console.log(`  ok  ${name}`)
}

console.log('偷资源（刷喷火）')

test('the road dials are turned and the reload dial is left alone', () => {
  // 進撃 leads through N compasses before the resource node and one after it; the loot is banked by
  // the time that last one appears, so that is the dial to stop at.  N is 1 on 2-1 and 2 on 2-4.
  const sf = fs.readFileSync(path.join(SRC, 'sortie-flow.js'), 'utf8')
  const at = sf.indexOf('async function waitForFarmCompass')
  assert.ok(at > 0, 'the configurable-dial variant exists')
  const body = sf.slice(at, sf.indexOf('async function waitForSecondCompass', at))
  assert.match(body, /waitForCompassAppearance/, 'it watches for dials')
  assert.match(body, /罗盘 \$\{i\}（资源点之前）/, 'it turns each road dial')
  assert.match(body, /dials: total \+ 1/, 'and reports the reload dial')
  assert.match(body, /tapped: total/, 'and how many were pressed')
  // one tap expression in a loop: the same press is repeated for each road dial
  const taps = (body.match(/await tap\(/g) || []).length
  assert.strictEqual(taps, 1, 'a single tap site, driven by the loop')
  assert.match(sf, /return waitForFarmCompass\(1, timeoutMs\)/, 'the old 2-1 name still means one dial')
  const call = sf.slice(sf.indexOf('if (options.farmStop)'), sf.indexOf('if (options.farmStop)') + 500)
  assert.match(call, /waitForFarmCompass\(options\.farmCompassTaps/, 'the map decides how many dials to turn')
})

test('it reloads the game iframe, as poi\'s 重新载入游戏 does', () => {
  // poi's menu has 刷新游戏页面 (outer webContents reload) and 重新载入游戏 (reload the game canvas
  // iframe). The player wants the second — reloading the outer page just looks like a plain refresh.
  const br = fs.readFileSync(path.join(SRC, 'bridge.js'), 'utf8')
  const at = br.indexOf('async function reloadGame')
  assert.ok(at > 0, 'the function exists')
  const body = br.slice(at, at + 1400)
  assert.match(body, /getElementById\('htmlWrap'\)/, 'it finds the game canvas')
  assert.match(body, /contentWindow\.location\.reload\(\)/, 'and reloads that iframe')
  assert.match(body, /getElementById\('game_frame'\)/, 'handling the embedded client too')
  assert.ok(!/wc\.reload\(/.test(body), 'it does not reload the outer page')
  assert.ok(!/reloadIgnoringCache/.test(body), 'nor the cache-busting variant')
})

test('the flow reloads the client instead of turning the compass', () => {
  const ff = fs.readFileSync(path.join(SRC, 'farm-flow.js'), 'utf8')
  assert.match(ff, /bridge\.reloadGame\(\)/, 'it reloads the client')
  assert.match(ff, /'reload'/, 'and only after the sortie reported the resource point')
  assert.ok(!/compassTap\(\)/.test(ff), 'it never taps the dial itself')
})

test('a reload is followed by a login wait', () => {
  const ff = fs.readFileSync(path.join(SRC, 'farm-flow.js'), 'utf8')
  // search from the call site, not from the constant's declaration at the top of the file
  const reloadAt = ff.indexOf('bridge.reloadGame()')
  const loginAt = ff.indexOf('waitForLogin()', reloadAt)
  const waitAt = ff.indexOf('pacing.pause(RELOAD_WAIT_MS)', reloadAt)
  assert.ok(reloadAt > 0 && waitAt > 0 && loginAt > 0, 'all three steps exist')
  assert.ok(reloadAt < waitAt, 'the wait follows the reload')
  assert.ok(waitAt < loginAt, 'and the login attempt follows the wait')
  // ten seconds is what the player specified
  assert.match(ff, /const RELOAD_WAIT_MS = 10000/)
})

test('login is proven by fleet data, not by a template', () => {
  const ff = fs.readFileSync(path.join(SRC, 'farm-flow.js'), 'utf8')
  const at = ff.indexOf('async function waitForLogin')
  const body = ff.slice(at, at + 1200)
  assert.match(body, /poi\.getFleets\(\)/, 'it asks for fleets')
  assert.match(body, /clickGameStart/, 'and presses 開始 when there are none')
})

test('the old session is forgotten before the reload', () => {
  // Measured: poi's store still reported four fleets right after the canvas restarted, so getFleets()
  // said "already logged in" and 開始 was never pressed. The session flag is what makes the wait work.
  const ff = fs.readFileSync(path.join(SRC, 'farm-flow.js'), 'utf8')
  const forgetAt = ff.indexOf('poi.forgetSession()')
  const reloadAt = ff.indexOf('bridge.reloadGame()')
  assert.ok(forgetAt > 0, 'it forgets the session')
  assert.ok(reloadAt > 0, 'and reloads')
  assert.ok(forgetAt < reloadAt, 'forgetting first')
})

test('the farm task outranks an ordinary sortie', () => {
  // a farming cycle *is* a sortie, so anything that starts one has to stand aside
  const tasks = fs.readFileSync(path.join(SRC, 'tasks.js'), 'utf8')
  const farmAt = tasks.indexOf("id: 'farm'")
  const farmPri = Number((tasks.slice(farmAt, farmAt + 400).match(/priority: (\d+)/) || [])[1])
  const sortieAt = tasks.indexOf("id: 'sortie'")
  const sortiePri = Number((tasks.slice(sortieAt, sortieAt + 400).match(/priority: (\d+)/) || [])[1])
  assert.ok(farmPri > 0 && sortiePri > 0, 'both have a priority')
  assert.ok(farmPri < sortiePri, 'the farm runs first')
})

test('nothing else runs during a farm cycle', () => {
  const engine = fs.readFileSync(path.join(SRC, 'engine.js'), 'utf8')
  assert.match(engine, /\['特殊出击', require\('\.\/farm-flow'\)\]/, 'it is in the busy list')
  const ff = fs.readFileSync(path.join(SRC, 'farm-flow.js'), 'utf8')
  assert.match(ff, /function isBusy\(\)/, 'and offers the name the engine looks for')
})

test('the setting exists and is off by default', () => {
  const settings = fs.readFileSync(path.join(SRC, 'settings.js'), 'utf8')
  const at = settings.indexOf('farm: {')
  assert.ok(at > 0, 'the block exists')
  const body = settings.slice(at, at + 200)
  assert.match(body, /enabled: false/, 'off by default: it reloads the whole page')
  assert.match(body, /maxCycles: 0/, 'and runs until stopped')
})

test('the map is 2-1', () => {
  const ff = fs.readFileSync(path.join(SRC, 'farm-flow.js'), 'utf8')
  assert.match(ff, /const FARM_MAP = \{ world: 2, mapIndex: 0 \}/)
})

test('the material farm is fixed to 2-4 and shares the same flow', () => {
  assert.deepStrictEqual(
    { world: farmFlow.MATERIAL_MAP.world, mapIndex: farmFlow.MATERIAL_MAP.mapIndex },
    { world: 2, mapIndex: 3 },
  )
  assert.strictEqual(farmFlow.resolveMap('material').id, '2-4')
  assert.strictEqual(farmFlow.resolveMap('material').compassTaps, 2, '2-4 turns two dials')
  assert.strictEqual(farmFlow.resolveMap('spray').compassTaps, 1, '2-1 still turns one')
  assert.strictEqual(farmFlow.resolveMap('spray').id, '2-1')
  assert.strictEqual(farmFlow.resolveMap(), farmFlow.FARM_MAPS.spray, 'old callers keep 2-1')
  const ff = fs.readFileSync(path.join(SRC, 'farm-flow.js'), 'utf8')
  assert.match(ff, /world: target\.world[\s\S]{0,80}mapIndex: target\.mapIndex/, 'the proposal map is what gets sailed')
  assert.match(ff, /farmCompassTaps: target\.compassTaps/, 'the dial count is passed to the sortie flow')
})

test('both resource maps force 単縦陣, whatever the ordinary plan says', () => {
  const plan = require('../src/sortie-plan')
  const sortieUi = require('../src/sortie-ui')
  assert.strictEqual(sortieUi.FORMATIONS[1], '単縦陣')
  assert.strictEqual(farmFlow.FARM_FORMATION, 1)
  assert.strictEqual(farmFlow.resolveMap('spray').formation, 1)
  assert.strictEqual(farmFlow.resolveMap('material').formation, 1)
  assert.strictEqual(farmFlow.resolveMap({ world: 2, mapIndex: 1 }).formation, 1, 'custom farms too')
  assert.strictEqual(
    plan.formationForNode(
      { nodes: [{ formation: 5 }], formation: 1, forceFormation: true },
      1,
    ),
    1,
    'the forced formation wins over the saved per-node plan',
  )
  const ff = fs.readFileSync(path.join(SRC, 'farm-flow.js'), 'utf8')
  assert.match(ff, /forceFormation: true/, 'the override is passed to the sortie flow')
})

test('resource runs use 25% bucket repair, allow 大破 advance and ignore morale', () => {
  assert.strictEqual(farmFlow.FARM_REPAIR_BELOW, 25)
  assert.strictEqual(farmFlow.FARM_USE_BUCKET, true, 'always use a bucket here')
  const ff = fs.readFileSync(path.join(SRC, 'farm-flow.js'), 'utf8')
  const at = ff.indexOf('const ran = await sortieFlow.runSortie')
  const body = ff.slice(at, ff.indexOf('// A retreat is a normal ending', at))
  assert.match(body, /allowTaihaAdvance: true/, 'only this flow opts into 大破 advance')
  assert.match(body, /ignoreMorale: true/, 'and only this flow ignores the morale floor')
  assert.match(body, /repairBelow: FARM_REPAIR_BELOW/)
  assert.match(body, /useBucket: FARM_USE_BUCKET/)
  const settings = fs.readFileSync(path.join(SRC, 'settings.js'), 'utf8')
  assert.match(settings, /repairBelow: 50/, 'ordinary sorties keep their own threshold')
})

test('ordinary sorties keep the 大破 retreat rule', () => {
  const sf = fs.readFileSync(path.join(SRC, 'sortie-flow.js'), 'utf8')
  assert.match(sf, /allowTaihaAdvance = options\.allowTaihaAdvance === true/, 'only an explicit opt-in')
  const at = sf.indexOf('const decision = sortiePlan.decideAfterBattle')
  const body = sf.slice(at, at + 500)
  assert.match(body, /guardTaiha: guardOn && !allowTaihaAdvance/, 'the guard is off only for resource runs')
  assert.match(body, /action === 'retreat'/, 'and the normal retreat path stays')
})

test('a zero morale floor lets a tired fleet sail, while ordinary settings still refuse', () => {
  const plan = require('../src/sortie-plan')
  const ships = [{ name: '测试舰', hp: 10, maxHp: 10 }]
  assert.strictEqual(
    plan.decideBeforeSortie({ ships, minCond: 5, condFloor: 49 }).action,
    'skip',
    'ordinary sorties still honour moraleMin',
  )
  assert.strictEqual(
    plan.decideBeforeSortie({ ships, minCond: 5, condFloor: 0 }).action,
    'sortie',
    'resource runs at any morale',
  )
  const sf = fs.readFileSync(path.join(SRC, 'sortie-flow.js'), 'utf8')
  assert.match(sf, /const ignoreMorale = options\.ignoreMorale === true/)
  assert.match(sf, /condFloor = ignoreMorale\s*\? 0/, 'the opt-in is what sets the floor to zero')
})

test('a formation screen after 進撃 reloads at once', () => {
  const sf = fs.readFileSync(path.join(SRC, 'sortie-flow.js'), 'utf8')
  const waitAt = sf.indexOf('async function waitForFarmCompass')
  const waitBody = sf.slice(waitAt, sf.indexOf('async function waitForSecondCompass', waitAt))
  assert.match(waitBody, /watchFormation/, 'the farm watcher can see the formation screen')
  assert.match(waitBody, /action: 'formation'/, 'and reports it as its own state')

  const farmAt = sf.indexOf('if (options.farmStop)')
  const farmBody = sf.slice(farmAt, farmAt + 2200)
  assert.match(farmBody, /watchFormation: true/, 'resource runs turn that watcher on')
  assert.match(farmBody, /dial\.action === 'formation'/, 'the state is handled')
  assert.match(farmBody, /检测到阵型选择界面/, 'with the reason in the log')
  assert.match(farmBody, /action: 'reload'/, 'without pressing a formation')

  assert.match(
    sf,
    /进击后检测到阵型选择界面/,
    'ordinary sorties name the same condition if 大破 is present after 進撃',
  )
})

test('a compass timeout reloads instead of falling back to the ordinary sortie', () => {
  const sf = fs.readFileSync(path.join(SRC, 'sortie-flow.js'), 'utf8')
  const at = sf.indexOf('if (options.farmStop)')
  const body = sf.slice(at, at + 3000)
  assert.match(body, /if \(dial\.ok\)/, 'the happy path is still here')
  assert.match(body, /等待罗盘超时/, 'the timeout is reported')
  assert.match(body, /action: 'reload'/, 'and it asks the engine to reload')
  assert.match(body, /compassTimeout: true/, 'marked as a timeout, not a banked resource point')
  assert.ok(!/按普通流程继续/.test(body), 'it no longer taps its way through an unreadable screen')
})

test('a farm cycle clears a covering expedition report before looking at the port', () => {
  const ff = fs.readFileSync(path.join(SRC, 'farm-flow.js'), 'utf8')
  const at = ff.indexOf('async function runOneCycle')
  const body = ff.slice(at, ff.indexOf('async function runFarm', at))
  const clearAt = body.indexOf('clearPortOverlays(')
  const portAt = body.indexOf('await expeditionFlow.portIsShowing()')
  assert.ok(clearAt > 0 && portAt > clearAt, 'the taps happen before the port test')
  assert.match(body.slice(clearAt, clearAt + 160), /knownCovered: true/, 'blind taps, for artwork no template knows')
  assert.match(body.slice(clearAt, clearAt + 160), /tries: 6/, 'enough taps for a full-screen report')
})

test('the engine has an expedition-only window for the farm gap', () => {
  const engine = fs.readFileSync(path.join(SRC, 'engine.js'), 'utf8')
  const at = engine.indexOf('async runExpeditionGap()')
  assert.ok(at > 0, 'the window exists')
  const body = engine.slice(at, engine.indexOf('async runProposal(proposal)', at))
  assert.match(body, /collectProposals\(\)/, 'it uses the same task evaluation as a normal tick')
  assert.match(body, /'expedition-refresh'/, 'refresh is included')
  assert.match(body, /'expedition-recall'/, 'report collection is included')
  assert.match(body, /'expedition-dispatch'/, 'dispatch is included')
  assert.ok(!/expedition-sparkle/.test(body), 'sparkling never hijacks the gap')
  assert.match(body, /runProposalInner\(proposal\)/, 'the normal flow and cooldowns are reused')
  assert.ok(!/flowBusy = false/.test(body), 'the farm flow keeps its exclusive lock')
  assert.match(body, /Date\.now\(\) < this\.backoffUntil/, 'an error stops the rest of the window')
})

test('the farm loop hands every between-cycle gap to the expedition tasks', () => {
  const ff = fs.readFileSync(path.join(SRC, 'farm-flow.js'), 'utf8')
  const helperAt = ff.indexOf('async function yieldToExpedition()')
  assert.ok(helperAt > 0, 'the helper exists')
  const helper = ff.slice(helperAt, ff.indexOf('async function runOneCycle', helperAt))
  assert.match(helper, /engine\s*\.runExpeditionGap\(\)/, 'it calls the engine window')
  const loopAt = ff.indexOf('async function runFarm')
  const loop = ff.slice(loopAt, ff.indexOf('module.exports', loopAt))
  const yieldAt = loop.indexOf('await yieldToExpedition()')
  assert.ok(yieldAt > 0, 'the loop yields')
  assert.ok(loop.indexOf('lastOutcome = outcome') < yieldAt, 'only after a successful cycle')
  assert.ok(yieldAt < loop.indexOf("outcome.action === 'retreat'"), 'including after a retreat')
})

test('the engine picks the map from the proposal and counts material cycles', () => {
  const engine = fs.readFileSync(path.join(SRC, 'engine.js'), 'utf8')
  assert.match(engine, /flow\.type === 'farmMaterials'/)
  assert.match(engine, /map: flow\.type === 'farmMaterials' \? 'material' : 'spray'/)
  assert.match(engine, /proposal\.taskId === 'farmMaterials'/)
  assert.match(engine, /counters\.materialCycles \+= Number\(result\.cycles\)/)
})

test('material farming has its own settings and task', () => {
  const settings = fs.readFileSync(path.join(SRC, 'settings.js'), 'utf8')
  assert.match(settings, /farmMaterials: \{[\s\S]{0,120}enabled: false/)
  const tasks = fs.readFileSync(path.join(SRC, 'tasks.js'), 'utf8')
  assert.match(tasks, /id: 'farmMaterials'/)
  assert.match(tasks, /map: 'material'/)
  assert.match(tasks, /ctx\.counters\.materialCycles \|\| 0\) >= runs/)
})

test('a retreat is a normal ending, not a failure', () => {
  // The player's rule: a 大破 that never pressed 進撃 is handled like any other sortie — retreat, repair,
  // go again. Treating it as an error stopped the whole farming loop.
  const ff = fs.readFileSync(path.join(SRC, 'farm-flow.js'), 'utf8')
  const at = ff.indexOf('async function runOneCycle')
  const body = ff.slice(at, ff.indexOf('async function runFarm', at))
  assert.match(body, /ran\.action === 'retreat'/, 'it knows the retreat action')
  assert.match(body, /action: 'retreat'/, 'and reports it as a normal outcome')
  assert.ok(!/'taiha'/.test(body), 'taiha is a battle state, not an action')
})

test('an emergency stop still ends the loop', () => {
  // `abort` means a 大破 was seen after 進撃 and the whole plugin is halted; looping would be wrong
  const ff = fs.readFileSync(path.join(SRC, 'farm-flow.js'), 'utf8')
  const at = ff.indexOf('async function runOneCycle')
  const body = ff.slice(at, ff.indexOf('async function runFarm', at))
  assert.match(body, /ran\.action === 'abort'/)
  assert.match(body, /紧急停止/)
})

test('a retreat hands over to the repair task, with a wait', () => {
  // This flow holds the client for a whole cycle and the engine skips other tasks meanwhile, so the
  // repair only happens if this flow stands down for a moment.
  const ff = fs.readFileSync(path.join(SRC, 'farm-flow.js'), 'utf8')
  const at = ff.indexOf('async function runFarm')
  const body = ff.slice(at, at + 2200)
  assert.match(body, /outcome\.action === 'retreat'/, 'the retreat path exists')
  assert.match(body, /RETREAT_HOLD_MS/, 'and it waits')
  assert.match(body, /continue/, 'then carries on rather than returning')
  const m = ff.match(/const RETREAT_HOLD_MS = (\d+)/)
  assert.ok(m, 'the hold is declared')
  assert.ok(Number(m[1]) >= 10000, 'long enough for a repair to start')
})

test('the repair task outranks the farm', () => {
  const tasks = fs.readFileSync(path.join(SRC, 'tasks.js'), 'utf8')
  const repairAt = tasks.indexOf("id: 'sortie-repair'")
  const repairPri = Number((tasks.slice(repairAt, repairAt + 400).match(/priority: (\d+)/) || [])[1])
  const farmAt = tasks.indexOf("id: 'farm'")
  const farmPri = Number((tasks.slice(farmAt, farmAt + 400).match(/priority: (\d+)/) || [])[1])
  assert.ok(repairPri < farmPri, 'repair runs first, so the fleet is mended before the next cycle')
})

console.log(`\n${passed} tests passed`)

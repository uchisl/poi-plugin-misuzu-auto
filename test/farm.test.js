const assert = require('assert')
const fs = require('fs')
const path = require('path')

const SRC = path.join(__dirname, '..', 'src')
const ROOT = path.join(__dirname, '..')

let passed = 0
function test(name, fn) {
  fn()
  passed += 1
  console.log(`  ok  ${name}`)
}

console.log('偷资源（刷喷火）')

test('the first dial is turned and the second is left alone', () => {
  // 進撃 leads through one compass before the resource node and another after it; the loot is banked by
  // the time the second one appears, so that is the dial to stop at.
  const sf = fs.readFileSync(path.join(SRC, 'sortie-flow.js'), 'utf8')
  const at = sf.indexOf('async function waitForSecondCompass')
  assert.ok(at > 0, 'the two-dial variant exists')
  const body = sf.slice(at, sf.indexOf('async function playNode', at))
  assert.match(body, /waitForCompassAppearance/, 'it watches for dials')
  assert.match(body, /罗盘 1（资源点之前）/, 'it turns the first one')
  assert.match(body, /dials: 2/, 'and expects two')
  // exactly one tap in the whole function: the first dial
  const taps = (body.match(/await tap\(/g) || []).length
  assert.strictEqual(taps, 1, 'only the first dial is pressed')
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
  assert.ok(!/compassTap/.test(ff), 'it never taps the dial itself')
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
  assert.match(engine, /\['偷资源', require\('\.\/farm-flow'\)\]/, 'it is in the busy list')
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

console.log(`\n${passed} tests passed`)

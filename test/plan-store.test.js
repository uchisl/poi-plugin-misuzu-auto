'use strict'

/**
 * Quest plan cache now lives in its own atomically written file, and plain config writes
 * are coalesced.  These checks pin both behaviours down.
 */

const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanauto-plans-'))
process.env.KAN_AUTO_DATA_DIR = dir
process.env.KAN_AUTO_FLUSH_MS = '0'

const planStore = require('../src/plan-store')
const { Settings, CONFIG_ROOT } = require('../src/settings')

let passed = 0
function test(name, body) {
  body()
  passed += 1
  console.log(`  ok  ${name}`)
}

const store = new Settings()
test('plan data goes to the plan file, not to poi config', () => {
  const writes = []
  store.configOverride = {
    data: {},
    get(key, fallback) { return key in this.data ? this.data[key] : fallback },
    set(key, value) { writes.push([key, value]); this.data[key] = value },
    delete(key) { delete this.data[key] },
  }
  Object.defineProperty(store, 'config', { get: () => store.configOverride, configurable: true })
  store.writeData('questPlans_abc', { k: 'v' })
  assert.deepEqual(writes, [], 'plan cache must not be written to config.cson')
  assert.deepEqual(planStore.read('abc'), { k: 'v' })
  const file = planStore.filePath()
  assert.ok(fs.existsSync(file))
  assert.ok(!fs.existsSync(file + '.tmp'), 'atomic write leaves no tmp file')
  assert.deepEqual(store.readData('questPlans_abc', {}), { k: 'v' })
})

test('an old plan cache in config is migrated out once', () => {
  const legacy = new Settings()
  const deleted = []
  legacy.configOverride = {
    data: { [CONFIG_ROOT]: { questPlans_old: { a: 1 }, other: true } },
    get(key, fallback) { return key in this.data ? this.data[key] : fallback },
    set(key, value) { this.data[key] = value },
    delete(key) { deleted.push(key); delete this.data[key] },
  }
  Object.defineProperty(legacy, 'config', { get: () => legacy.configOverride, configurable: true })
  assert.deepEqual(legacy.readData('questPlans_old', {}), { a: 1 })
  assert.ok(planStore.has('old'))
  assert.deepEqual(deleted, [`${CONFIG_ROOT}.questPlans_old`])
})

test('plain data writes are debounced and flushed once', () => {
  process.env.KAN_AUTO_FLUSH_MS = '1200'
  const pending = new Settings()
  const calls = []
  pending.configOverride = {
    get(key, fallback) { return fallback },
    set(key, value) { calls.push([key, value]) },
  }
  Object.defineProperty(pending, 'config', { get: () => pending.configOverride, configurable: true })
  pending.scheduleSet('plugin.kanauto.a', 1)
  pending.scheduleSet('plugin.kanauto.a', 2)
  pending.scheduleSet('plugin.kanauto.b', 3)
  assert.equal(calls.length, 0, 'writes are held until flush')
  assert.equal(pending.flush(), true)
  assert.deepEqual(calls, [['plugin.kanauto.a', 2], ['plugin.kanauto.b', 3]])
  assert.equal(pending.flush(), false)
  pending.scheduleSet('plugin.kanauto.a', 4)
  process.env.KAN_AUTO_FLUSH_MS = '0'
  assert.equal(pending.flush(), true)
  assert.deepEqual(calls[calls.length - 1], ['plugin.kanauto.a', 4])
  pending.scheduleSet('plugin.kanauto.a', 5)
  assert.equal(calls.length, 4, 'FLUSH_MS=0 writes immediately')
  assert.deepEqual(calls[calls.length - 1], ['plugin.kanauto.a', 5])
})

try {
  fs.rmSync(dir, { recursive: true, force: true })
  planStore.resetCache()
} catch (_) {}
console.log(`\n${passed} tests passed`)

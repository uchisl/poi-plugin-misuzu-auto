'use strict'

/**
 * Daily config snapshots: one per day on first run, a new one at midnight while poi keeps
 * running, newest 10 kept, damaged/small files never take a slot.
 */

const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kanauto-backup-'))
const source = path.join(root, 'config.cson')
const body = 'poi:\n  a: 1\n' + '# ' + 'x'.repeat(400) + '\n'
fs.writeFileSync(source, body)

const backup = require('../src/config-backup')

let passed = 0
function test(name, bodyFn) {
  bodyFn()
  passed += 1
  console.log(`  ok  ${name}`)
}

const dir = backup.backupsDir(root)

test('first run of the day writes one dated copy', () => {
  const now = new Date(2026, 11, 25, 7, 30, 0)
  const first = backup.backupDaily({ root, now })
  assert.equal(first.created, true)
  assert.equal(path.basename(first.path), 'config-2026-12-25.cson')
  assert.equal(first.bytes, Buffer.byteLength(body))
  assert.equal(fs.readFileSync(first.path, 'utf8'), body)
  assert.ok(!fs.existsSync(first.path + '.tmp'))
})

test('second run the same day leaves the existing copy alone', () => {
  const now = new Date(2026, 11, 25, 22, 0, 0)
  const again = backup.backupDaily({ root, now })
  assert.equal(again.created, false)
  assert.equal(again.reason, 'exists')
  assert.equal(fs.readFileSync(path.join(dir, 'config-2026-12-25.cson'), 'utf8'), body)
})

test('tiny or missing config is not saved', () => {
  const tinyRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kanauto-backup-tiny-'))
  const res = backup.backupDaily({ root: tinyRoot, now: new Date(2026, 11, 25) })
  assert.equal(res.created, false)
  assert.equal(res.reason, 'error')
  fs.writeFileSync(path.join(tinyRoot, 'config.cson'), 'a: 1\n')
  const small = backup.backupDaily({ root: tinyRoot, now: new Date(2026, 11, 25) })
  assert.equal(small.created, false)
  assert.equal(small.reason, 'too-small')
  assert.ok(!fs.existsSync(path.join(tinyRoot, backup.DIR_NAME)))
  fs.rmSync(tinyRoot, { recursive: true, force: true })
})

test('only the newest 10 dated copies are kept', () => {
  const oldRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kanauto-backup-prune-'))
  fs.writeFileSync(path.join(oldRoot, 'config.cson'), body)
  const oldDir = backup.backupsDir(oldRoot)
  fs.mkdirSync(oldDir, { recursive: true })
  for (let day = 1; day <= 12; day += 1) {
    fs.writeFileSync(path.join(oldDir, `config-2026-11-${String(day).padStart(2, '0')}.cson`), body)
  }
  const res = backup.backupDaily({ root: oldRoot, now: new Date(2026, 11, 25) })
  assert.equal(res.created, true)
  const names = fs.readdirSync(oldDir).filter(n => backup.FILE_RE ? backup.FILE_RE.test(n) : /^config-/.test(n)).sort()
  assert.equal(names.length, 10)
  assert.ok(!names.includes('config-2026-11-01.cson'))
  assert.ok(!names.includes('config-2026-11-03.cson'))
  assert.ok(names.includes('config-2026-11-04.cson'))
  assert.ok(names.includes('config-2026-12-25.cson'))
  fs.rmSync(oldRoot, { recursive: true, force: true })
})

test('midnight rollover saves the new day and reschedules itself', () => {
  const rollRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kanauto-backup-roll-'))
  fs.writeFileSync(path.join(rollRoot, 'config.cson'), body)
  let clock = new Date(2026, 11, 25, 23, 59, 0)
  const timeouts = []
  const intervals = []
  const stop = backup.startDailyBackup({
    root: rollRoot,
    now: () => clock,
    setTimeout: (fn, ms) => { timeouts.push({ fn, ms }); return timeouts.length },
    clearTimeout: () => {},
    setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length },
    clearInterval: () => {},
  })
  const rollDir = backup.backupsDir(rollRoot)
  assert.equal(stop.initial.created, true)
  assert.ok(fs.existsSync(path.join(rollDir, 'config-2026-12-25.cson')))
  assert.equal(timeouts.length, 1)
  assert.equal(timeouts[0].ms, 61000, '23:59:00 waits until 00:00:01')

  clock = new Date(2026, 11, 26, 0, 0, 1)
  timeouts[0].fn()
  assert.ok(fs.existsSync(path.join(rollDir, 'config-2026-12-26.cson')), 'midnight timer writes the new day')
  assert.equal(timeouts.length, 2, 'midnight re-arms for the next day')
  assert.equal(timeouts[1].ms, 86400000)

  // A clock jump/sleep wakes the periodic check instead of the midnight timer.
  clock = new Date(2026, 11, 26, 0, 20, 0)
  intervals[0].fn()
  assert.equal(intervals[0].ms, backup.CHECK_MS)

  stop()
  fs.writeFileSync(path.join(rollRoot, 'config.cson'), body + 'poi2:\n  b: 2\n')
  clock = new Date(2026, 11, 26, 0, 40, 0)
  intervals[0].fn()
  fs.rmSync(rollRoot, { recursive: true, force: true })
})

try {
  fs.rmSync(root, { recursive: true, force: true })
} catch (_) {}
console.log(`\n${passed} tests passed`)

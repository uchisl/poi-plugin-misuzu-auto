'use strict'

const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { guardConfig, QUARANTINE_PREFIX } = require('../src/config-guard')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanauto-guard-'))
const configPath = path.join(dir, 'config.cson')
const big = 'poi:\n  misc:\n    key: value\n' + '# padding\n'.repeat(40)

function cfgWith(settings) {
  const data = settings ? { 'plugin.kanauto': { settings } } : {}
  return { get(pathname) { return data[pathname] } }
}

function quarantines() {
  return fs.readdirSync(dir).filter(name => name.startsWith(QUARANTINE_PREFIX)).sort()
}

// 1. missing settings + a real config file → raw copy kept
fs.writeFileSync(configPath, big)
const r1 = guardConfig({ cfg: cfgWith(null), dir, now: new Date(2026, 11, 25, 5, 56, 45).getTime() })
assert.equal(r1.copied, true)
assert.equal(r1.reason, 'settings-missing')
assert.equal(fs.readFileSync(r1.path, 'utf8'), big)
assert.match(path.basename(r1.path), /^config\.cson\.crash-20261225-055645$/)

// 2. same content is not copied twice
const r2 = guardConfig({ cfg: cfgWith(null), dir, now: Date.now() })
assert.equal(r2.copied, false)
assert.equal(r2.reason, 'already-saved')
assert.equal(quarantines().length, 1)

// 3. settings present in memory → nothing to do
const r3 = guardConfig({ cfg: cfgWith({ master: true }), dir })
assert.equal(r3.copied, false)
assert.equal(r3.reason, 'settings-present')

// 4. no file / tiny file (fresh install) → skip
fs.unlinkSync(configPath)
assert.equal(guardConfig({ cfg: cfgWith(null), dir }).reason, 'no-file')
fs.writeFileSync(configPath, 'poi: {}\n')
assert.equal(guardConfig({ cfg: cfgWith(null), dir }).reason, 'too-small')

// 5. pruning keeps only the newest `keep` copies
fs.writeFileSync(configPath, big + '# v2\n')
const keep = 2
guardConfig({ cfg: cfgWith(null), dir, keep, now: new Date(2026, 11, 25, 6, 0, 1).getTime() })
fs.writeFileSync(configPath, big + '# v3\n')
guardConfig({ cfg: cfgWith(null), dir, keep, now: new Date(2026, 11, 25, 6, 0, 2).getTime() })
fs.writeFileSync(configPath, big + '# v4\n')
guardConfig({ cfg: cfgWith(null), dir, keep, now: new Date(2026, 11, 25, 6, 0, 3).getTime() })
const left = quarantines()
assert.equal(left.length, keep)
assert.deepEqual(left, ['config.cson.crash-20261225-060002', 'config.cson.crash-20261225-060003'])

// 6. missing cfg (not running in poi) is safe
assert.equal(guardConfig({ cfg: null, dir }).copied, false)

fs.rmSync(dir, { recursive: true, force: true })
console.log('2 tests passed')

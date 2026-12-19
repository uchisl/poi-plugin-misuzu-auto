'use strict'

/**
 * Checks that a removed setting cannot come back from an old config.
 *
 * The settings merge is "defaults, then whatever was stored", so a stored field always
 * wins.  A field that is removed from `DEFAULTS` therefore keeps overriding its
 * replacement forever unless it is deleted on the way in — which is exactly what happened
 * with `safety.clickJitter`, whose stale value silently undid the new pacing defaults.
 */

const assert = require('assert')
const { settings, DEFAULTS } = require('../src/settings')

let passed = 0
function test(name, body) {
  body()
  passed += 1
  console.log(`  ok  ${name}`)
}

console.log('obsolete settings')

test('a removed nested field is not resurrected by save()', () => {
  const saved = settings.get()
  try {
    // an old panel screen hands back the object it was opened with
    const legacy = {
      ...saved,
      safety: { ...saved.safety, clickJitter: 2, intervalSpread: 0.35, minDelay: 900, maxDelay: 1000 },
      expedition: { ...saved.expedition, autoResupply: false },
    }
    const result = settings.save(legacy)
    assert.ok(!('minDelay' in result.safety) && !('maxDelay' in result.safety))
    assert.ok(!('autoResupply' in result.expedition))
    assert.strictEqual(result.sortie.autoResupply, saved.sortie.autoResupply)
    assert.ok(!('clickJitter' in result.safety), 'clickJitter came back from an old save')
  } finally {
    settings.save(saved)
  }
})

test('the new field keeps its default when an old one is offered instead', () => {
  const saved = settings.get()
  try {
    const legacy = { ...saved, safety: { clickJitter: 99 } }
    const result = settings.save(legacy)
    assert.strictEqual(result.safety.clickRadius, DEFAULTS.safety.clickRadius)
    assert.strictEqual(result.safety.intervalSpread, DEFAULTS.safety.intervalSpread)
  } finally {
    settings.save(saved)
  }
})

test('a clean saved object is left alone', () => {
  const saved = settings.get()
  try {
    const clean = {
      ...saved,
      safety: { ...saved.safety, clickRadius: 8, intervalSpread: 0.2 },
    }
    const result = settings.save(clean)
    assert.strictEqual(result.safety.clickRadius, 8, 'a deliberate radius must survive')
    assert.strictEqual(result.safety.intervalSpread, 0.2)
  } finally {
    settings.save(saved)
  }
})

test('settings.get() has no obsolete keys after a reload', () => {
  // A fresh read is what the plugin does on start.
  settings.cache = null
  const fresh = settings.get()
  assert.ok(!('clickJitter' in fresh.safety), 'a fresh read still carries clickJitter')
  assert.strictEqual(fresh.safety.intervalSpread, DEFAULTS.safety.intervalSpread)
})

console.log(`\n${passed} tests passed`)

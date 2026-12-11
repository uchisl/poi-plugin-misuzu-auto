'use strict'

/**
 * Unit tests for src/domain.js — the projection of poi's slices the tasks read.
 *
 * The important contract here is that a projected ship still carries its *master* id
 * (`api_ship_id`).  `const.$equipShip` — the game's own per-ship equipability table — is keyed
 * by it, so a projection that drops it silently disables the override and every downstream
 * equipment decision falls back to the ship-type default.
 */

const assert = require('assert')
const path = require('path')

const SRC = path.join(__dirname, '..', 'src')
const poiFile = path.join(SRC, 'poi.js')

const store = {
  'const.$ships': {
    639: { api_id: 639, api_name: '迅鯨改', api_stype: 20, api_yomi: 'じんげい' },
  },
  'const.$shipTypes': {
    20: { api_id: 20, api_equip_type: { 1: 1, 2: 0, 5: 1 } },
  },
}

require.cache[poiFile] = {
  id: poiFile,
  filename: poiFile,
  loaded: true,
  exports: {
    getStore: name => store[name] || {},
    getShips: () => ({
      12094: {
        api_id: 12094,
        api_ship_id: 639,
        api_lv: 49,
        api_nowhp: 38,
        api_maxhp: 38,
        api_slot: [852, -1, -1],
        api_slotnum: 3,
        api_cond: 49,
      },
    }),
    getFleets: () => [],
    onResponse: () => () => {},
  },
}

const domain = require('../src/domain')

let passed = 0
function test(name, fn) {
  fn()
  passed += 1
  console.log(`  ok  ${name}`)
}

console.log('candidateShips')

test('a projected ship carries its master id, not just its roster id', () => {
  // Without `mstId`, `equipShipOverride` looks up key 0 in const.$equipShip, misses, and the
  // equipment model falls back to the type default — measured on 迅鯨改 that is 464 rows where the
  // game draws 579, i.e. a ten-page offset on every target row.
  const [ship] = domain.candidateShips()
  assert.strictEqual(ship.id, 12094, 'roster id')
  assert.strictEqual(ship.mstId, 639, 'master id')
  assert.strictEqual(ship.api_ship_id, 639, 'and under the game’s own field name')
})

test('the master id survives alongside the derived type data', () => {
  const [ship] = domain.candidateShips()
  assert.strictEqual(ship.name, '迅鯨改')
  assert.strictEqual(ship.api_stype, 20)
  assert.strictEqual(ship.equipType[2], 0, 'the type default still says 0 for 中口径主砲')
  assert.strictEqual(ship.slotCount, 3)
})

console.log(`\n${passed} tests passed`)

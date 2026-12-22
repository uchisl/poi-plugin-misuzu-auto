'use strict'

const assert = require('assert')
const { candidate, materialize, prefer, enginePath } = require('../src/quest-carrier')
const fs = require('fs')
const path = require('path')
const root = fs.mkdtempSync(path.join(require('os').tmpdir(), 'misuzu-engine-'))
try {
  for (const [file, dir] of [['combat', 'rules'], ['sortie', 'sim']]) {
    assert.strictEqual(enginePath(root, file), 'engine/' + file)
    fs.mkdirSync(path.join(root, dir))
    fs.writeFileSync(path.join(root, dir, file + '.js'), '')
    assert.strictEqual(enginePath(root, file), dir + '/' + file)
  }
} finally {
  fs.rmSync(root, { recursive: true, force: true })
}
const combat = {
  isCarrier: s => s.carrier,
  nightPlaneKind: e => e?.kind,
  canCarrierNightAirAttack: s => s.night && s.equips.some(e => e?.kind === 'NTB'),
}
const torp = { id: 52, type2: 8 }
const fighter = { id: 336, type2: 6 }
const dive = { id: 319, type2: 7 }
const ntb = { id: 373, type2: 8, kind: 'NTB' }
const nf = { id: 338, type2: 6, kind: 'NF' }
const ship = { carrier: true, slotPlanes: [20, 36, 18, 6, 2], equips: Array(5).fill(torp) }
const base = { ships: [ship], pool: [fighter, dive] }
const fits = () => true
assert.deepStrictEqual(candidate(base, combat, fits, true, false)[0].equips, [torp, torp, dive, torp, fighter])
assert.strictEqual(candidate(base, combat, (_, e) => e !== dive, true, false), null)
assert.strictEqual(candidate({ ...base, pool: [fighter] }, combat, fits, true, false), null)
assert(ship.equips.every(e => e === torp))
const sara = { ...ship, night: true, slotPlanes: [32, 24, 18, 6], equips: [torp, torp, dive, ntb] }
const moved = candidate({ ships: [sara], pool: [nf] }, combat, fits, false, true)
assert.deepStrictEqual(moved[0].equips, [ntb, torp, dive, nf])
assert.strictEqual(sara.equips[3], ntb)
const pair = [{ ...sara, night: false }, { ...sara, equips: [torp, torp, dive, torp] }]
const swapped = candidate({ ships: pair, pool: [] }, combat, fits, false, true)
assert.strictEqual(swapped[0].equips[3], torp)
assert.strictEqual(swapped[1].equips[0], ntb)
const port = { warehouse: [torp, fighter, dive], fleets: [{ id: 2, shipRosterIds: [2] }],
  ships: [{ rosterId: 2, equips: [fighter] }, { inDock: true, equips: [dive] }],
  shipByRosterId: new Map([[1, { slotPlanes: [6] }]]) }
assert.deepStrictEqual(materialize(port, { ships: [{ rosterId: 1, equipItems: [torp] }] }).pool, [])
const result = (bossS, bauxite, bossReach = 99) => ({ rates: { bossS, bossReach }, avgCost: { bauxite, buckets: 1 } })
const original = result(98, 197)
assert(prefer(result(98, 150), original, original, 'bossS'))
assert(!prefer(result(97, 150), original, original, 'bossS'))
assert(!prefer(result(98, 150, 98), original, original, 'bossS'))
assert(!prefer(result(29.9, 150), result(30, 197), result(30, 197), 'bossS'))
console.log('Carrier alternatives passed')

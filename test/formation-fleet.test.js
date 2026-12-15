'use strict'

const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const bridge = require('../src/bridge')
const anchors = require('../src/ui-anchors')
const pacing = require('../src/pacing')
const { selectFleet } = require('../src/formation-flow')
const png = require('../src/vision/png')

function fixture(name) {
  return png.decode(fs.readFileSync(path.join(__dirname, 'fixtures', `formation-fleet-${name}.png`)))
}

async function run() {
  const first = fixture('first')
  const fourth = fixture('fourth')
  const picker = fixture('picker')
  const remodel = fixture('remodel')
  const calls = []
  const originals = [anchors.grabFrame, pacing.pause, bridge.clickGameDirect, bridge.hoverAway]
  let frames = []
  anchors.grabFrame = async () => frames.length > 1 ? frames.shift() : frames[0]
  pacing.pause = async () => {}
  bridge.clickGameDirect = async (gx, gy) => calls.push([gx, gy])
  bridge.hoverAway = async () => {}
  try {
    frames = [first]
    for (let i = 0; i < 6; i++) assert.deepEqual(await selectFleet(1), { ok: true })
    assert.deepEqual(calls, [], 'already selected never clicks, even between slots')

    frames = [first, first, fourth]
    assert.deepEqual(await selectFleet(4), { ok: true })
    assert.deepEqual(calls, [[330, 180]], 'a different fleet gets one click')
    assert.deepEqual(await selectFleet(4), { ok: true })
    assert.equal(calls.length, 1, 'the next placement does not repeat the click')

    frames = [fourth]
    const missed = await selectFleet(1)
    assert.equal(missed.ok, false)
    assert.deepEqual(calls, [[330, 180], [196, 180]], 'a missed switch fails without repeated clicks')

    for (const frame of [picker, remodel, null]) {
      frames = [frame]
      assert.equal((await selectFleet(1)).ok, false)
    }
    assert.equal(calls.length, 2, 'an unreadable or different screen never clicks a fleet coordinate')

    frames = [picker, fourth]
    assert.deepEqual(await selectFleet(4), { ok: true })
    assert.equal(calls.length, 2, 'a closing picker settles before another placement')
  } finally {
    [anchors.grabFrame, pacing.pause, bridge.clickGameDirect, bridge.hoverAway] = originals
  }
}

run().then(() => console.log('Formation fleet selection checks passed')).catch(err => {
  console.error(err)
  process.exitCode = 1
})

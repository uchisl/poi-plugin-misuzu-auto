'use strict'

const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const png = require('../src/vision/png')
const anchors = require('../src/ui-anchors')
const pacing = require('../src/pacing')
const { waitForFleetScreen } = require('../src/expedition-flow')

function fixture(name) {
  return png.decode(fs.readFileSync(path.join(__dirname, 'fixtures', `expedition-${name}.png`)))
}

async function run() {
  const detail = fixture('detail')
  const fleet = fixture('fleet')
  const detail30 = fixture('30-detail')
  const busy = fixture('30-busy-fleet')
  const ready = fixture('30-fleet')
  let frames = [detail, detail, fleet]
  anchors.grabFrame = async () => {
    assert(frames.length, 'unexpected extra capture')
    return frames.shift()
  }
  pacing.pause = async () => {}
  assert.deepEqual(await waitForFleetScreen(detail, 2, 'decide'), { ok: true, selected: 2 })
  assert.equal(frames.length, 0)
  frames = [busy, busy, ready, ready]
  assert.deepEqual(await waitForFleetScreen(detail30, 4, 'decide'), { ok: true, selected: 2 })
  assert.deepEqual(await waitForFleetScreen(detail30, 4, 'switch'), { ok: true, selected: 4 })
  assert.deepEqual(await waitForFleetScreen(detail30, 4, 'resupply'), { ok: true, selected: 4 })
  frames = [detail, ready, busy, busy]
  assert.match((await waitForFleetScreen(detail, 2, 'decide', 0)).reason, /选择栏/)
  assert.match((await waitForFleetScreen(fixture('30-wrong'), 4, 'decide', 0)).reason, /标题/)
  assert.match((await waitForFleetScreen(detail30, 4, 'switch', 0)).reason, /当前为第 2/)
  assert.match((await waitForFleetScreen(detail30, 2, 'resupply', 0)).reason, /未启用/)
}

run().catch(error => {
  console.error(error)
  process.exitCode = 1
})

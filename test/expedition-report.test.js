'use strict'

const assert = require('node:assert/strict')
const poi = require('../src/poi')
const anchors = require('../src/ui-anchors')
const bridge = require('../src/bridge')
const pacing = require('../src/pacing')
const png = require('../src/vision/png')
const fs = require('fs')
const path = require('path')
const listeners = []
poi.onResponse = fn => listeners.push(fn)
const flow = require('../src/expedition-flow')
const emit = path => listeners.forEach(fn => fn({ path }))
const frame = () => ({ width: 1200, height: 720, data: Buffer.alloc(1200 * 720 * 4) })
const port = frame()
const unknown = frame()
const title = frame()
const calls = []
let current
let onTap
let waiting = false
function draw(image, x, y, w, h, color) {
  for (let row = y; row < y + h; row++) {
    for (let col = x; col < x + w; col++) image.data.set(color, (row * image.width + col) * 4)
  }
}
function paste(image, name, x, y) {
  const part = png.decode(fs.readFileSync(path.join(__dirname, '../assets/templates', name + '.png')))
  for (let i = 0; i < part.height; i++) {
    part.data.copy(image.data, ((y + i) * image.width + x) * 4, i * part.width * 4, (i + 1) * part.width * 4)
  }
}
paste(title, 'expedition-result', 200, 300)
function reward(withNext, battle = false) {
  const image = frame()
  const white = [234, 234, 234, 255]
  const teal = [0, 160, 170, 255]
  draw(image, battle ? 75 : 86, 112, 4, 149, white)
  draw(image, 590, 114, 4, 338, white)
  draw(image, 590, 501, 4, 180, white)
  draw(image, 615, 130, 145, 6, teal)
  draw(image, 615, 520, 145, 6, teal)
  if (withNext) paste(image, 'result-next', 1078, 602)
  return image
}
const ready = reward(true)
const animating = reward(false)
poi.getFleets = () => [{ api_id: 2 }]
poi.fleetMission = () => ({ state: waiting ? 2 : 0 })
anchors.ready = () => true
anchors.verify = async (_, key) => ({ ok: current === port && key === 'port.sortie' })
anchors.grabFrame = async () => current
bridge.hoverAway = async () => {}
bridge.clickGameDirect = async (x, y) => {
  calls.push([x, y])
  onTap()
}
pacing.pause = async () => {}

async function main() {
  assert.equal(flow.rewardPanel(ready).next, true)
  assert.equal(flow.rewardPanel(animating).next, false)
  assert.equal(flow.rewardPanel(reward(true, true)), null)
  assert.equal(flow.rewardPanel(port), null)
  // A dock refresh opens a pending expedition. Four presses used to exhaust
  // the entire budget before the reward page had finished drawing.
  emit('/api_port/port')
  current = port
  waiting = true
  onTap = () => {
    waiting = false
    current = calls.length < 4 ? title : calls.length === 4 ? animating : port
  }
  pacing.pause = async ms => { if (current === animating && ms === 450) current = ready }
  assert.equal((await flow.dismissResultScreens()).ok, true)
  assert.equal(calls.length, 5)
  assert.deepEqual(calls[4], [1145, 665])

  // A later quest must recover a stranded page even after the fleet is idle.
  calls.length = 0
  emit('/api_get_member/ship3')
  current = ready
  onTap = () => { current = port }
  assert.equal((await flow.returnToPort(1, { verifiedOnly: true })).ok, true)
  assert.deepEqual(calls, [[1145, 665]])
  calls.length = 0
  pacing.pause = async () => {}
  current = animating
  assert.equal((await flow.dismissResultScreens()).reportPending, true)
  current = unknown
  emit('/api_port/port')
  assert.equal((await flow.dismissResultScreens()).ok, false)
  assert.equal(calls.length, 0)
  console.log('Expedition report recovery passed')
}
main().catch(err => { console.error(err); process.exitCode = 1 })

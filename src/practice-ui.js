'use strict'

const fs = require('fs')
const path = require('path')
const png = require('./vision/png')
const vision = require('./vision/match')

const CONTROLS = {
  entry: [553, 385, 248, 125],
  list: [181, 103, 164, 42],
  challenge: [195, 538, 346, 154],
  start: [493, 578, 391, 140],
  fleet: [39, 38, 425, 102],
}
const templates = new Map()

function locate(frame, name) {
  const bounds = CONTROLS[name]
  if (!bounds || !frame) return null
  if (!templates.has(name)) {
    const file = path.join(__dirname, '../assets/templates', `practice-${name}.png`)
    templates.set(name, png.decode(fs.readFileSync(file)))
  }
  const template = templates.get(name)
  const [x, y, width, height] = bounds
  const region = png.crop(frame, x, y, width, height)
  const hit = vision.match(region, template, { threshold: 0.84, maxResults: 1 })[0]
  return hit ? { gx: Math.round(x + hit.centerX), gy: Math.round(y + hit.centerY) } : null
}

function opponentPoint(index) {
  return Number.isInteger(index) && index >= 0 && index < 5 ? { gx: 385, gy: 296 + index * 82 } : null
}

function fleetTabs(frame) {
  const label = locate(frame, 'fleet')
  if (!label) return null
  const first = { gx: label.gx + 35, gy: label.gy + 57 }
  const matched = [0, 45, 90, 135].flatMap((offset, index) => {
    let teal = 0
    for (let y = first.gy - 16; y < first.gy + 15; y++) {
      for (let x = first.gx + offset - 16; x < first.gx + offset + 16; x++) {
        const i = 4 * (y * frame.width + x)
        const r = frame.data[i]
        if (frame.data[i + 1] - r >= 35 && frame.data[i + 2] - r >= 28) teal++
      }
    }
    return teal >= 100 ? [index + 1] : []
  })
  return matched.length === 1 ? { active: matched[0], first } : null
}

function startButton(frame) {
  const button = locate(frame, 'start')
  if (!button) return null
  // The disabled variant can have the same lettering in grey. Confirm there
  // is colored fill on both ends of the button.
  const enabled = [-99, 78].every(dx => {
    let colored = 0
    for (let y = button.gy - 14; y <= button.gy + 14; y += 2) {
      for (let x = button.gx + dx; x <= button.gx + dx + 16; x += 2) {
        const i = 4 * (y * frame.width + x)
        const r = frame.data[i]
        const g = frame.data[i + 1]
        const b = frame.data[i + 2]
        if (g - r >= 23 && g - b >= 20 || r - g >= 18 && g - b >= 24) colored++
      }
    }
    return colored >= 20
  })
  return enabled ? button : null
}

// The victory banner crosses the spinning gear. Its central 次 stays fixed.
// Only used after the server has returned a practice result.
function resultButton(frame) {
  if (frame?.width !== 1200 || frame.height !== 720) return null
  const template = require('./result-next').resultNextTemplate()
  if (!template) return null
  const glyph = png.crop(template, 39, 36, 44, 44)
  const region = png.crop(frame, 1060, 580, 140, 140)
  const hit = vision.match(region, glyph, { threshold: 0.76, coarseStep: 1, maxResults: 1 })[0]
  if (!hit) return null
  const gx = 1060 + hit.centerX
  const gy = 580 + hit.centerY
  let teal = 0
  for (let y = gy - 22; y < gy + 22; y++) {
    for (let x = gx - 22; x < gx + 22; x++) {
      const i = (y * frame.width + x) * 4
      if (Math.min(frame.data[i + 1], frame.data[i + 2]) - frame.data[i] > 40) teal++
    }
  }
  return teal > 600 ? { gx, gy } : null
}

module.exports = { locate, opponentPoint, fleetTabs, startButton, resultButton }

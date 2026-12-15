'use strict'

const controls = require('./data/expedition-controls')
const glyphs = require('./data/expedition-glyphs.json')
const png = require('./vision/png')
const match = require('./vision/match')

const sectorX = { 1: 204, 2: 265, 3: 325, 6: 385, 4: 445, 5: 505, 7: 565 }
const rowCenters = Array.from({ length: 8 }, (_, i) => 262 + 45 * i)

function missionSpec(master) {
  if (!master) return null
  const number = String(master.api_disp_no ?? '').trim().toUpperCase().padStart(2, '0')
  const area = Number(master.api_maparea_id)
  // S1/S2 use the combined fleet support screen, outside ordinary expeditions.
  if (!/^(?:\d\d|[ABDE]\d)$/.test(number) || number === '00' || !master.api_name || area === 53) return null
  return { number, area, name: master.api_name }
}

const controlTemplates = new Map()

function controlVisible(frame, name, threshold = 0.81) {
  const anchor = controls[name]
  if (!anchor) return false
  if (!controlTemplates.has(name)) {
    controlTemplates.set(name, match.prepare(match.toGray(anchor.image)))
  }
  const template = controlTemplates.get(name)
  const x = anchor.gx - Math.floor(template.width / 2)
  const y = anchor.gy - Math.floor(template.height / 2)
  const left = Math.max(0, x - 2)
  const top = Math.max(0, y - 2)
  const region = png.crop(frame, left, top,
    Math.min(frame.width - left, template.width + 4),
    Math.min(frame.height - top, template.height + 4))
  const gray = match.toGray(region)
  for (let dy = 0; dy <= gray.height - template.height; dy++) {
    for (let dx = 0; dx <= gray.width - template.width; dx++) {
      if (match.scoreAt(gray, template, dx, dy) >= threshold) return true
    }
  }
  return false
}

function ink(frame, x, y) {
  const i = 4 * (y * frame.width + x)
  return frame.data[i] * 0.299 + frame.data[i + 1] * 0.587 + frame.data[i + 2] * 0.114 <= 157
}

function readInk(frame, x, y, width, height) {
  return Array.from({ length: height }, (_, dy) => Array.from({ length: width }, (_, dx) =>
    Number(ink(frame, x + dx, y + dy))))
}

function trim(bitmap) {
  const rows = bitmap.filter(row => row.some(Boolean))
  if (!rows.length) return []
  let left = rows[0].length
  let right = 0
  for (const row of rows) {
    const first = row.indexOf(1)
    if (first < 0) continue
    left = Math.min(left, first)
    right = Math.max(right, row.lastIndexOf(1) + 1)
  }
  // Preserve blank lines inside characters and gaps between them.
  const top = bitmap.findIndex(row => row.some(Boolean))
  return bitmap.slice(top, bitmap.lastIndexOf(rows[rows.length - 1]) + 1)
    .map(row => row.slice(left, right))
}

function overlap(first, second, width, height) {
  let common = 0
  let total = 0
  for (let y = 0; y < height; y++) {
    const a = first[Math.floor(y * first.length / height)]
    const b = second[Math.floor(y * second.length / height)]
    for (let x = 0; x < width; x++) {
      const p = a[Math.floor(x * a.length / width)]
      const q = b[Math.floor(x * b.length / width)]
      common += p && q
      total += p || q
    }
  }
  return total ? common / total : 0
}

const references = Object.entries(glyphs).map(([char, variants]) =>
  [char, variants.map(bitmap => bitmap.map(row => Array.from(row, Number)))])

function identifyGlyph(bitmap, last) {
  if (bitmap.length < 9 || bitmap.length > 17 || bitmap[0].length > 14) return null
  const scores = references.filter(([char]) => !last || /^\d$/.test(char)).map(([char, variants]) => ({
    char,
    score: Math.max(...variants.map(reference =>
      overlap(bitmap, reference, 16, 20) - 0.4 * Math.abs(bitmap[0].length / bitmap.length -
        reference[0].length / reference.length))),
  })).sort((a, b) => b.score - a.score)
  return scores[0].score >= 0.64 && scores[0].score - scores[1].score >= 0.055 ? scores[0] : null
}

function readNumber(frame, gy) {
  const bitmap = readInk(frame, 207, gy - 11, 27, 21)
  const spans = []
  for (let x = 0; x <= 27; x++) {
    if (x < 27 && bitmap.some(row => row[x])) {
      if (!spans.length || spans[spans.length - 1].end !== x) spans.push({ start: x, end: x })
      spans[spans.length - 1].end++
    }
  }
  if (spans.length !== 2) return null
  const marks = spans.map(({ start, end }, i) =>
    identifyGlyph(trim(bitmap.map(row => row.slice(start, end))), i === 1))
  if (marks.some(mark => !mark)) return null
  return { number: marks.map(mark => mark.char).join(''), score: Math.min(...marks.map(mark => mark.score)) }
}

function scanList(frame) {
  if (!controlVisible(frame, 'expedition.list')) return null
  return rowCenters.flatMap(gy => {
    const match = readNumber(frame, gy)
    if (!match) return []
    const title = trim(readInk(frame, 261, gy - 13, 228, 28))
    return title.length >= 12 ? [{ ...match, gx: 320, gy, title }] : []
  })
}

function findRow(rows, number) {
  const matching = rows.filter(row => row.number === number)
  return matching.length === 1 ? matching[0] : null
}

function sameTitle(expected, actual) {
  if (!expected.length || !actual.length) return false
  const expectedRatio = expected[0].length / expected.length
  const actualRatio = actual[0].length / actual.length
  if (Math.abs(expectedRatio - actualRatio) > expectedRatio * 0.13) return false
  return overlap(expected, actual, expected[0].length * 2, 35) >= 0.53
}

function confirmsSelection(frame, row) {
  if (!controlVisible(frame, 'expedition.decide')) return false
  const rows = scanList(frame)
  const current = rows && findRow(rows, row.number)
  if (!current || current.gy !== row.gy) return false
  // The selected row is pale green, whereas the unselected rows are beige.
  const i = (row.gy * frame.width + 482) * 4
  if (frame.data[i + 1] <= frame.data[i] || frame.data[i + 1] - frame.data[i + 2] < 9) return false
  return sameTitle(row.title, trim(readInk(frame, 857, 200, 337, 29)))
}

function confirmsFleetScreen(frame, detail) {
  if (!controlVisible(frame, 'expedition.start')) return false
  // The details pane shifts left when the fleet pane opens. Compare the visible
  // start of its title with the title already checked on the selection screen.
  const title = match.prepare(match.toGray(png.crop(detail, 858, 202, 108, 24)))
  const region = match.toGray(png.crop(frame, 313, 199, 116, 31))
  for (let y = 0; y <= 7; y++) {
    for (let x = 0; x <= 8; x++) {
      if (match.scoreAt(region, title, x, y) >= 0.84) return true
    }
  }
  return false
}

function selectedFleet(frame) {
  if (!controlVisible(frame, 'expedition.start')) return null
  const active = [542, 587, 632, 677].flatMap((x, index) => {
    let teal = 0
    for (let y = 157; y < 184; y++) {
      for (let dx = -16; dx <= 16; dx++) {
        const i = 4 * (y * frame.width + x + dx)
        if (frame.data[i + 1] - frame.data[i] >= 35 && frame.data[i + 2] - frame.data[i] >= 28) teal++
      }
    }
    return teal >= 38 ? [index + 1] : []
  })
  return active.length === 1 ? active[0] : null
}

module.exports = {
  controls, sectorX, missionSpec, controlVisible, scanList, findRow, confirmsSelection, confirmsFleetScreen, selectedFleet,
}

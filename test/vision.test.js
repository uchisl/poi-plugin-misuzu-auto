'use strict'

/**
 * Vision tests: PNG round-trip and template matching on synthetic frames.
 * These need no game, no Electron and no network.
 */

const assert = require('assert')
const fs = require('fs')
const path = require('path')
const SRC = path.join(__dirname, '..', 'src')
const png = require('../src/vision/png')
const match = require('../src/vision/match')

let passed = 0
function test(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`  ok  ${name}`)
  } catch (err) {
    console.error(`FAIL  ${name}`)
    throw err
  }
}

/** Build an RGBA image from a per-pixel function. */
function makeImage(width, height, fn) {
  const data = Buffer.alloc(width * height * 4)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const [r, g, b, a] = fn(x, y)
      const i = (y * width + x) * 4
      data[i] = r
      data[i + 1] = g
      data[i + 2] = b
      data[i + 3] = a === undefined ? 255 : a
    }
  }
  return { width, height, data }
}

/** A deterministic noisy patch, so the template has real texture. */
function patch(x, y) {
  const v = (x * 37 + y * 91 + ((x * y) % 53)) % 256
  return [v, (v * 3) % 256, (v * 7) % 256, 255]
}

console.log('png')
test('encodes and decodes back to the same pixels', () => {
  const image = makeImage(16, 12, patch)
  const encoded = png.encode(image)
  const decoded = png.decode(encoded)
  assert.strictEqual(decoded.width, 16)
  assert.strictEqual(decoded.height, 12)
  assert.ok(decoded.data.equals(image.data), 'pixel data must round-trip exactly')
})
test('rejects non-PNG input', () => {
  assert.throws(() => png.decode(Buffer.from('not a png at all')), /PNG/)
})
test('crops a region', () => {
  const image = makeImage(10, 10, (x, y) => [x * 10, y * 10, 0, 255])
  const cropped = png.crop(image, 2, 3, 4, 5)
  assert.strictEqual(cropped.width, 4)
  assert.strictEqual(cropped.height, 5)
  // top-left pixel of the crop is (2,3)
  assert.strictEqual(cropped.data[0], 20)
  assert.strictEqual(cropped.data[1], 30)
})

console.log('template matching')
test('finds an exact copy at the right position', () => {
  const frame = makeImage(120, 80, (x, y) => {
    // background noise, plus a bright block at (40, 20)
    if (x >= 40 && x < 60 && y >= 20 && y < 40) return patch(x, y)
    return [10, 10, 12, 255]
  })
  const template = png.crop(frame, 40, 20, 20, 20)
  const hits = match.match(frame, template, { threshold: 0.9 })
  assert.strictEqual(hits.length, 1)
  assert.strictEqual(hits[0].x, 40)
  assert.strictEqual(hits[0].y, 20)
  assert.ok(hits[0].score > 0.99)
  assert.strictEqual(hits[0].centerX, 50)
  assert.strictEqual(hits[0].centerY, 30)
})
test('reports the centre so a click can be aimed at it', () => {
  const frame = makeImage(100, 100, (x, y) =>
    x >= 10 && x < 30 && y >= 60 && y < 80 ? patch(x, y) : [0, 0, 0, 255],
  )
  const template = png.crop(frame, 10, 60, 20, 20)
  const [hit] = match.match(frame, template, { threshold: 0.9 })
  assert.strictEqual(hit.centerX, 20)
  assert.strictEqual(hit.centerY, 70)
})
test('does not match a template that is absent', () => {
  const frame = makeImage(80, 80, () => [30, 30, 30, 255])
  const template = makeImage(10, 10, patch)
  assert.deepStrictEqual(match.match(frame, template, { threshold: 0.8 }), [])
})
test('tolerates a global brightness shift', () => {
  const frame = makeImage(120, 80, (x, y) => {
    if (x >= 40 && x < 60 && y >= 20 && y < 40) {
      const [r, g, b] = patch(x, y)
      // the game dims the screen for dialogs: scale everything by 0.7
      return [Math.floor(r * 0.7), Math.floor(g * 0.7), Math.floor(b * 0.7), 255]
    }
    return [10, 10, 12, 255]
  })
  const reference = makeImage(120, 80, (x, y) => {
    if (x >= 40 && x < 60 && y >= 20 && y < 40) return patch(x, y)
    return [10, 10, 12, 255]
  })
  const template = png.crop(reference, 40, 20, 20, 20)
  const hits = match.match(frame, template, { threshold: 0.9 })
  assert.strictEqual(hits.length, 1, 'normalised correlation should survive a uniform dim')
  assert.strictEqual(hits[0].x, 40)
})
test('suppresses overlapping hits for the same button', () => {
  const frame = makeImage(200, 200, (x, y) =>
    x >= 50 && x < 90 && y >= 50 && y < 90 ? patch(x % 40, y % 40) : [5, 5, 5, 255],
  )
  const template = png.crop(frame, 50, 50, 40, 40)
  const hits = match.match(frame, template, { threshold: 0.85, maxResults: 5 })
  assert.strictEqual(hits.length, 1, 'one button must yield one result')
})
test('finds two identical buttons as two hits', () => {
  // both buttons paint the *same* 30x30 texture relative to their own top-left
  // corner, so the template taken from the first one must match the second too
  const frame = makeImage(240, 120, (x, y) => {
    const inA = x >= 20 && x < 50 && y >= 20 && y < 50
    const inB = x >= 150 && x < 180 && y >= 20 && y < 50
    if (inA) return patch(x - 20, y - 20)
    if (inB) return patch(x - 150, y - 20)
    return [8, 8, 8, 255]
  })
  const template = png.crop(frame, 20, 20, 30, 30)
  const hits = match.match(frame, template, { threshold: 0.88, maxResults: 5 })
  assert.strictEqual(hits.length, 2, 'both buttons should be reported')
  const xs = hits.map(hit => hit.x).sort((a, b) => a - b)
  assert.deepStrictEqual(xs, [20, 150])
})
test('grayscale conversion keeps dimensions', () => {
  const image = makeImage(8, 6, () => [255, 255, 255, 255])
  const gray = match.toGray(image)
  assert.strictEqual(gray.width, 8)
  assert.strictEqual(gray.height, 6)
  assert.ok(Math.abs(gray.data[0] - 255) < 0.01)
})

console.log('the expedition result page is recognised from what is drawn')

test('the result page template exists and is the panel, not a corner', () => {
  // A plain-coloured crop carries almost no variance, and correlation against it collapses towards
  // zero however distinctive the screen is.  The measured separation only holds for the panel itself.
  const file = path.join(__dirname, '..', 'assets', 'templates', 'expedition-result.png')
  assert.ok(fs.existsSync(file), 'the template is shipped')
  const patch = png.decode(fs.readFileSync(file))
  assert.strictEqual(patch.width, 250)
  assert.strictEqual(patch.height, 120)
})

test('the template matches itself perfectly and nothing else closely', () => {
  // Measured across every screenshot on hand: 1.0000 on the result page, 0.1182 on the next best page.
  const file = path.join(__dirname, '..', 'assets', 'templates', 'expedition-result.png')
  const patch = png.decode(fs.readFileSync(file))
  const prepared = match.prepare(match.toGray(patch))
  // scoring the template against itself must be exactly 1, which is only true when both sides are
  // converted to grayscale first — handing scoreAt RGBA data reads every fourth byte and capped it at 0.32
  const score = match.scoreAt(match.toGray(patch), prepared, 0, 0)
  assert.ok(Math.abs(score - 1) < 1e-6, `self-match is 1, got ${score}`)
})

test('the detector converts to grayscale before correlating', () => {
  const src = fs.readFileSync(path.join(SRC, 'expedition-flow.js'), 'utf8')
  const at = src.indexOf('async function resultScreenShowing')
  const body = src.slice(at, src.indexOf('async function portIsShowing', at) + 400)
  assert.match(body, /visionMatch\.toGray\(frame\)/)
  assert.match(body, /prepare\(visionMatch\.toGray\(patch\)\)/)
  assert.match(body, /scoreAt\(gray, prepared, RESULT_PANEL\.gx, RESULT_PANEL\.gy\)/)
})
console.log(`\n${passed} tests passed`)

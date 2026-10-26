'use strict'

/**
 * Checks for reading the ship picker's hidden state.
 *
 * Two things are read off the screen because neither is in poi's data, and both decide which row a
 * composition presses: the sort order, and which type filters are on.  Getting either wrong writes
 * the wrong ship — measured once as 阿武隈改二 landing in a slot meant for 球磨改.
 *
 * The numbers below are all measured from the running client.
 */

const assert = require('assert')
const fs = require('fs')
const path = require('path')
const png = require('../src/vision/png')

let passed = 0
function test(name, body) {
  body()
  passed += 1
  console.log(`  ok  ${name}`)
}

const SRC = path.join(__dirname, '..', 'src')
const source = fs.readFileSync(path.join(SRC, 'formation-sort.js'), 'utf8')

let cached = null

/**
 * Load the module.
 *
 * It requires `bridge`, `ui-anchors` and `pacing` at load time, but none of them reach into the game
 * until a function is called, so a plain `require` is enough — the pure helpers below are what the
 * tests exercise.  Calling `forceSortOrder` would press buttons, and is not done here.
 */
function loadModule() {
  if (cached) return cached
  const stubs = {
    [path.join(SRC, 'bridge.js')]: {
      hoverAway: async () => {},
      clickGameDirect: async () => {},
      assertNotStopped() {},
    },
    [path.join(SRC, 'ui-anchors.js')]: { grabFrame: async () => null },
    [path.join(SRC, 'pacing.js')]: { pause: async () => {} },
  }
  for (const [file, exports] of Object.entries(stubs)) {
    if (fs.existsSync(file)) require.cache[file] = { id: file, filename: file, loaded: true, exports }
  }
  cached = require(path.join(SRC, 'formation-sort.js'))
  return cached
}

const sort = loadModule()

console.log('the sort order')

test('all six orders have a label picture', () => {
  const dir = path.join(__dirname, '..', 'assets', 'sort')
  for (const file of ['新着.png', '等级.png', '舰种.png', '损伤.png', '时间.png', '疲劳.png']) {
    assert.ok(fs.existsSync(path.join(dir, file)), `assets/sort/${file}`)
  }
})

test('the template map covers all six', () => {
  assert.deepStrictEqual(
    Object.keys(sort.SORT_TEMPLATES).sort(),
    ['damage', 'fatigue', 'level', 'newest', 'repair', 'type'].sort(),
  )
})

test('each label is a button-sized crop', () => {
  const dir = path.join(__dirname, '..', 'assets', 'sort')
  for (const file of Object.values(sort.SORT_TEMPLATES)) {
    const img = png.decode(fs.readFileSync(path.join(dir, file)))
    assert.ok(img.width >= 60 && img.width <= 90, `${file} width ${img.width}`)
    assert.ok(img.height >= 25 && img.height <= 50, `${file} height ${img.height}`)
  }
})

test('the search window is centred on the sort button', () => {
  // the label is drawn up and to the left of the button centre, hence a window, not a point
  assert.ok(Math.abs(sort.SORT_WINDOW.gx - sort.SORT_BUTTON.gx) < 12, 'window sits over the button')
  assert.ok(Math.abs(sort.SORT_WINDOW.gy - sort.SORT_BUTTON.gy) < 12)
  assert.ok(sort.SORT_WINDOW.halfW >= 74 / 2, 'wide enough for the label')
})

test('the match threshold clears every measured winner and rejects every runner-up', () => {
  // winners over a full cycle: 0.9942–1.000; runner-ups: 0.5740–0.7868
  assert.ok(sort.SORT_SCORE <= 0.994, 'must not reject the worst real winner')
  assert.ok(sort.SORT_SCORE > 0.7868, 'must reject the best runner-up')
})

test('a close call is reported as unsure rather than decided', () => {
  // two labels scoring alike means the frame is half-drawn or the window moved; guessing would
  // then press a row on an order nobody confirmed
  assert.ok(sort.SORT_MARGIN > 0, 'a margin is required')
  assert.match(source, /confident: best\.score >= SORT_SCORE && best\.score - runnerUp >= SORT_MARGIN/)
})

test('level ordering is the one this flow wants', () => {
  // it is the order `rosterOrder` reproduces, so a row index computed there means something
  assert.strictEqual(sort.WANTED_ORDER, 'level')
})

test('six presses must be enough, so the loop is bounded', () => {
  assert.strictEqual(sort.MAX_PRESSES, Object.keys(sort.SORT_TEMPLATES).length + 1)
})

console.log('the type filters')

test('the four reference colours are the measured ones', () => {
  // button fills differ by ~53 in RGB; the master switch is grey only when all eight are on
  assert.deepStrictEqual(sort.FILTER_COLORS.buttonOn, { r: 237, g: 223, b: 203 })
  assert.deepStrictEqual(sort.FILTER_COLORS.buttonOff, { r: 197, g: 194, b: 185 })
  assert.deepStrictEqual(sort.FILTER_COLORS.masterAllOn, { r: 173, g: 173, b: 173 })
  assert.deepStrictEqual(sort.FILTER_COLORS.masterSomeOff, { r: 83, g: 178, b: 165 })
})

test('the button states are far enough apart to classify without tuning', () => {
  const gap = sort.colorDistance(sort.FILTER_COLORS.buttonOn, sort.FILTER_COLORS.buttonOff)
  assert.ok(gap > 40, `on/off differ by ${gap.toFixed(1)}`)
})

test('the fill is read by mode, not by average', () => {
  // an average mixes the fill with the icon and label ink and matches neither reference colour —
  // measured as 143–154 on a bar that was plainly showing eight cream/grey buttons
  assert.match(source, /function patchModalColor/, 'the modal reader exists')
  assert.ok(
    source.includes('counts.set(key') && source.includes('bestCount'),
    'it counts colours and takes the most common',
  )
  const fn = source.slice(source.indexOf('function readFilterBar'))
  assert.match(fn.slice(0, 1400), /patchModalColor\(frame, gx, y - 12/, 'each button is read by mode')
})

test('the sample band is above the label, where the fill is flat', () => {
  // measured: y-12 (=158) reads 197,194,185 across all eight; y itself (=170) lands on the text
  const fn = source.slice(source.indexOf('function readFilterBar'))
  assert.match(fn.slice(0, 1400), /y - 12/, 'sampled above the centre')
})

test('a synthetic bar reads back as the state it was drawn in', () => {
  // build a frame with eight buttons, the first three on and the rest off, and check the reader
  const frame = { width: 1200, height: 720, data: Buffer.alloc(1200 * 720 * 4, 255) }
  const paint = (gx, gy, colour, halfW, halfH) => {
    for (let y = gy - halfH; y <= gy + halfH; y += 1) {
      for (let x = gx - halfW; x <= gx + halfW; x += 1) {
        const i = (y * 1200 + x) * 4
        frame.data[i] = colour.r
        frame.data[i + 1] = colour.g
        frame.data[i + 2] = colour.b
        frame.data[i + 3] = 255
      }
    }
  }
  const xs = [630, 700, 770, 827, 888, 950, 1020, 1083]
  xs.forEach((gx, index) => {
    paint(gx, 158, index < 3 ? sort.FILTER_COLORS.buttonOn : sort.FILTER_COLORS.buttonOff, 12, 2)
  })
  const bar = sort.readFilterBar(frame, { xs, y: 170, count: 8 })
  assert.ok(bar, 'the bar was read')
  assert.deepStrictEqual(
    bar.buttons.map(b => b.on),
    [true, true, true, false, false, false, false, false],
  )
  assert.strictEqual(bar.anyOn, true)
  assert.strictEqual(bar.allOn, false)
})

console.log('the call sites')

test('the order is corrected before any row number is used', () => {
  const flow = fs.readFileSync(path.join(SRC, 'formation-flow.js'), 'utf8')
  const openAt = flow.indexOf('const opened = await openPicker(i)')
  const sortAt = flow.indexOf('formationSort.forceSortOrder')
  const placeAt = flow.indexOf('await placeShip(deckId, i, shipId')
  assert.ok(openAt > 0 && sortAt > openAt, 'checked after the picker opens')
  assert.ok(placeAt > sortAt, 'and before any row is clicked')
})

test('a failed correction refuses to place the ship', () => {
  const flow = fs.readFileSync(path.join(SRC, 'formation-flow.js'), 'utf8')
  const block = flow.slice(flow.indexOf('const sorted = await formationSort.forceSortOrder'))
  assert.match(block.slice(0, 320), /if \(!sorted\.ok\)/, 'the failure is checked')
  assert.match(block.slice(0, 420), /return \{ ok: false, placed, reason: sorted\.reason \}/, 'and stops the composition')
})

test('the filter bar is read through this module, not reimplemented', () => {
  const flow = fs.readFileSync(path.join(SRC, 'formation-flow.js'), 'utf8')
  assert.match(flow, /sorter\.readFilterBar\(frame, \{/, 'formation-flow delegates the reading')
})

console.log(`\n${passed} tests passed`)

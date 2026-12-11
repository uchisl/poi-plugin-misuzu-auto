'use strict'

/**
 * Pager cell detection.
 *
 * The fixed `xs` geometry assumes one-digit page numbers. Once the bar shows 10+ the cells and the
 * digits change shape, and a click on the stale coordinate lands on the wrong page — the measured
 * 迅鯨 failure, where targeting page 36 selected its neighbour. `detectCellCenters` reads the cells
 * from the frame instead. These tests drive it with synthetic frames so the two hard cases — a
 * two-digit number splitting into two ink runs, and the highlighted cell carrying no dark ink — are
 * pinned without a live game.
 */

const assert = require('assert')
const path = require('path')

const SRC = path.join(__dirname, '..', 'src')
const pager = require(path.join(SRC, 'formation-pager'))

let passed = 0
function test(name, body) {
  body()
  passed += 1
  console.log(`  ok  ${name}`)
}

const W = 1200
const H = 720

/** A blank RGBA frame with light background. */
function blank() {
  const data = Buffer.alloc(W * H * 4)
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 235
    data[i + 1] = 232
    data[i + 2] = 225
    data[i + 3] = 255
  }
  return { width: W, height: H, data }
}

/** Paint a dark vertical block (a digit stroke) at column x, within the pager band. */
function ink(frame, x, width = 10, y0 = 662, y1 = 684) {
  for (let y = y0; y < y1; y += 1) {
    for (let dx = 0; dx < width; dx += 1) {
      const i = (y * W + x + dx) * 4
      frame.data[i] = 20
      frame.data[i + 1] = 20
      frame.data[i + 2] = 20
    }
  }
}

const layout = {
  xs: [740, 793, 846, 899, 952],
  y: 677,
  cellHalfW: 18,
  cellTop: 658,
  cellH: 30,
}

test('five one-digit cells are found at their drawn centres', () => {
  const f = blank()
  for (const cx of [740, 793, 846, 899, 952]) ink(f, cx - 5)
  const centers = pager.detectCellCenters(f, layout)
  assert.deepStrictEqual(centers, [740, 793, 846, 899, 952])
})

test('two-digit numbers are merged into one cell each', () => {
  // "11" is two 1s ~16px apart, "12" a 1 and a 2 — the gap that a 7px merge threshold missed
  const f = blank()
  ink(f, 735) // 8
  ink(f, 788) // 9
  // 10 is the highlighted cell (white digit) → deliberately not drawn
  ink(f, 884)
  ink(f, 900) // 11
  ink(f, 935)
  ink(f, 955) // 12
  const centers = pager.detectCellCenters(f, layout)
  assert.strictEqual(centers.length, 5, 'still five cells, not six runs')
  assert.deepStrictEqual(centers, [740, 793, 846, 899, 952])
})

test('a highlighted cell with no dark ink is filled back in', () => {
  // every cell drawn except the middle (highlighted) one — the gap is ~2× the step
  const f = blank()
  ink(f, 735)
  ink(f, 788)
  // 846 missing (highlighted, white digit)
  ink(f, 894)
  ink(f, 947)
  const centers = pager.detectCellCenters(f, layout)
  assert.strictEqual(centers.length, 5, 'the missing cell is reconstructed')
  assert.deepStrictEqual(centers, [740, 793, 846, 899, 952])
})

test('a blank band yields null, not a wrong guess', () => {
  assert.strictEqual(pager.detectCellCenters(blank(), layout), null)
})

test('readPager uses the detected geometry', () => {
  const src = require('fs').readFileSync(path.join(SRC, 'formation-pager.js'), 'utf8')
  const at = src.indexOf('function readPager')
  const body = src.slice(at, at + 700)
  assert.match(body, /detectCellCenters\(frame, base\)/, 'it detects the cells first')
  assert.match(body, /xs: detected/, 'and overrides the geometry with them')
})

test('remodel clicks the detected cell positions, not the fixed layout', () => {
  const src = require('fs').readFileSync(path.join(SRC, 'remodel-flow.js'), 'utf8')
  const at = src.indexOf('async function goToEquipPage')
  const body = src.slice(at, at + 2600)
  assert.match(body, /const xs = bar\.xs \|\| layout\.xs/, 'it prefers the measured centres')
  assert.match(body, /gx: xs\[slot\]/, 'and clicks them')
})

test('goToFormation goes home first when another screen is showing', () => {
  // a failed equipment change leaves the 改装 screen up; (300,200) is not 編成 there, so the old
  // loop pressed nothing four times and reported "没有进入编成界面"
  const src = require('fs').readFileSync(path.join(SRC, 'formation-flow.js'), 'utf8')
  const at = src.indexOf('async function goToFormation')
  const body = src.slice(at, at + 900)
  assert.match(body, /apiScreen\(\)\.screen/, 'it checks the current screen')
  assert.match(body, /returnToPort\(\)/, 'and returns to port before pressing 編成')
})

console.log(`\n${passed} tests passed`)

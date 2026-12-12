'use strict'

/**
 * Login retry count.
 *
 * Measured need: six presses were not enough on a slow start, and the run then gave up while the
 * game was still loading.  Ten is the player's number.  Pressing 開始 again is harmless — it is
 * the only button on that screen — so a higher ceiling costs nothing when it is not needed.
 */

const assert = require('assert')
const fs = require('fs')
const path = require('path')

const SRC = path.join(__dirname, '..', 'src')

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

const expSrc = fs.readFileSync(path.join(SRC, 'expedition-flow.js'), 'utf8')
const farmSrc = fs.readFileSync(path.join(SRC, 'farm-flow.js'), 'utf8')

console.log('登录页重试次数')

test('the default is ten presses', () => {
  assert.match(expSrc, /async function clickGameStart\(maxTaps = 10,/, 'default is 10')
})

test('no call site asks for fewer than ten', () => {
  const calls = expSrc.match(/clickGameStart\(\d+/g) || []
  assert.ok(calls.length > 0, 'there is at least one explicit call')
  for (const call of calls) {
    const n = Number(call.match(/\((\d+)/)[1])
    assert.ok(n >= 10, `call site asked for ${n}, below the player floor of 10`)
  }
  const farmCalls = farmSrc.match(/clickGameStart\(\d+/g) || []
  for (const call of farmCalls) {
    const n = Number(call.match(/\((\d+)/)[1])
    assert.ok(n >= 10, `farm asked for ${n}, below the player floor of 10`)
  }
})

test('the engine path uses the default rather than its own number', () => {
  // so raising the default actually reaches the ordinary "enter the game" step
  const engineSrc = fs.readFileSync(path.join(SRC, 'engine.js'), 'utf8')
  assert.match(engineSrc, /clickGameStart\(\)/, 'no argument: it inherits the default')
})

test('giving up still explains what happened', () => {
  assert.match(expSrc, /次后「開始」按钮仍在画面上/, 'the failure names the count')
})

test('turning the master switch off stops the loop between taps', () => {
  // Measured: the switch was turned off mid-loop and the run kept pressing for another forty seconds,
  // then reported "the 開始 button is still on screen" — a login failure that was really a stop request.
  const at = expSrc.indexOf('async function clickGameStart')
  const body = expSrc.slice(at, expSrc.indexOf('async function', at + 10))
  assert.match(body, /settings[\s\S]{0,40}\.master/, 'it reads the switch')
  assert.match(body, /总开关已关闭，停止点击登录页/, 'and says so when it leaves')
})

console.log(`\n${passed} tests passed`)

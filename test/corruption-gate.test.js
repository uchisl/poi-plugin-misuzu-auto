'use strict'

/**
 * Tests for the repo corruption gate (tools/guard.js).
 *
 * The gate is only worth having if it actually rejects bad files, so these build
 * a throwaway tree containing each kind of corruption and assert the gate says no.
 * Needles are built from char codes: this file must not contain the literals it
 * tests for, or it would trip the very gate it is testing.
 */

const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { spawnSync } = require('child_process')

const GUARD = path.resolve(__dirname, '..', 'tools', 'guard.js')
const ch = (...codes) => String.fromCharCode(...codes)
const CLOSE = ch(60, 47, 105, 110, 118, 111, 107, 101, 62)
const PARAM = ch(60, 112, 97, 114, 97, 109, 101, 116, 101, 114)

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

/** Build a temp tree with the given files and run the gate against it. */
function runGate(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-'))
  fs.mkdirSync(path.join(root, 'src'), { recursive: true })
  fs.mkdirSync(path.join(root, 'test'), { recursive: true })
  for (const [rel, body] of Object.entries(files)) {
    fs.writeFileSync(path.join(root, rel), body, 'utf8')
  }
  const result = spawnSync(process.execPath, [GUARD, '--root', root], { encoding: 'utf8' })
  fs.rmSync(root, { recursive: true, force: true })
  return { status: result.status, out: (result.stdout || '') + (result.stderr || '') }
}

console.log('the gate rejects corruption')

test('a clean tree passes', () => {
  const result = runGate({
    'src/a.js': "'use strict'\nmodule.exports = 1\n",
    'test/a.test.js': "'use strict'\n",
  })
  assert.strictEqual(result.status, 0, result.out)
  assert.match(result.out, /GUARD OK/)
})

test('a pasted tool-call close tag is rejected', () => {
  const result = runGate({ 'src/a.js': "'use strict'\nmodule.exports = 1\n" + CLOSE + '\n' })
  assert.strictEqual(result.status, 1)
  assert.match(result.out, /tool-call close tag/)
})

test('a pasted tool-argument block is rejected', () => {
  const repeated = ('  ' + PARAM + ' name="x">1\n').repeat(9)
  const result = runGate({ 'src/a.js': "'use strict'\n" + repeated })
  assert.strictEqual(result.status, 1)
  assert.match(result.out, /pasted tool-argument blocks/)
})

test('a couple of mentions of the argument opener are tolerated', () => {
  // Prose legitimately mentions it; only a flood means something was pasted.
  const few = ('// ' + PARAM + '\n').repeat(2)
  const result = runGate({ 'src/a.js': "'use strict'\n" + few + 'module.exports = 1\n' })
  assert.strictEqual(result.status, 0, result.out)
})

test('CRLF line endings are rejected', () => {
  const result = runGate({ 'src/a.js': "'use strict'\r\nmodule.exports = 1\r\n" })
  assert.strictEqual(result.status, 1)
  assert.match(result.out, /CRLF/)
})

test('a syntax error is rejected', () => {
  const result = runGate({ 'src/a.js': 'module.exports = (\n' })
  assert.strictEqual(result.status, 1)
  assert.match(result.out, /syntax error/)
})

test('an empty file is rejected', () => {
  const result = runGate({ 'src/a.js': '   \n\n' })
  assert.strictEqual(result.status, 1)
  assert.match(result.out, /empty file/)
})

console.log('the installed hook')

test('the hook runs the gate and has no BOM', () => {
  const hook = path.resolve(__dirname, '..', 'tools', 'pre-commit')
  const bytes = fs.readFileSync(hook)
  assert.notStrictEqual(bytes[0], 0xef, 'a BOM stops git from executing the hook')
  const text = bytes.toString('utf8')
  assert.match(text, /guard\.js/, 'the hook must actually run the gate')
  assert.ok(!text.includes('\r\n'), 'the shebang line must end in LF')
})

test('install-hooks copies the hook into .git', () => {
  const repo = path.resolve(__dirname, '..')
  if (!fs.existsSync(path.join(repo, '.git'))) {
    console.log('    (skipped: not a git checkout)')
    return
  }
  const result = spawnSync(process.execPath, [path.join(repo, 'tools', 'install-hooks.js')], {
    encoding: 'utf8',
  })
  assert.strictEqual(result.status, 0, result.stderr)
  assert.match(result.stdout, /installed/)
})

console.log(`\n${passed} tests passed`)

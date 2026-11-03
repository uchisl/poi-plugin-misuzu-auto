// One command that answers "is this repo healthy?": `node tools/check.js`
//
// Runs the corruption gate first (cheap, catches the failure mode where a bad
// edit landed on disk), then every test file. Exits non-zero if anything fails,
// so it can be used as the single pre-commit / pre-restart check.
'use strict'

const fs = require('fs')
const path = require('path')
const { spawnSync } = require('child_process')

const root = path.resolve(__dirname, '..')

function run(label, args) {
  const result = spawnSync(process.execPath, args, { encoding: 'utf8', cwd: root })
  return { label, ...result }
}

const gate = run('guard', [path.join(root, 'tools', 'guard.js')])
process.stdout.write(gate.stdout || '')
if (gate.status !== 0) {
  process.stderr.write(gate.stderr || '')
  console.error('\nCHECK FAILED: the corruption gate blocked this run')
  process.exit(1)
}

const testDir = path.join(root, 'test')
const files = fs
  .readdirSync(testDir)
  .filter((name) => name.endsWith('.test.js'))
  .sort()

let passed = 0
const failed = []
const skipped = []

for (const name of files) {
  const result = run(name, [path.join(testDir, name)])
  const out = (result.stdout || '') + (result.stderr || '')
  if (result.status !== 0) {
    failed.push(name)
    console.error(`FAIL ${name}`)
    const lines = out.trim().split('\n')
    console.error(lines.slice(-8).join('\n'))
    continue
  }
  if (/skip:/.test(out)) {
    skipped.push(name)
    continue
  }
  const matches = out.match(/(\d+) tests passed/g) || []
  for (const m of matches) passed += Number(m.match(/\d+/)[0])
}

console.log('')
console.log(`tests passed: ${passed}`)
console.log(`skipped: ${skipped.length ? skipped.join(', ') : 'none'}`)
if (failed.length) {
  console.error(`failed: ${failed.join(', ')}`)
  process.exit(1)
}
console.log('CHECK OK')

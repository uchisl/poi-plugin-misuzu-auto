// Repo integrity gate. Run before every commit: `node tools/guard.js`
//
// Why this exists: a corrupted edit can paste a whole tool-call envelope into a
// source file, or silently write CRLF and break assertions that match on "\n".
// Both have happened, and both are invisible until something fails much later.
// This gate turns "looks fine" into a checked fact.
//
// Needles are built from character codes so this file does not itself contain
// the markers it looks for.
'use strict'

const fs = require('fs')
const path = require('path')
const { spawnSync } = require('child_process')

// `--root <dir>` lets the test suite point the gate at a throwaway tree.
const rootFlag = process.argv.indexOf('--root')
const ROOT =
  rootFlag !== -1 && process.argv[rootFlag + 1]
    ? path.resolve(process.argv[rootFlag + 1])
    : path.resolve(__dirname, '..')
const SCAN_DIRS = ['src', 'test']
const EXT = '.js'
// A real source file never repeats the tool-argument opener many times in a row.
const MAX_PARAM_REPEAT = 4

const ch = (...codes) => String.fromCharCode(...codes)
const MARKERS = [
  { what: 'tool-call close tag', needle: ch(60, 47, 105, 110, 118, 111, 107, 101, 62) },
  { what: 'tool-call namespace', needle: ch(97, 110, 116, 109, 108) },
  { what: 'tool-call opener', needle: ch(60, 116, 111, 111, 108, 95) },
  { what: 'CDATA block', needle: ch(60, 33, 91, 67, 68, 65, 84, 65, 91) },
]
const PARAM_OPEN = ch(60, 112, 97, 114, 97, 109, 101, 116, 101, 114)

function collect(dir, out) {
  const abs = path.join(ROOT, dir)
  if (!fs.existsSync(abs)) return out
  for (const name of fs.readdirSync(abs)) {
    const full = path.join(abs, name)
    const st = fs.statSync(full)
    if (st.isDirectory()) collect(path.join(dir, name), out)
    else if (full.endsWith(EXT)) out.push(full)
  }
  return out
}

const files = []
SCAN_DIRS.forEach((d) => collect(d, files))
const problems = []

function countOf(text, needle) {
  let n = 0
  let i = text.indexOf(needle)
  while (i !== -1) {
    n += 1
    i = text.indexOf(needle, i + 1)
  }
  return n
}

for (const file of files) {
  const rel = path.relative(ROOT, file)
  let text
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch (err) {
    problems.push(`${rel}: unreadable (${err.message})`)
    continue
  }

  for (const marker of MARKERS) {
    if (text.includes(marker.needle)) problems.push(`${rel}: contains a ${marker.what}`)
  }

  const params = countOf(text, PARAM_OPEN)
  if (params > MAX_PARAM_REPEAT) {
    problems.push(`${rel}: ${params} pasted tool-argument blocks`)
  }

  if (text.includes('\r\n')) problems.push(`${rel}: CRLF line endings (tests match on "\\n")`)
  if (!text.trim()) problems.push(`${rel}: empty file`)

  const check = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' })
  if (check.status !== 0) {
    const detail = (check.stderr || '').split('\n').filter(Boolean).slice(0, 2).join(' / ')
    problems.push(`${rel}: syntax error — ${detail}`)
  }
}

if (problems.length) {
  console.error(`GUARD FAILED (${problems.length}):`)
  for (const problem of problems) console.error(`  - ${problem}`)
  process.exit(1)
}

console.log(`GUARD OK: ${files.length} files clean (${SCAN_DIRS.join(', ')})`)

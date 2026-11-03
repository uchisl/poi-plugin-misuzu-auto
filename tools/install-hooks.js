// Install tools/pre-commit into .git/hooks so the guard runs before every commit.
// Re-run this after a fresh clone: `node tools/install-hooks.js`
//
// The hook is written without a BOM and with LF endings — git cannot execute a
// shebang script that starts with a BOM, and it fails with the confusing
// "cannot spawn .git/hooks/pre-commit: No such file or directory".
'use strict'

const fs = require('fs')
const path = require('path')

const root = path.resolve(__dirname, '..')
const source = path.join(root, 'tools', 'pre-commit')
const target = path.join(root, '.git', 'hooks', 'pre-commit')

if (!fs.existsSync(path.join(root, '.git'))) {
  console.error('not a git checkout: ' + root)
  process.exit(1)
}

const body = fs.readFileSync(source, 'utf8').replace(/\r\n/g, '\n')
fs.writeFileSync(target, body, 'utf8')
try {
  fs.chmodSync(target, 0o755)
} catch (_) {
  // Windows has no executable bit; git for windows runs the hook regardless.
}

const written = fs.readFileSync(target)
if (written[0] === 0xef) {
  console.error('hook starts with a BOM — git cannot execute it')
  process.exit(1)
}

console.log('installed ' + path.relative(root, target) + ' (' + written.length + ' bytes)')

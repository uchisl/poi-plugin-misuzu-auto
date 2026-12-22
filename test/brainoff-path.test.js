'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kan-auto-dependency-'))
const name = 'poi-plugin-brainoff'
function install(base, version) {
  const dir = path.join(base, 'node_modules', name)
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 'package.json')
  fs.writeFileSync(file, JSON.stringify({ name, version }))
  return path.join(dir, 'src')
}

try {
  const checkout = path.join(root, 'checkout')
  const npm = install(checkout, '1.2.0')
  const poi = install(path.join(root, 'plugins'), '1.1.0')
  const extra = install(path.join(root, 'plugins-extra'), '1.1.0')
  fs.mkdirSync(path.join(checkout, 'src'))
  for (const file of ['package.json', 'src/brainoff-path.js']) {
    fs.copyFileSync(path.join(__dirname, '..', file), path.join(checkout, file))
  }
  global.window = { APPDATA_PATH: root }
  const resolve = require(path.join(checkout, 'src/brainoff-path'))
  assert.equal(resolve('cli.js'), path.join(extra, 'cli.js'))
  install(path.join(root, 'plugins-extra'), '1.0.6')
  assert.equal(resolve('cli.js'), path.join(poi, 'cli.js'))
  install(path.join(root, 'plugins'), '2.0.0')
  assert.equal(resolve('data', 'portLoader'), path.join(npm, 'data', 'portLoader'))
  install(checkout, '1.0.5')
  assert.throws(() => resolve('cli.js'), /poi-plugin-brainoff@\^1\.1\.0/)
} finally {
  delete global.window
  fs.rmSync(root, { recursive: true, force: true })
}

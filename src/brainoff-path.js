'use strict'

const fs = require('fs')
const path = require('path')

const name = 'poi-plugin-brainoff'
const range = require('../package.json').dependencies[name]
const [major, minor, patch] = range.slice(1).split('.').map(Number)

// The manifest uses a caret range with a nonzero major version.
function compatible(version) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) return false
  const [a, b, c] = version.split('.').map(Number)
  return a === major && (b > minor || (b === minor && c >= patch))
}

// A junction in plugins-extra resolves to the checkout, outside poi's npm tree.
// Prefer the plugin exporting the snapshot, then try npm's own dependency tree.
module.exports = function brainoffPath(...parts) {
  const root = (typeof window !== 'undefined' && window.APPDATA_PATH) ||
    (process.env.APPDATA && path.join(process.env.APPDATA, 'poi'))
  const candidates = root ? ['plugins-extra', 'plugins'].map(dir =>
    path.join(root, dir, 'node_modules', name, 'package.json')) : []
  try {
    candidates.push(require.resolve('poi-plugin-brainoff/package.json'))
  } catch (err) {
    if (err.code !== 'MODULE_NOT_FOUND') throw err
  }
  for (const file of new Set(candidates)) {
    if (!fs.existsSync(file)) continue
    const { version } = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (compatible(version)) {
      return path.join(path.dirname(file), 'src', ...parts)
    }
  }
  throw new Error(`未找到兼容的 BrainOff，请在 poi 安装 ${name}@${range}`)
}

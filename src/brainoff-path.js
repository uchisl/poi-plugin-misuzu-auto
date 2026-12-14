'use strict'

const fs = require('fs')
const path = require('path')

// Match poi's plugin manager when both npm and local copies exist.
module.exports = function brainoffPath(...parts) {
  const root = (typeof window !== 'undefined' && window.APPDATA_PATH) || path.join(process.env.APPDATA, 'poi')
  const local = path.join(root, 'plugins-extra', 'node_modules', 'poi-plugin-brainoff')
  const base = fs.existsSync(path.join(local, 'package.json'))
    ? local : path.join(root, 'plugins', 'node_modules', 'poi-plugin-brainoff')
  return path.join(base, 'src', ...parts)
}

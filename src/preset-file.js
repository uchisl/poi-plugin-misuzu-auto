'use strict'

/**
 * File I/O for preset bundles.
 *
 * Uses the native save/open dialogs so the user gets a real `.json` file they
 * can keep, mail or drop into a git repo, instead of copying text out of a
 * textarea.
 */

const fs = require('fs')
const path = require('path')

function getRemote() {
  // eslint-disable-next-line global-require
  return require('@electron/remote')
}

function defaultDir() {
  try {
    const remote = getRemote()
    const docs = remote.app.getPath('documents')
    if (docs) return docs
    return remote.app.getPath('userData')
  } catch (_) {
    return process.cwd()
  }
}

function defaultFileName(prefix = 'poi-fleet-presets') {
  const d = new Date()
  const pad = n => String(n).padStart(2, '0')
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(
    d.getMinutes(),
  )}`
  return `${prefix}-${stamp}.json`
}

/**
 * Ask for a path and write `text` there.
 * @param {string} text
 * @param {{fileName?: string, dir?: string, title?: string}} [options]
 * @returns {Promise<{saved: boolean, path?: string, error?: string}>}
 */
async function saveText(text, options = {}) {
  const remote = getRemote()
  const { dialog } = remote
  const win = remote.getCurrentWindow ? remote.getCurrentWindow() : undefined
  const fileName = options.fileName || defaultFileName()
  const res = await dialog.showSaveDialog(win, {
    title: options.title || '导出编队方案',
    defaultPath: path.join(options.dir || defaultDir(), fileName),
    filters: [{ name: 'JSON', extensions: ['json'] }],
  })
  const canceled = res && (res.canceled === true || !res.filePath)
  if (canceled) return { saved: false }
  fs.writeFileSync(res.filePath, text, 'utf8')
  return { saved: true, path: res.filePath }
}

/**
 * Ask for a file and return its text.
 * @param {{dir?: string, title?: string}} [options]
 * @returns {Promise<{loaded: boolean, text?: string, path?: string, error?: string}>}
 */
async function openText(options = {}) {
  const remote = getRemote()
  const { dialog } = remote
  const win = remote.getCurrentWindow ? remote.getCurrentWindow() : undefined
  const res = await dialog.showOpenDialog(win, {
    title: options.title || '导入编队方案',
    defaultPath: options.dir || defaultDir(),
    properties: ['openFile'],
    filters: [{ name: 'JSON', extensions: ['json'] }],
  })
  const canceled = !res || res.canceled === true || !Array.isArray(res.filePaths) || !res.filePaths.length
  if (canceled) return { loaded: false }
  const filePath = res.filePaths[0]
  const text = fs.readFileSync(filePath, 'utf8')
  return { loaded: true, text, path: filePath }
}

module.exports = { defaultFileName, defaultDir, saveText, openText }

'use strict'

const fs = require('fs')
const path = require('path')
const { createHash } = require('crypto')

/**
 * Keep a copy of the on-disk config when the running poi has no kan-auto settings.
 *
 * poi saves `config.cson` with a plain `writeFileSync`, so a crash in the middle of a
 * save can leave a truncated file.  On the next start poi cannot parse it, silently
 * falls back to its built-in defaults (with `plugin: {}`), and the first plugin write
 * then replaces the damaged file with those defaults — the player's settings are gone
 * for good.  This check runs before the plugin writes anything: if memory has no
 * `plugin.kanauto.settings` while a non-trivial config file still exists on disk, the
 * raw file is copied aside as `config.cson.crash-<time>` so the data can be repaired
 * by hand later.  It never blocks startup.
 *
 * poi now patches its own save to be atomic and recover from `config.cson.bak`; this is
 * the second line of defence for installs without that patch.
 */

const MIN_BYTES = 256
const QUARANTINE_PREFIX = 'config.cson.crash-'
const KEEP = 5

function defaultDir() {
  const root = (typeof window !== 'undefined' && window.APPDATA_PATH) ||
    (process.env.APPDATA ? path.join(process.env.APPDATA, 'poi') : '')
  return root || ''
}

function defaultCfg() {
  return typeof window !== 'undefined' && window.config ? window.config : null
}

function hasSettings(cfg) {
  try {
    const ka = cfg.get('plugin.kanauto')
    return !!(ka && typeof ka === 'object' && ka.settings)
  } catch (_) {
    return false
  }
}

function stampOf(now) {
  const d = new Date(now)
  const p = n => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

function hashOf(buf) {
  return createHash('sha256').update(buf).digest('hex')
}

function quarantines(dir) {
  try {
    return fs.readdirSync(dir)
      .filter(name => name.startsWith(QUARANTINE_PREFIX))
      .map(name => path.join(dir, name))
  } catch (_) {
    return []
  }
}

function prune(dir, keep) {
  const files = quarantines(dir)
    .map(file => {
      try { return { file, mtime: fs.statSync(file).mtimeMs } } catch (_) { return null }
    })
    .filter(Boolean)
    .sort((a, b) => b.mtime - a.mtime)
  for (const item of files.slice(Math.max(0, keep))) {
    try { fs.unlinkSync(item.file) } catch (_) {}
  }
}

function guardConfig(options = {}) {
  const cfg = options.cfg !== undefined ? options.cfg : defaultCfg()
  const dir = options.dir || defaultDir()
  const keep = Number.isFinite(Number(options.keep)) ? Math.max(1, Number(options.keep)) : KEEP
  const now = options.now !== undefined ? options.now : Date.now()
  if (!cfg || !dir) return { copied: false, reason: 'no-config' }
  if (hasSettings(cfg)) return { copied: false, reason: 'settings-present' }

  const src = path.join(dir, 'config.cson')
  let raw
  try { raw = fs.readFileSync(src) } catch (_) { return { copied: false, reason: 'no-file' } }
  if (!raw || raw.length < MIN_BYTES) return { copied: false, reason: 'too-small' }

  const hash = hashOf(raw)
  for (const file of quarantines(dir)) {
    try {
      if (fs.statSync(file).size === raw.length && hashOf(fs.readFileSync(file)) === hash) {
        return { copied: false, reason: 'already-saved', path: file }
      }
    } catch (_) {}
  }

  const target = path.join(dir, QUARANTINE_PREFIX + stampOf(now))
  try {
    const tmp = target + '.tmp'
    fs.writeFileSync(tmp, raw)
    fs.renameSync(tmp, target)
  } catch (err) {
    return { copied: false, reason: 'write-failed', error: err && err.message }
  }
  prune(dir, keep)
  return { copied: true, reason: 'settings-missing', path: target, bytes: raw.length }
}

module.exports = { guardConfig, MIN_BYTES, QUARANTINE_PREFIX }

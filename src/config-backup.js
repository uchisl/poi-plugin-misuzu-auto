'use strict'

/**
 * Daily snapshots of poi's `config.cson`.
 *
 * The atomic-write patch in poi keeps `config.cson.bak` (one generation), and the config
 * guard keeps crash-damaged copies.  Neither gives a "what did my settings look like
 * yesterday" history, so on the first start of each day — and at midnight when poi keeps
 * running across the date change — one dated copy is kept under
 * `%APPDATA%/poi/config-backups/config-YYYY-MM-DD.cson`, with the newest 10 kept.
 */

const fs = require('fs')
const path = require('path')

const DIR_NAME = 'config-backups'
const KEEP = 10
/** Anything smaller than this is not a real config, so it must not occupy a day's slot. */
const MIN_BYTES = 256
const CHECK_MS = 10 * 60 * 1000
const FILE_RE = /^config-(\d{4}-\d{2}-\d{2})\.cson$/

function pad(n) {
  return String(n).padStart(2, '0')
}

/** Local calendar date as YYYY-MM-DD. */
function dateKey(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

function defaultRoot() {
  if (process.env.KAN_AUTO_BACKUP_DIR) return process.env.KAN_AUTO_BACKUP_DIR
  if (typeof window !== 'undefined' && window.APPDATA_PATH) return window.APPDATA_PATH
  if (process.env.APPDATA) return path.join(process.env.APPDATA, 'poi')
  return ''
}

function backupsDir(root) {
  const base = root || defaultRoot()
  return base ? path.join(base, DIR_NAME) : ''
}

/** Milliseconds from `now` until the next local midnight (a second past it, to be safe). */
function nextMidnightDelay(now) {
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 1, 0)
  const ms = next.getTime() - now.getTime()
  return ms > 0 ? ms : 1000
}

/** Delete dated copies beyond the newest KEEP.  Returns the removed file names. */
function prune(dir, keep = KEEP) {
  let names = []
  try {
    names = fs.readdirSync(dir).filter(name => FILE_RE.test(name))
  } catch (_) {
    return []
  }
  // Date stamps sort lexicographically, so the newest copies are the last ones.
  names.sort()
  const removed = []
  for (const name of names.slice(0, Math.max(0, names.length - keep))) {
    try {
      fs.unlinkSync(path.join(dir, name))
      removed.push(name)
    } catch (_) {}
  }
  return removed
}

/**
 * Keep one copy of the current `config.cson` per day.
 *
 * Options (all optional, for tests): `root` — poi's config folder, `now` — Date to use,
 * `dir` — the backup folder directly.
 * Returns `{ created, reason, path?, bytes? }`; never throws for ordinary conditions.
 */
function backupDaily(options = {}) {
  const now = options.now || new Date()
  const dir = options.dir || backupsDir(options.root)
  if (!dir) return { created: false, reason: 'no-dir' }
  const root = options.root || path.dirname(dir)
  const source = options.source || path.join(root, 'config.cson')
  const day = dateKey(now)
  const target = path.join(dir, `config-${day}.cson`)
  try {
    if (fs.existsSync(target)) return { created: false, reason: 'exists', path: target }
    const stat = fs.statSync(source)
    if (!stat.isFile() || stat.size < MIN_BYTES) return { created: false, reason: 'too-small' }
    const data = fs.readFileSync(source)
    fs.mkdirSync(dir, { recursive: true })
    const tmp = target + '.tmp'
    const fd = fs.openSync(tmp, 'w')
    try {
      fs.writeFileSync(fd, data)
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
    fs.renameSync(tmp, target)
    prune(dir, options.keep || KEEP)
    return { created: true, reason: 'created', path: target, bytes: data.length }
  } catch (err) {
    return { created: false, reason: 'error', error: err && err.message }
  }
}

/**
 * Run the daily backup now and keep it current: reschedule at every local midnight, plus a
 * light periodic check so sleep/resume or a clock jump cannot skip a day.
 * Returns a stop function.
 */
function startDailyBackup(options = {}) {
  const now = options.now || (() => new Date())
  const host = typeof window !== 'undefined' ? window : null
  const schedule = options.setTimeout || (host && typeof host.setTimeout === 'function'
    ? host.setTimeout.bind(host)
    : (fn, ms) => setTimeout(fn, ms))
  const cancel = options.clearTimeout || (host && typeof host.clearTimeout === 'function'
    ? host.clearTimeout.bind(host)
    : id => clearTimeout(id))
  const repeat = options.setInterval || (host && typeof host.setInterval === 'function'
    ? host.setInterval.bind(host)
    : (fn, ms) => setInterval(fn, ms))
  const stopRepeat = options.clearInterval || (host && typeof host.clearInterval === 'function'
    ? host.clearInterval.bind(host)
    : id => clearInterval(id))

  let stopped = false
  let midnightTimer = null
  let checkTimer = null

  const run = () => {
    if (stopped) return { created: false, reason: 'stopped' }
    return backupDaily({ ...options, now: options.now ? now() : new Date() })
  }

  const armMidnight = () => {
    if (stopped) return
    const at = options.now ? now() : new Date()
    midnightTimer = schedule(() => {
      midnightTimer = null
      run()
      armMidnight()
    }, nextMidnightDelay(at))
    if (midnightTimer && typeof midnightTimer.unref === 'function') midnightTimer.unref()
  }

  const initial = run()
  armMidnight()
  checkTimer = repeat(() => { run() }, CHECK_MS)
  if (checkTimer && typeof checkTimer.unref === 'function') checkTimer.unref()

  const stop = () => {
    stopped = true
    if (midnightTimer) cancel(midnightTimer)
    if (checkTimer) stopRepeat(checkTimer)
    midnightTimer = null
    checkTimer = null
  }
  stop.initial = initial
  return stop
}

module.exports = {
  backupDaily,
  startDailyBackup,
  nextMidnightDelay,
  prune,
  dateKey,
  backupsDir,
  DIR_NAME,
  KEEP,
  MIN_BYTES,
  CHECK_MS,
}

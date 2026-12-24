'use strict'

/**
 * File-backed store for the quest plan cache (`questPlans_*`).
 *
 * These entries are large (one serialized BrainOff plan per quest and objective) and
 * used to live inside poi's `config.cson`.  Every unrelated settings change made poi
 * rewrite the whole config file including all plans, which kept config.cson fat and
 * widened the window in which a crash could corrupt it.  They now live in
 * `%APPDATA%/poi/kan-auto/quest-plans.json`, written atomically (tmp + fsync + rename).
 */

const fs = require('fs')
const path = require('path')

const FILE = 'quest-plans.json'

let cache = null
let cachePath = ''

function defaultDir() {
  if (process.env.KAN_AUTO_DATA_DIR) return process.env.KAN_AUTO_DATA_DIR
  const root = (typeof window !== 'undefined' && window.APPDATA_PATH) ||
    (process.env.APPDATA ? path.join(process.env.APPDATA, 'poi') : '')
  return root ? path.join(root, 'kan-auto') : ''
}

function filePath(dir) {
  const base = dir || defaultDir()
  return base ? path.join(base, FILE) : ''
}

function clone(value) {
  if (value === undefined) return undefined
  return JSON.parse(JSON.stringify(value))
}

function load(file) {
  if (cache && cachePath === file) return cache
  let data = {}
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) data = parsed
  } catch (_) {
    data = {}
  }
  cache = data
  cachePath = file
  return cache
}

function writeAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = file + '.tmp'
  const fd = fs.openSync(tmp, 'w')
  try {
    fs.writeFileSync(fd, JSON.stringify(data))
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
  fs.renameSync(tmp, file)
}

function has(key, dir) {
  const file = filePath(dir)
  if (!file) return false
  return Object.prototype.hasOwnProperty.call(load(file), key)
}

function read(key, fallback, dir) {
  const file = filePath(dir)
  if (!file) return fallback
  const data = load(file)
  if (!Object.prototype.hasOwnProperty.call(data, key)) return fallback
  return clone(data[key])
}

function write(key, value, dir) {
  const file = filePath(dir)
  if (!file) return false
  const data = load(file)
  if (value === undefined) delete data[key]
  else data[key] = clone(value)
  writeAtomic(file, data)
  return true
}

function resetCache() {
  cache = null
  cachePath = ''
}

module.exports = { read, has, write, filePath, writeAtomic, resetCache, FILE }

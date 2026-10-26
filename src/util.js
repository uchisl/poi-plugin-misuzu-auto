'use strict'

/**
 * Small helpers shared by the plugin.  No poi dependencies here so the pure
 * parts stay testable with plain node.
 */

const React = null // resolved lazily so pure-node tests can import this module

let reactModule = null
function getReact() {
  if (!reactModule) {
    // eslint-disable-next-line global-require
    reactModule = require('react')
  }
  return reactModule
}

const h = (...args) => getReact().createElement(...args)

function cx(...args) {
  return args.filter(Boolean).join(' ')
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function clamp(value, min, max) {
  const n = Number(value)
  if (!Number.isFinite(n)) return min
  return Math.min(max, Math.max(min, n))
}

function randInt(min, max) {
  const lo = Math.ceil(Math.min(min, max))
  const hi = Math.floor(Math.max(min, max))
  return lo + Math.floor(Math.random() * (hi - lo + 1))
}

function uid(prefix = 'id') {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
}

function deepMerge(base, override) {
  if (Array.isArray(base)) {
    return Array.isArray(override) ? override.slice() : base.slice()
  }
  if (base && typeof base === 'object') {
    const out = {}
    for (const key of Object.keys(base)) out[key] = base[key]
    if (override && typeof override === 'object') {
      for (const key of Object.keys(override)) {
        out[key] = key in base ? deepMerge(base[key], override[key]) : override[key]
      }
    }
    return out
  }
  return override === undefined ? base : override
}

/** `1234567` -> `02:03:45` style for hour/minute/second strings. */
function fmtDuration(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '00:00:00'
  const total = Math.floor(ms / 1000)
  const s = total % 60
  const m = Math.floor(total / 60) % 60
  const hh = Math.floor(total / 3600)
  const pad = n => String(n).padStart(2, '0')
  return `${pad(hh)}:${pad(m)}:${pad(s)}`
}

function fmtClock(ts) {
  if (!ts) return '--:--'
  const d = new Date(ts)
  const pad = n => String(n).padStart(2, '0')
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

/** Parse `HH:mm` into minutes since midnight, or null. */
function parseClock(str) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(str || '').trim())
  if (!m) return null
  const hh = Number(m[1])
  const mm = Number(m[2])
  if (hh > 23 || mm > 59) return null
  return hh * 60 + mm
}

function minutesOfDay(date = new Date()) {
  return date.getHours() * 60 + date.getMinutes()
}

class Emitter {
  constructor() {
    this.listeners = new Set()
  }

  subscribe(fn) {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  emit(...args) {
    for (const fn of Array.from(this.listeners)) {
      try {
        fn(...args)
      } catch (err) {
        console.error(err)
      }
    }
  }
}

/** Fixed-size ring buffer used by the log view. */
class RingBuffer {
  constructor(limit = 400) {
    this.limit = limit
    this.items = []
  }

  push(item) {
    this.items.push(item)
    if (this.items.length > this.limit) {
      this.items.splice(0, this.items.length - this.limit)
    }
    return item
  }

  toArray() {
    return this.items.slice()
  }

  clear() {
    this.items.length = 0
  }
}

module.exports = {
  h,
  cx,
  sleep,
  clamp,
  randInt,
  uid,
  deepMerge,
  fmtDuration,
  fmtClock,
  parseClock,
  minutesOfDay,
  Emitter,
  RingBuffer,
}

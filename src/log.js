'use strict'

const { RingBuffer, Emitter, fmtClock } = require('./util')

const LEVELS = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
}

/**
 * Shared log used by the engine, the tasks and the panel.  Kept in memory only:
 * the panel shows it, and it is capped so a long session cannot grow forever.
 */
class Log {
  constructor() {
    this.buffer = new RingBuffer(500)
    this.emitter = new Emitter()
    this.seq = 0
  }

  write(level, message, extra) {
    const entry = {
      id: ++this.seq,
      level,
      message: String(message),
      extra: extra === undefined ? undefined : extra,
      time: Date.now(),
      clock: fmtClock(Date.now()),
    }
    this.buffer.push(entry)
    try {
      const consoleFn = level === 'error' ? console.error : level === 'warn' ? console.warn : console.log
      consoleFn(`[misuzu-auto] ${entry.clock} ${message}`, extra === undefined ? '' : extra)
    } catch (_) {
      /* console is always there in practice */
    }
    this.emitter.emit(entry)
    return entry
  }

  debug(msg, extra) {
    return this.write('debug', msg, extra)
  }

  info(msg, extra) {
    return this.write('info', msg, extra)
  }

  warn(msg, extra) {
    return this.write('warn', msg, extra)
  }

  error(msg, extra) {
    return this.write('error', msg, extra)
  }

  subscribe(fn) {
    return this.emitter.subscribe(fn)
  }

  snapshot() {
    return this.buffer.toArray()
  }

  clear() {
    this.buffer.clear()
    this.emitter.emit(null)
  }

  static levelValue(level) {
    return LEVELS[level] ?? 0
  }
}

module.exports = { log: new Log(), Log }

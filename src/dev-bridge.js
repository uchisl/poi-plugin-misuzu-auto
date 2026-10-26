'use strict'

/**
 * A tiny development command channel.
 *
 * poi is often started without `--remote-debugging-port`, which leaves no way to
 * inspect or drive the plugin from outside.  This module lets a local script hand the
 * plugin a snippet and read back the result through two files in `.dev/`:
 *
 *   .dev/command.json  →  { "id": "...", "code": "return 1 + 1" }
 *   .dev/result.json   ←  { "id": "...", "ok": true, "result": 2 }
 *
 * It is **off unless explicitly enabled** by creating `.dev/enabled` next to it, so a
 * normal install can never be driven this way.  The snippet runs with `require`
 * available, exactly like plugin code, which is why the gate matters.
 *
 * The `code` is the body of an async function; `return` sends a value back.
 */

const fs = require('fs')
const path = require('path')

const DEV_DIR = path.join(__dirname, '..', '.dev')
const ENABLED = path.join(DEV_DIR, 'enabled')
const COMMAND = path.join(DEV_DIR, 'command.json')
const RESULT = path.join(DEV_DIR, 'result.json')
const POLL_MS = 400

let timer = null
let running = false

function enabled() {
  try {
    return fs.existsSync(ENABLED)
  } catch (_) {
    return false
  }
}

function writeResult(payload) {
  try {
    fs.mkdirSync(DEV_DIR, { recursive: true })
    const tmp = `${RESULT}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 1), 'utf8')
    fs.renameSync(tmp, RESULT)
  } catch (err) {
    // nothing useful to do here; the caller will time out
  }
}

async function runCommand(command) {
  const fn = new Function(
    'require',
    'module',
    'exports',
    '__dirname',
    `return (async () => {\n${command.code}\n})()`,
  )
  const module = { exports: {} }
  return fn(require, module, module.exports, __dirname)
}

async function poll() {
  if (running) return
  running = true
  try {
    if (!fs.existsSync(COMMAND)) return
    const raw = fs.readFileSync(COMMAND, 'utf8')
    // remove first so the same command cannot run twice
    fs.unlinkSync(COMMAND)
    let command = null
    try {
      command = JSON.parse(raw)
    } catch (err) {
      writeResult({ id: null, ok: false, error: `命令不是有效 JSON：${err.message}` })
      return
    }
    if (!command || typeof command.code !== 'string') {
      writeResult({ id: command && command.id, ok: false, error: '命令缺少 code' })
      return
    }
    try {
      const result = await runCommand(command)
      writeResult({ id: command.id, ok: true, result: result === undefined ? null : result })
    } catch (err) {
      writeResult({ id: command.id, ok: false, error: (err && err.message) || String(err), stack: err && err.stack })
    }
  } catch (err) {
    // a malformed command file must not kill the poller
  } finally {
    running = false
  }
}

function start() {
  if (timer) return { ok: true, already: true }
  if (!enabled()) return { ok: false, reason: `未启用（需要 ${ENABLED}）` }
  timer = setInterval(() => {
    poll().catch(() => {})
  }, POLL_MS)
  return { ok: true }
}

function stop() {
  if (timer) clearInterval(timer)
  timer = null
  return { ok: true }
}

function isRunning() {
  return Boolean(timer)
}

module.exports = { start, stop, isRunning, DEV_DIR, ENABLED, COMMAND, RESULT }

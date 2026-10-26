'use strict'

const { sleep, randInt, Emitter } = require('./util')
const { log } = require('./log')
const { settings } = require('./settings')
const bridge = require('./bridge')
const poi = require('./poi')
const vision = require('./vision/locate')
const domain = require('./domain')
const guard = require('./guard')

/**
 * Macro runner.
 *
 * A macro is a list of steps recorded from the game (or edited by hand):
 *
 *   { type: 'click', x: 840, y: 660, expect: 'api_req_mission/result' }
 *   { type: 'wait', ms: 800 }
 *   { type: 'key', key: 'Escape' }
 *   { type: 'expect', path: 'api_port/port', timeout: 15000 }
 *
 * `expect` is what makes replay robust: after the click the runner waits for the
 * matching kcsapi response instead of sleeping for a fixed time.  If the game
 * did not answer, the macro aborts instead of clicking blindly on whatever
 * screen is showing.
 */

class Runner {
  constructor() {
    this.emitter = new Emitter()
    this.aborted = false
    this.busy = false
    this.current = null
  }

  subscribe(fn) {
    return this.emitter.subscribe(fn)
  }

  abort(reason) {
    if (!this.busy) return
    this.aborted = true
    this.abortReason = reason || '手动中止'
    log.warn(`中止宏：${this.abortReason}`)
    this.emitter.emit({ phase: 'aborted', reason: this.abortReason })
  }

  delay() {
    const safety = settings.get().safety || {}
    return randInt(safety.minDelay || 900, safety.maxDelay || 2200)
  }

  async run(macro, meta = {}) {
    if (!macro || !Array.isArray(macro.steps) || !macro.steps.length) {
      throw new Error('宏没有可执行的步骤')
    }
    // Fourth gate, and the outermost one: the master switch is checked here as well
    // as in the bridge, so a macro cannot start at all while automation is off.  A
    // run that begins and then gets blocked halfway is much worse than one that
    // never begins — it leaves the game on some half-navigated screen.
    if (!settings.get().master && !meta.manual) {
      throw new Error('总开关已关闭')
    }
    if (this.busy) throw new Error('已有宏正在执行')
    this.busy = true
    try {
      return await this.execute(macro, meta)
    } finally {
      this.busy = false
      this.current = null
      this.aborted = false
      this.abortReason = ''
    }
  }

  /**
   * Run the steps.  Also used by the retreat macro, which is launched from
   * inside a running macro and therefore must bypass the `busy` gate.
   */
  async execute(macro, meta = {}) {
    this.aborted = false
    this.abortReason = ''
    this.current = { macro, meta, index: -1 }
    const total = macro.steps.length
    const startedAt = Date.now()
    this.emitter.emit({ phase: 'start', total, macroId: macro.id, name: macro.name })

    try {
      for (let i = 0; i < macro.steps.length; i += 1) {
        if (this.aborted) throw new Error(this.abortReason || '已中止')
        const step = macro.steps[i]
        this.current.index = i
        this.emitter.emit({ phase: 'step', index: i, total, step })
        log.debug(`步骤 ${i + 1}/${total}：${describeStep(step)}`)
        await this.runStep(step)
        // after every step (and therefore after every battle that the macro
        // waited for) refuse to continue with a 大破 in the fleet
        if (!meta.retreat) await this.guardAgainstTaiha(meta)
        if (i < macro.steps.length - 1) {
          await sleep(step.wait === undefined ? this.delay() : step.wait)
        }
      }
      if (this.aborted) throw new Error(this.abortReason || '已中止')
      const elapsed = Date.now() - startedAt
      log.info(`宏「${macro.name || macro.id}」完成，用时 ${(elapsed / 1000).toFixed(1)}s`)
      this.emitter.emit({ phase: 'done', macroId: macro.id, name: macro.name, elapsed })
      return { ok: true, elapsed }
    } catch (err) {
      const message = err && err.message ? err.message : String(err)
      log.error(`宏「${macro.name || macro.id}」失败：${message}`)
      this.emitter.emit({ phase: 'error', macroId: macro.id, name: macro.name, message })
      throw err
    }
  }

  /**
   * Abort (or retreat) when a ship is 大破.
   *
   * Runs after every step so it catches the state right after a battle result.
   * Advancing with a 大破 is the only way a ship sinks, so this is the one guard
   * that must never be skipped — it is on unless `safety.guardTaiha === false`.
   */
  async guardAgainstTaiha(meta = {}) {
    const cfg = settings.get()
    if (cfg.safety && cfg.safety.guardTaiha === false) return
    if (this.inRetreat) return
    // only meaningful while a fleet is actually at sea: sortie macros carry
    // `taskId: 'sortie'`, anything else (expedition, quest, …) has no battle
    const deckId =
      Number(meta.deckId) || (meta.taskId === 'sortie' ? Number(cfg.sortie && cfg.sortie.fleet) : 0)
    if (!deckId) return
    const stats = domain.fleetStats(deckId)
    if (!stats) return
    const result = guard.findTaiha(stats.ships)
    if (result.ok) return

    const names = guard.describe(result.taiha)
    log.error(`检测到大破：${names}，停止继续前进`)
    this.emitter.emit({ phase: 'taiha', ships: result.taiha, message: names })

    const retreat = cfg.sortie && cfg.sortie.retreatMacro
    if (retreat && Array.isArray(retreat.steps) && retreat.steps.length) {
      try {
        this.inRetreat = true
        log.warn(`执行撤退宏「${retreat.name || retreat.id}」`)
        await this.execute(retreat, { ...meta, retreat: true })
      } catch (err) {
        log.error(`撤退宏失败：${err && err.message}`)
      } finally {
        this.inRetreat = false
      }
    }
    this.aborted = true
    this.abortReason = `大破：${names}`
    throw new Error(this.abortReason)
  }

  async runStep(step) {
    if (!step || !step.type) throw new Error('无效的步骤')
    switch (step.type) {
      case 'click': {
        const waiting = step.expect ? this.expectStep(step) : null
        await bridge.clickGame(step.x, step.y)
        if (waiting) await waiting
        break
      }
      case 'image': {
        // Vision step: locate the button by template match, then click its centre.
        // The response watch starts before the click so a fast reply cannot slip
        // through, but it is discarded when the template is optional and missing.
        let pending = null
        if (step.expect) {
          pending = poi.onceResponse(step.expect, step.timeout || 15000)
          pending.catch(() => {}) // handled below
        }
        let result
        try {
          result = await vision.clickTemplate(step.template, {
            threshold: step.threshold,
            timeout: step.findTimeout || 3000,
          })
        } catch (err) {
          if (pending) pending.catch(() => {})
          if (step.required === false) {
            log.info(`跳过可选步骤「${step.template}」：${err.message}`)
            result = { clicked: false }
          } else {
            throw err
          }
        }
        if (!result.clicked) {
          if (pending) pending.catch(() => {})
          break
        }
        if (pending) await pending
        break
      }
      case 'wait': {
        await sleep(Math.max(0, Number(step.ms) || 0))
        break
      }
      case 'waitImage': {
        await vision.waitFor(step.template, Number(step.timeout) || 10000, { threshold: step.threshold })
        break
      }
      case 'key': {
        await bridge.pressKey(step.key)
        break
      }
      case 'type': {
        await bridge.typeText(step.text || '')
        break
      }
      case 'expect': {
        await this.waitFor(step.path, step.timeout)
        break
      }
      default:
        throw new Error(`未知步骤类型：${step.type}`)
    }
  }

  expectStep(step) {
    return this.waitFor(step.expect, step.timeout).catch(err => {
      throw new Error(`点击后没有等到 ${step.expect}：${err.message}`)
    })
  }

  waitFor(path, timeout) {
    const limit = Number(timeout) || 15000
    return poi.onceResponse(path, limit)
  }
}

function describeStep(step) {
  switch (step.type) {
    case 'click':
      return `点击 (${Math.round(step.x)}, ${Math.round(step.y)})${step.label ? ` ${step.label}` : ''}${
        step.expect ? ` → 等待 ${step.expect}` : ''
      }`
    case 'image':
      return `识别并点击「${step.template}」${step.expect ? ` → 等待 ${step.expect}` : ''}`
    case 'waitImage':
      return `等待画面「${step.template}」`
    case 'wait':
      return `等待 ${step.ms}ms`
    case 'key':
      return `按键 ${step.key}`
    case 'type':
      return `输入 ${step.text}`
    case 'expect':
      return `等待 ${step.path}`
    default:
      return JSON.stringify(step)
  }
}

const runner = new Runner()

module.exports = { runner, Runner, describeStep }

'use strict'

const { Emitter, sleep, uid } = require('./util')
const { log } = require('./log')
const { settings } = require('./settings')
const bridge = require('./bridge')
const poi = require('./poi')

/**
 * Records what the player does in the game and turns it into a replayable macro.
 *
 * Clicks are captured inside the game page (all frames), converted back into
 * 1200x720 game coordinates, and paired with the kcsapi response that arrived
 * shortly afterwards.  That response becomes the step's `expect` guard, which is
 * what keeps replay safe: a click is only followed by the next one when the game
 * actually reacted.
 */

const RESPONSE_WINDOW_MS = 2500

class Recorder {
  constructor() {
    this.emitter = new Emitter()
    this.active = false
    this.steps = []
    this.responses = []
    this.pollTimer = null
    this.offResponse = null
    this.startedAt = 0
  }

  subscribe(fn) {
    return this.emitter.subscribe(fn)
  }

  emit() {
    this.emitter.emit({ active: this.active, steps: this.steps.slice() })
  }

  getSteps() {
    return this.steps.slice()
  }

  async start() {
    if (this.active) return
    this.steps = []
    this.responses = []
    this.startedAt = Date.now()
    await bridge.startRecorder()
    this.offResponse = poi.onResponse(detail => {
      this.responses.push({ path: detail.path, time: detail.time || Date.now() })
      if (this.responses.length > 200) this.responses.splice(0, 100)
    })
    this.active = true
    this.emit()
    log.info('开始录制：请在游戏里完成一次操作，完成后点「停止录制」')
    this.pollTimer = setInterval(() => {
      this.poll().catch(err => log.debug(`录制轮询失败：${err && err.message}`))
    }, 500)
  }

  async stop() {
    if (!this.active) return this.steps.slice()
    this.active = false
    if (this.pollTimer) clearInterval(this.pollTimer)
    this.pollTimer = null
    if (this.offResponse) this.offResponse()
    this.offResponse = null
    try {
      await this.poll()
    } catch (_) {
      /* best effort */
    }
    try {
      await bridge.stopRecorder()
    } catch (_) {
      /* best effort */
    }
    log.info(`录制结束，共 ${this.steps.length} 步`)
    this.emit()
    return this.steps.slice()
  }

  /**
   * Drain captured clicks and convert them into steps.
   * The measured play area is used to translate a click back into game space.
   */
  async poll() {
    if (!this.active) return []
    const clicks = await bridge.drainRecordedClicks()
    if (!clicks.length) return []
    const contents = bridge.getGameWebContents()
    const rect = contents ? await bridge.measure(contents) : null
    if (!rect) return []
    const cfg = settings.get()
    const coords = cfg.coords || {}
    const scale = Number(coords.scale) || 1
    const offsetX = Number(coords.offsetX) || 0
    const offsetY = Number(coords.offsetY) || 0
    const created = []
    for (const click of clicks) {
      // clicks from sub-frames are already relative to the game area
      const localX = click.frame === 0 ? click.x - rect.x : click.x
      const localY = click.frame === 0 ? click.y - rect.y : click.y
      const gx = ((localX - offsetX) / scale / rect.width) * bridge.GAME_WIDTH
      const gy = ((localY - offsetY) / scale / rect.height) * bridge.GAME_HEIGHT
      if (!Number.isFinite(gx) || !Number.isFinite(gy)) continue
      if (gx < 0 || gx > bridge.GAME_WIDTH || gy < 0 || gy > bridge.GAME_HEIGHT) continue
      const step = {
        id: uid('step'),
        type: 'click',
        x: Math.round(gx),
        y: Math.round(gy),
        label: '',
        wait: 900,
        expect: this.guessExpect(click.t),
      }
      this.steps.push(step)
      created.push(step)
    }
    if (created.length) {
      log.debug(`录制到 ${created.length} 次点击`)
      this.emit()
    }
    return created
  }

  /** The response that followed this click, if any. */
  guessExpect(clickTime) {
    const candidate = this.responses.find(
      response => response.time >= clickTime - 100 && response.time <= clickTime + RESPONSE_WINDOW_MS,
    )
    if (!candidate) return undefined
    return candidate.path
  }

  updateStep(id, patch) {
    const step = this.steps.find(item => item.id === id)
    if (!step) return
    Object.assign(step, patch)
    this.emit()
  }

  removeStep(id) {
    this.steps = this.steps.filter(item => item.id !== id)
    this.emit()
  }

  clear() {
    this.steps = []
    this.emit()
  }

  toMacro(name) {
    const steps = this.steps.map(step => {
      const out = { type: step.type, x: step.x, y: step.y, wait: step.wait }
      if (step.expect) out.expect = step.expect
      if (step.label) out.label = step.label
      return out
    })
    return { id: uid('macro'), name: name || `录制 ${new Date().toLocaleString()}`, steps }
  }
}

const recorder = new Recorder()

module.exports = { recorder, Recorder, sleep }

'use strict'

// Each test file runs in a separate process. Only the scheduler and the
// dailyCraft state machine are live here, all client operations are simulated.
const assert = require('assert')
const { Engine } = require('../src/engine')
const { settings, DEFAULTS } = require('../src/settings')
const factory = require('../src/factory-flow')
const modernize = require('../src/modernize-flow')
const { TASKS, evaluateAll } = require('../src/tasks')
const cfg = {
  ...DEFAULTS, master: true, dailyCraft: { enabled: true },
  questChain: { enabled: false }, sortie: { enabled: true }, modernize: { enabled: true },
}
settings.get = () => cfg
settings.update = fn => Object.assign(cfg, fn(cfg))
const engine = new Engine()
const exped = require('../src/expedition-flow')
exped.gameNotStarted = async () => false
require('../src/sortie-flow').currentSortieDeck = () => null
require('../src/remodel-flow').readiness = modernize.readiness = () => ({ ok: true })
const evaluated = []
for (const task of TASKS) {
  if (['game-start', 'dailyCraft'].includes(task.id)) continue
  task.evaluate = () => {
    evaluated.push(task.id)
    return { taskId: task.id, flow: { type: task.id } }
  }
}
const ids = () => evaluateAll({ settings: cfg }).map(p => p.taskId)

async function run() {
  assert.deepStrictEqual(ids(), ['dailyCraft'])
  assert.deepStrictEqual(evaluated, [])
  assert.deepStrictEqual(evaluateAll({ settings: { dailyCraft: { enabled: true } }, gameNotStarted: true })
    .map(p => p.taskId), ['game-start'])

  engine.cooldowns.dailyCraft = Date.now() + 60000
  assert.deepStrictEqual((await engine.collectProposals()).proposals, [])
  assert.deepStrictEqual((await engine.runExpeditionGap()).ran, [])
  assert.deepStrictEqual(evaluated, [])
  engine.idleSince = Date.now() - 600000
  assert.strictEqual(engine.shouldRefreshPort(cfg), false)

  // A queue that already owns the client starts first.
  cfg.questChain.enabled = true
  assert.ok(!ids().includes('dailyCraft'))
  cfg.questChain.enabled = false

  // Reproduce the interval between collecting the ships and FD5.
  const board = [{ no: 609, state: 2 }]
  require('../src/quest-data').known = () => board
  const quests = require('../src/quest-flow')
  quests.refreshQuestList = async () => ({ ok: true, quests: board })
  quests.leaveQuestScreen = async () => ({ ok: true })
  await factory.resume()
  assert.strictEqual(factory.progress().step, 'fd5-scrap')
  cfg.questChain.enabled = true
  assert.deepStrictEqual(ids(), ['dailyCraft'])
  cfg.questChain.enabled = false

  const blocked = await modernize.runModernize(null, { manual: true })
  assert.strictEqual(blocked.ok, false)
  assert.match(blocked.reason, /工厂日常/)
  let consumed = false
  modernize.runModernize = async () => { consumed = true; return { ok: true } }
  await engine.runProposalInner({ taskId: 'modernize', flow: { type: 'modernize' } })
  assert.strictEqual(consumed, false)
  await assert.rejects(engine.runManual({ taskId: 'repair', flow: { type: 'repair' } }), /工厂日常/)

  cfg.dailyCraft.enabled = false
  assert.ok(ids().includes('modernize'))
  cfg.dailyCraft.enabled = true
  factory.runStep = async () => ({ ok: true, done: true })
  await engine.runProposalInner({ taskId: 'dailyCraft', flow: { type: 'dailyCraft' } })
  assert.strictEqual(cfg.dailyCraft.enabled, false)
  assert.strictEqual(cfg.modernize.enabled, true)
  assert.ok(ids().includes('modernize'))
  console.log('8 tests passed')
}
run().catch(err => { console.error(err); process.exitCode = 1 })

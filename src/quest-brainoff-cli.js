'use strict'

// Child process only. Capture the structured rates of the exact item the CLI exports.
// The CLI text omits B wins and includes several runners-up with their own statistics.
const path = require('path')
const fs = require('fs')
const cli = process.argv[2]
process.argv.splice(1, 1)
// Scope the equipment policy to this quest CLI child, including carrier refinement.
const loader = require(path.join(path.dirname(cli), 'data', 'portLoader'))
const loadPort = loader.loadPort
loader.loadPort = (...args) => require('./quest-inventory').forQuest(loadPort(...args))
const bridge = require(path.join(path.dirname(cli), 'planBridge'))
const build = bridge.buildPlanFromOptItem
bridge.buildPlanFromOptItem = function (map, item, options) {
  const rank = process.env.MISUZU_BOSS_RANK
  if (['S', 'A', 'B'].includes(rank) && item.result.rates['boss' + rank] >= 30 && !item.support?.fleets?.length) {
    try {
      item = require('./quest-carrier').refine(path.dirname(cli), map, item, options, rank)
    } catch (err) {
      console.log('⚠ 空母复验失败，沿用原方案：' + err.message)
    }
  }
  const plan = build(map, item, options)
  // Same fallback mapping as brainoff's in-game advice. POI's live fcd.map takes precedence.
  const base = map.split('-').slice(0, 2).join('-')
  const data = path.join(path.dirname(cli), 'data')
  const cells = {
    ...require(path.join(data, 'maps')).POI_CELLS?.[base],
    ...require(path.join(data, 'empiricalComps')).POI_NODE_LETTER?.[base],
  }
  fs.writeFileSync(process.env.KC_PLAN_PATH + '.result', JSON.stringify({
    rates: item.result.rates, cells, bossNode: options.bossNode,
    kills: item.result.targetMetrics?.kills?.mean,
  }))
  return plan
}
require(cli)

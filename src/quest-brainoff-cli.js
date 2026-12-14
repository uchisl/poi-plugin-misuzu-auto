'use strict'

// Child process only. Capture the structured rates of the exact item the CLI exports.
// The CLI text omits B wins and includes several runners-up with their own statistics.
const path = require('path')
const fs = require('fs')
const cli = process.argv[2]
process.argv.splice(1, 1)
const bridge = require(path.join(path.dirname(cli), 'planBridge'))
const build = bridge.buildPlanFromOptItem
bridge.buildPlanFromOptItem = function (map, item, options) {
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
  }))
  return plan
}
require(cli)

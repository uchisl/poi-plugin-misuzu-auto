'use strict'

/**
 * poi-plugin-misuzu-auto
 *
 * Entry point for poi v11/v12.  poi spreads the module exports onto the plugin
 * descriptor, so `reactClass`, `pluginDidLoad` and `pluginWillUnload` are the
 * only things it needs from here.
 */

const { Panel } = require('./src/ui/panel')
const { engine } = require('./src/engine')
const { settings } = require('./src/settings')
const { log } = require('./src/log')
const poi = require('./src/poi')
const learn = require('./src/learn')

const NAME = require('./package.json').name

let offResponse = null

function pluginDidLoad() {
  try {
    poi.installBus()
    settings.get()

    // Listen for the quest list from the moment the plugin loads, not from the first time the quest
    // flow happens to run.  The client sends the whole board when the quest screen is opened, and the
    // screen is usually opened by the player long before the automation gets there — measured, one
    // packet of 124 quests arrived while nothing was listening, and the plugin went on believing it
    // had 2 quests and that the dailies were all finished.
    require('./src/quest-flow').installQuestWatcher()

    engine.start()
    offResponse = poi.onResponse(detail => {
      const path = String((detail && detail.path) || '')
      if (path.endsWith('api_req_mission/result')) {
        try {
          learn.recordMissionResult(detail)
        } catch (err) {
          log.error(`记录远征收益失败：${err && err.message}`)
        }
      }
    })
    log.info('美铃小助手已加载：远征 / 修理 / 周回 / 任务')
  } catch (err) {
    log.error(`初始化失败：${err && err.stack ? err.stack : err}`)
  }
}

function pluginWillUnload() {
  try {
    if (offResponse) offResponse()
    offResponse = null
    engine.stop()
    // poi unloads a plugin by dropping it from `require.cache` and loading it again, so the `window`
    // listeners this copy put there outlive it.  Take them off, or every reload leaves another handler
    // behind feeding responses into a module nobody can reach.
    poi.uninstallBus()
    log.info('美铃小助手已卸载')
  } catch (err) {
    log.error(`卸载失败：${err && err.message}`)
  }
}

exports.NAME = NAME
exports.reactClass = Panel
exports.pluginDidLoad = pluginDidLoad
exports.pluginWillUnload = pluginWillUnload

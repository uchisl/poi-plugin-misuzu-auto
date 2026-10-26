'use strict'

/**
 * poi-plugin-kan-auto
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

const NAME = 'poi-plugin-kan-auto'

let offResponse = null

function pluginDidLoad() {
  try {
    poi.installBus()
    settings.get()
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
    log.info('自动提督已加载：远征 / 修理 / 周回 / 任务')
  } catch (err) {
    log.error(`初始化失败：${err && err.stack ? err.stack : err}`)
  }
}

function pluginWillUnload() {
  try {
    if (offResponse) offResponse()
    offResponse = null
    engine.stop()
    log.info('自动提督已卸载')
  } catch (err) {
    log.error(`卸载失败：${err && err.message}`)
  }
}

exports.NAME = NAME
exports.reactClass = Panel
exports.pluginDidLoad = pluginDidLoad
exports.pluginWillUnload = pluginWillUnload

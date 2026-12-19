'use strict'

/**
 * Headless smoke test: import the plugin the same way poi does (dynamic import
 * of a CJS entry, then spread the namespace) and render the panel with
 * react-dom/server.  Catches bad hooks, broken element trees and missing
 * exports without needing an Electron window.
 */

const assert = require('assert')
const fs = require('fs')
const path = require('path')
const { pathToFileURL } = require('url')

const storage = {}
global.window = {
  config: {
    get: (key, fallback) => (key in storage ? storage[key] : fallback),
    set: (key, value) => {
      storage[key] = value
    },
  },
  addEventListener() {},
  removeEventListener() {},
  localStorage: { getItem: () => null, setItem() {} },
}
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: { clipboard: { writeText: async () => {} } },
})

async function main() {
  const entry = path.join(__dirname, '..', 'index.js')
  const ns = await import(pathToFileURL(entry).href)
  console.log('namespace keys:', Object.keys(ns))
  assert.strictEqual(typeof ns.reactClass, 'function', 'reactClass must be a named export')
  assert.strictEqual(typeof ns.pluginDidLoad, 'function', 'pluginDidLoad must be a named export')
  assert.strictEqual(typeof ns.NAME, 'string')

  const React = require('react')
  const { renderToString } = require('react-dom/server')
  const Panel = ns.reactClass

  // pluginDidLoad starts the scheduler; that is fine headlessly
  ns.pluginDidLoad()

  const html = renderToString(React.createElement(Panel))
  assert.ok(html.length > 100, 'panel should render content')
  assert.ok(html.includes('美铃小助手'), 'panel header should render')
  console.log('rendered length:', html.length)

  // switch through every tab by rendering each one directly
  const panelModule = require('../src/ui/panel')
  for (const tab of ['overview', 'expedition', 'fleet', 'modernize', 'repair', 'sortie', 'practice', 'special', 'quest', 'record', 'vision', 'log', 'settings']) {
    const html2 = renderToString(React.createElement(panelModule.Panel, { initialTab: tab }))
    if (tab === 'practice') assert(html2.includes('固定阵容练级') && html2.includes('下一次刷新'))
    assert.ok(html2.includes('美铃小助手'))
    console.log(`tab ${tab}: ok (${html2.length} bytes)`)
  }

  // The two advanced tools are hidden from the tab bar, opened from 设置, and still render when
  // addressed directly so the settings buttons have somewhere to go.
  const panelSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'panel.js'), 'utf8')
  const tabsBlock = panelSrc.match(/const TABS = \[([\s\S]*?)\n\]/)
  assert.ok(tabsBlock, 'the tab list is found')
  assert.doesNotMatch(tabsBlock[1], /id: 'calibrate'/, 'calibration is not a visible tab')
  assert.doesNotMatch(tabsBlock[1], /id: 'vision'/, 'vision is not a visible tab')
  assert.match(panelSrc, /'打开画面校准'/)
  assert.match(panelSrc, /'打开模板识别'/)
  assert.match(panelSrc, /onOpenTab: setTab/, 'settings can switch to a hidden tool')
  assert.match(panelSrc, /toolView\(h\(CalibrationTab\)\)/)
  assert.match(panelSrc, /toolView\(h\(VisionTab\)\)/)
  for (const [tab, marker] of [['calibrate', '画面校准'], ['vision', '截图与模板']]) {
    const toolHtml = renderToString(React.createElement(panelModule.Panel, { initialTab: tab }))
    assert.ok(toolHtml.includes('← 返回设置'), `${tab} offers a way back`)
    assert.ok(toolHtml.includes(marker), `${tab} still renders its content`)
  }
  const settingsHtml = renderToString(React.createElement(panelModule.Panel, { initialTab: 'settings' }))
  assert.ok(settingsHtml.includes('工具入口'), 'settings exposes the hidden tools')
  assert.ok(settingsHtml.includes('打开画面校准'))
  assert.ok(settingsHtml.includes('打开模板识别'))
  assert.match(settingsHtml, /错误冷却/)
  assert.match(settingsHtml, /时间窗口/)
  assert.doesNotMatch(settingsHtml, /操作间隔|坐标校准|测试点击|坐标偏移/)
  const { describe } = require('../src/sortie-presets')
  assert.match(describe({ formation: 1, nodes: [{ formation: 5 }] }), /単横/)
  assert.match(describe({ nodes: [{ formation: 2 }, { formation: 1 }] }), /逐点阵型/)

  // 总览 carries the module switches, but the expedition recommendation lives at the bottom of the
  // 远征 page only — the overview copy used a different ranking and confused the two.
  assert.ok(html.includes('模块开关'), 'overview has a module switch section')
  for (const label of ['周回捞船', '自动入渠', '领取与接取']) {
    assert.ok(html.includes(label), `overview exposes ${label}`)
  }
  for (const label of ['远征刷闪', '偷资源', '单独刷闪']) {
    assert.ok(!html.includes(label), `overview must not expose ${label}`)
  }
  assert.ok(!html.includes('远征推荐（按当前资源缺口）'), 'overview no longer ranks expeditions')
  const expeditionHtml = renderToString(React.createElement(panelModule.Panel, { initialTab: 'expedition' }))
  assert.ok(expeditionHtml.includes('远征推荐（资源感知）'), 'expedition page owns the recommendation')

  // Boss stop rule: the sortie page carries the dropdown and the count input.
  const sortieHtml = renderToString(React.createElement(panelModule.Panel, { initialTab: 'sortie' }))
  assert.ok(sortieHtml.includes('Boss 停止'), 'sortie page exposes the Boss stop rule')
  for (const label of ['不检测', '到达', 'B胜', 'A胜', 'S胜']) {
    assert.ok(sortieHtml.includes(label), `sortie dropdown offers ${label}`)
  }
  assert.ok(sortieHtml.includes('次达成后停止'), 'sortie page shows the count')
  assert.ok(!sortieHtml.includes('偷资源（刷喷火）'), 'the sortie page no longer carries the reload flows')

  assert.match(sortieHtml, /逐点设置/)
  assert.match(sortieHtml, /出击前补给/)
  const specialHtml = renderToString(React.createElement(panelModule.Panel, { initialTab: 'special' }))
  assert.match(tabsBlock[1], /id: 'special'/, 'the special sorties have their own tab')
  assert.ok(specialHtml.includes('偷资源（刷喷火）'), 'spray farming moved to the special page')
  assert.ok(specialHtml.includes('刷资材'), 'material farming is on the special page')
  assert.ok(specialHtml.includes('2-4（固定）'), 'the material map is fixed to 2-4')
  assert.ok(specialHtml.includes('第二个罗盘'), 'spray reloads on the second compass')
  assert.ok(specialHtml.includes('第三个罗盘'), 'material farming reloads on the third compass')

  ns.pluginWillUnload()
  console.log('\nheadless smoke test passed')
}

main().catch(err => {
  console.error(err)
  process.exit(1)
})

'use strict'

/**
 * Headless smoke test: import the plugin the same way poi does (dynamic import
 * of a CJS entry, then spread the namespace) and render the panel with
 * react-dom/server.  Catches bad hooks, broken element trees and missing
 * exports without needing an Electron window.
 */

const assert = require('assert')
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
  assert.ok(html.includes('自动提督'), 'panel header should render')
  console.log('rendered length:', html.length)

  // switch through every tab by rendering each one directly
  const panelModule = require('../src/ui/panel')
  for (const tab of ['overview', 'expedition', 'fleet', 'repair', 'sortie', 'quest', 'record', 'vision', 'log', 'settings']) {
    const html2 = renderToString(React.createElement(panelModule.Panel, { initialTab: tab }))
    assert.ok(html2.includes('自动提督'))
    console.log(`tab ${tab}: ok (${html2.length} bytes)`)
  }

  ns.pluginWillUnload()
  console.log('\nheadless smoke test passed')
}

main().catch(err => {
  console.error(err)
  process.exit(1)
})

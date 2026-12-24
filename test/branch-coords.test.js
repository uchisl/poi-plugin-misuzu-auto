'use strict'

/**
 * Planned 能動分岐 routing tests.
 *
 * A brainoff plan lists one direction per branch node (`routeChoices`, e.g. `{ A: 'D' }`).  The
 * continuous quest carries that map on its tactics, and at the branch the sortie flow clicks the
 * target node's icon.  These tests pin:
 *
 *   1. the embedded coordinate / edge table is complete and every branch can be turned into a
 *      click point from a cell number alone (edges fallback without poi's fcd.map),
 *   2. poi's live `fcd.map` route wins over the embedded edges when both are present,
 *   3. a live mismatch (the branch does not offer the planned target) refuses the press rather
 *      than clicking the wrong road,
 *   4. branch-point uses the planned press even when the manual `sortie.branch` switch is off,
 *      and still falls back to manual points when the plan names no route.
 */

const assert = require('assert')
const coords = require('../src/branch-coords')
const branch = require('../src/branch-point')
const { composition } = require('../src/quest-brainoff')
const { sortieOptions } = require('../src/quest-chain')

const DATA = require('../src/data/branch-coords.json')
const mapPacket = body => ({ path: '/kcsapi/api_req_map/next', body })

let passed = 0
async function test(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`  ok  ${name}`)
  } catch (err) {
    console.error(`FAIL  ${name}`)
    throw err
  }
}

async function main() {
  console.log('branch coordinate data')

  await test('7 maps, 12 branch nodes and 24 options with canvas-valid target coordinates', () => {
    const maps = Object.keys(DATA.maps).sort()
    assert.deepStrictEqual(maps, ['4-5', '5-3', '5-5', '5-6', '6-3', '7-4', '7-5'])
    let nodes = 0
    let options = 0
    for (const [map, data] of Object.entries(DATA.maps)) {
      for (const [from, targets] of Object.entries(data.branches)) {
        nodes += 1
        assert.ok(Array.isArray(data.nodes[from]), `${map} ${from} source coordinate`)
        for (const to of targets) {
          options += 1
          const spot = coords.branchSpot(map, from, to)
          assert.ok(spot, `${map} ${from}->${to} has a click point`)
          assert.ok(spot.x > 0 && spot.x < 1200 && spot.y > 0 && spot.y < 720, `${map} ${from}->${to} on canvas`)
        }
      }
      for (const [cell, edge] of Object.entries(data.edges)) {
        assert.ok(Array.isArray(edge) && edge.length >= 2 && edge[1], `${map} edge ${cell} shape`)
      }
    }
    assert.strictEqual(nodes, 12)
    assert.strictEqual(options, 24)
    assert.strictEqual(coords.branchSpot('4-5', 'A', 'D').x, 890)
    assert.strictEqual(coords.branchSpot('4-5', 'A', 'D').y, 352)
    assert.strictEqual(coords.branchSpot('5-6', 'I', 'O').x, 679)
    assert.strictEqual(coords.branchSpot('7-5', 'H', 'K').y, 387)
    assert.strictEqual(coords.branchSpot('4-5', 'A', 'C'), null, 'not an offered direction')
    assert.strictEqual(coords.branchSpot('2-5', 'A', 'B'), null, 'map without branches')
  })

  await test('every branch node resolves from its incoming cell and every option from its outgoing cell', () => {
    for (const [map, data] of Object.entries(DATA.maps)) {
      for (const [from, targets] of Object.entries(data.branches)) {
        const incoming = Object.entries(data.edges).find(([, edge]) => edge[1] === from)
        assert.ok(incoming, `${map} ${from} incoming edge`)
        const outgoing = Object.entries(data.edges).filter(([, edge]) => edge[0] === from)
        for (const to of targets) {
          const pick = coords.routePick({
            map,
            cell: Number(incoming[0]),
            choices: outgoing.map(([id]) => Number(id)),
            routeChoices: { [from]: to },
          })
          assert.strictEqual(pick.ok, true, `${map} ${from}->${to}: ${pick.reason || ''}`)
          assert.strictEqual(pick.from, from)
          assert.strictEqual(pick.to, to)
          assert.deepStrictEqual([pick.x, pick.y], data.nodes[to])
        }
      }
    }
  })

  await test('map ids normalise phase suffixes and legacy prefixes', () => {
    assert.strictEqual(coords.baseMap('5-6-2'), '5-6')
    assert.strictEqual(coords.baseMap('World 4-5'), '4-5')
    assert.strictEqual(coords.baseMap('7-5'), '7-5')
    assert.strictEqual(coords.letterAt('5-6-2', 28), 'O')
    assert.strictEqual(coords.letterAt('5-5', 6), 'F')
  })

  await test("poi's live fcd route wins over the embedded edges", () => {
    const fcd = { '4-5': { route: { 1: ['Start', 'i'] } } }
    assert.strictEqual(coords.letterAt('4-5', 1), 'A')
    assert.strictEqual(coords.letterAt('4-5', 1, fcd), 'I')
  })

  await test('a live branch that does not offer the planned target is refused', () => {
    // At 4-5 A the offered cells are B and D; a plan asking D must not be clicked when the client
    // only offers B (that would mean the cell mapping and the plan disagree).
    const bad = coords.routePick({ map: '4-5', cell: 1, choices: [2], routeChoices: { A: 'D' } })
    assert.strictEqual(bad.ok, false)
    assert.match(bad.reason, /不含方案目标 D/)
  })

  await test('missing map, route, cell or branch reports a reason instead of throwing', () => {
    assert.match(coords.routePick({ map: '9-9', cell: 1, routeChoices: { A: 'B' } }).reason, /没有能动分歧坐标数据/)
    assert.match(coords.routePick({ map: '4-5', cell: 1, routeChoices: {} }).reason, /没有指定分歧路线/)
    assert.match(coords.routePick({ map: '4-5', cell: 999, routeChoices: { A: 'D' } }).reason, /无法识别/)
    assert.match(coords.routePick({ map: '4-5', cell: 1, routeChoices: { C: 'D' } }).reason, /没有节点 A/)
    assert.match(coords.routePick({ map: '4-5', cell: 1, routeChoices: { A: 'C' } }).reason, /没有通往 C 的分支/)
    assert.strictEqual(coords.hasBranches('4-5'), true)
    assert.strictEqual(coords.hasBranches('2-5'), false)
  })

  console.log('choosing the planned direction')

  const at45A = () => {
    branch.reset()
    branch.noteResponse(mapPacket({
      api_no: 1, api_event_id: 6, api_event_kind: 2, api_select_route: { api_select_cells: [2, 4] },
    }))
  }

  await test('the planned route presses the target node even with the manual switch off', async () => {
    at45A()
    const taps = []
    const result = await branch.chooseDirection({
      tap: async (point, label) => { taps.push({ point, label }) },
      cfg: { enabled: false, points: [] },
      map: '4-5', routeChoices: { A: 'D' }, confirmScreen: false,
    })
    assert.strictEqual(result.handled, true)
    assert.strictEqual(result.x, 890)
    assert.strictEqual(result.y, 352)
    assert.deepStrictEqual(taps, [{ point: { gx: 890, gy: 352 }, label: '能动分歧' }])
    assert.strictEqual(branch.atBranchPoint(), false, 'the choice is cleared before the press')
  })

  await test('the planned route wins over a manual point for the same cell', async () => {
    at45A()
    const taps = []
    const result = await branch.chooseDirection({
      tap: async point => { taps.push(point) },
      cfg: { enabled: true, points: [{ cell: 1, x: 600, y: 640 }] },
      map: '4-5', routeChoices: { A: 'D' }, confirmScreen: false,
    })
    assert.strictEqual(result.x, 890)
    assert.deepStrictEqual(taps, [{ gx: 890, gy: 352 }])
  })

  await test('a plan without a route still falls back to the manual points', async () => {
    at45A()
    const taps = []
    const result = await branch.chooseDirection({
      tap: async point => { taps.push(point) },
      cfg: { enabled: true, points: [{ cell: 1, x: 600, y: 640 }] },
      map: '4-5', confirmScreen: false,
    })
    assert.strictEqual(result.handled, true)
    assert.deepStrictEqual(taps, [{ gx: 600, gy: 640 }])
  })

  await test('without plan or manual point the old "no press configured" reason remains', async () => {
    at45A()
    const result = await branch.chooseDirection({
      cfg: { enabled: false, points: [] }, map: '4-5', confirmScreen: false,
    })
    assert.strictEqual(result.handled, false)
    assert.match(result.reason, /没有配置点击位置/)
    assert.strictEqual(branch.atBranchPoint(), true, 'nothing was pressed')
  })

  await test('a plan route that names no direction for this branch explains why', async () => {
    at45A()
    const result = await branch.chooseDirection({
      cfg: { enabled: false, points: [] }, map: '4-5', routeChoices: { C: 'D' }, confirmScreen: false,
    })
    assert.strictEqual(result.handled, false)
    assert.match(result.reason, /方案路线不可用：方案的分歧路线里没有节点 A/)
  })

  await test('a refused planned press reports why and leaves the prompt up', async () => {
    at45A()
    const taps = []
    const result = await branch.chooseDirection({
      tap: async point => { taps.push(point) },
      cfg: { enabled: false, points: [] },
      map: '4-5', routeChoices: { A: 'C' }, confirmScreen: false,
    })
    assert.strictEqual(result.handled, false)
    assert.match(result.reason, /方案路线不可用：.*没有通往 C 的分支/)
    assert.match(result.reason, /，方案路线不可用/)
    assert.deepStrictEqual(taps, [])
    assert.strictEqual(branch.atBranchPoint(), true)
    branch.reset()
  })

  console.log('plan route through the continuous quest')

  await test('brainoff routeChoices reach tactics and sortie options', () => {
    const q = { code: 'BwX', map: '5-5' }
    const raw = {
      map: '5-5', ships: [{ rosterId: 10, slots: [null] }],
      formations: { default: 4 }, routeChoices: { f: 'd' },
    }
    const plan = composition(q, raw, {})
    assert.deepStrictEqual(plan.tactics.routeChoices, { F: 'D' })
    const options = sortieOptions(q, plan)
    assert.deepStrictEqual(options.tactics.routeChoices, { F: 'D' })
    assert.strictEqual(options.tactics.map, '5-5')
    const wrapped = composition(q, { plans: [raw], activeIndex: 0 }, {})
    assert.deepStrictEqual(wrapped.tactics.routeChoices, { F: 'D' })
    const plain = composition({ code: 'BwY', map: '2-5' }, {
      map: '2-5', ships: [{ rosterId: 10, slots: [null] }],
    }, {})
    assert.strictEqual('routeChoices' in plain.tactics, false, 'maps without a route stay clean')
  })

  await test('a phase-suffixed plan map still resolves the base branch table', () => {
    const q = { code: 'BwZ', map: '5-6-3' }
    const raw = {
      map: '5-6-3', ships: [{ rosterId: 10, slots: [null] }],
      formations: { default: 1 }, routeChoices: { I: 'O', O: 'P' },
    }
    const plan = composition(q, raw, {})
    const options = sortieOptions(q, plan)
    assert.deepStrictEqual(options.tactics.routeChoices, { I: 'O', O: 'P' })
    const pick = coords.routePick({
      map: '5-6-3', cell: 20, choices: [21, 28], routeChoices: options.tactics.routeChoices,
    })
    assert.strictEqual(pick.ok, true)
    assert.deepStrictEqual([pick.x, pick.y], [679, 266])
  })

  console.log(`\n${passed} tests passed`)
}

main().catch(err => {
  console.error(err)
  process.exit(1)
})

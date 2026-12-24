'use strict'

const { h } = require('../util')
const { Row, Select, Switch, Hint } = require('./kit')
const plan = require('../lbas-plan')

function Lbas({ sortie, patch }) {
  const map = (Number(sortie.world) || 1) + '-' + (Number(sortie.mapIndex) + 1)
  if (!plan.bosses[map]) return null
  const cfg = sortie.lbas?.[map] || {}
  const update = delta => patch('sortie.lbas', { ...sortie.lbas, [map]: { ...cfg, ...delta } })
  let def
  try { def = plan.spec(map) }
  catch (err) { return h(Hint, null, '无法加载陆航地图 · ' + err.message) }
  const nodes = Object.entries(def.distances).map(([value, radius]) => ({
    value, label: value + (value === plan.bosses[map] ? ' Boss' : '') + ' · 航程 ' + radius,
  }))
  const modes = ['保持现状', '待机', '出击', '防空', '退避', '休息']
    .map((label, i) => ({ label, value: i ? String(i - 1) : 'keep' }))
  const targets = Array.from({ length: def.sortieSquadrons }, (_, i) =>
    [0, 1].map(j => cfg.targets?.[i]?.[j] || plan.bosses[map]))
  return h('div', null,
    h(Row, { label: '基地航空队' },
      h(Switch, { checked: !!cfg.enabled, label: map + ' 自动投点', onChange: enabled => update({ enabled }) })),
    cfg.enabled && h('div', null,
      h(Row, { label: '出击准备' },
        h(Switch, { checked: cfg.supply !== false, label: '自动补充飞机', onChange: supply => update({ supply }) }),
        h(Switch, { checked: !!cfg.auto, label: 'BrainOff 配队、换装和陆航换机', onChange: auto => update({ auto }) })),
      cfg.auto && h(Hint, null, '使用第一舰队和逐点战术，暂停轮换。请将 ' + def.sortieSquadrons +
        ' 支航空队设为出击。换机和补充会消耗资源，卸下的飞机可能进入转场。'),
      h(Row, { label: '基地状态' }, ...Array.from({ length: def.maxBases }, (_, i) => {
        const rid = i + 1
        return h('span', { key: rid }, '第' + rid + '队 ', h(Select, {
          value: cfg.actions?.[rid] ?? 'keep', options: modes,
          onChange: value => update({ actions: { ...cfg.actions, [rid]: value } }),
        }))
      })),
      ...targets.map((pair, i) => h(Row, { key: i, label: '出击队 ' + (i + 1) }, ...pair.map((value, j) =>
        h('span', { key: j }, '第' + (j + 1) + '波 ', h(Select, {
          value, options: nodes, onChange: letter => {
            targets[i][j] = letter
            update({ targets })
          },
        }))))),
      h(Hint, null, '按出击基地编号从小到大分配。两波可选同一点，默认集中攻击 Boss。')))
}

module.exports = { Lbas }

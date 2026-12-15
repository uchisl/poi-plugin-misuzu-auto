'use strict'

const React = require('react')
const { h } = require('../util')
const domain = require('../domain')
const catalog = require('../quest-catalog')
const { windowAt, progressAt } = require('../practice-plan')
const { readProgress } = require('../practice-flow')
const { SlotPicker } = require('./ship-picker')
const { Badge, Button, Hint, Row, Section, Select, Switch, C } = require('./kit')

const formatTime = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})

function PracticeTab({ cfg, patch }) {
  const practice = cfg.practice
  const questMode = practice.mode === 'quest'
  const { key, next } = windowAt()
  const [, refresh] = React.useReducer(n => n + 1, 0)
  React.useEffect(() => {
    const timer = setTimeout(refresh, Math.max(1, next - Date.now()))
    return () => clearTimeout(timer)
  }, [next])
  const progress = progressAt(readProgress(), key)
  const settled = questMode && progress.settledQuest === Number(practice.questNo)
  const ships = domain.candidateShips()
  const chosen = questMode ? practice.traineeIds : practice.fixedShips
  const setting = questMode ? 'practice.traineeIds' : 'practice.fixedShips'
  const selectShip = (index, ship) => {
    const ids = [...chosen]
    if (ship) ids[index] = ship.id
    else ids.splice(index, 1)
    patch(setting, ids)
  }
  const options = catalog.practiceQuests().map(q => ({
    value: String(q.no),
    label: `${q.code || '#' + q.no} ${q.title}${q.live ? '（暂无编成规则）' : ''}`,
  }))
  return h(Section, {
    title: '演习',
    right: h(Badge, { color: progress.completed ? C.green : C.accent },
      progress.completed ? '本轮已打完' : settled ? '所选任务本轮已停止' : `本轮已确认 ${progress.opponents.length} 场`),
  },
  h(Row, { label: '启用' }, h(Switch, { checked: practice.enabled, onChange: value => patch('practice.enabled', value) })),
  h(Row, { label: '模式' }, h(Select, {
    value: practice.mode, onChange: value => patch('practice.mode', value),
    options: [{ value: 'quest', label: '演习任务' }, { value: 'fixed', label: '固定阵容练级' }],
  })),
  questMode && h(Row, { label: '演习任务' }, h(Select, {
    value: String(practice.questNo), onChange: value => patch('practice.questNo', Number(value)), options, width: 380,
  })),
  h(Row, { label: questMode ? '优先练级名单' : '第一舰队固定阵容' },
    h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
      Array.from({ length: Math.min(6, chosen.length + 1) }, (_, i) => h('div', {
        key: i, style: { width: 260, maxWidth: '100%' },
      }, h(SlotPicker, {
        slot: i, picked: ships.find(ship => ship.id === Number(chosen[i])) ||
          (chosen[i] ? { name: '不可用 #' + chosen[i], api_lv: '?' } : null),
        ships: ships.filter(ship => ship.id === Number(chosen[i]) || !chosen.includes(ship.id)),
        onPick: ship => selectShip(i, ship),
      }))),
      !questMode && h(Button, { small: true, onClick: () => patch(setting, domain.deckShipIds(1)) }, '保存当前第一舰队'))),
  h(Row, { label: '追击夜战' }, h(Switch, { checked: practice.nightBattle, onChange: value => patch('practice.nightBattle', value) })),
  h(Hint, null, `北京时间每天 02:00 和 14:00 刷新。下一次刷新 ${formatTime.format(next)}。打完后本轮停止，重启 poi 也会保留记录。`),
  h(Hint, null, questMode
    ? '优先满足任务编成，再尽可能多带名单中的舰娘。任务达成后停止，自选奖励留给玩家。'
    : '使用保存的舰娘和顺序。装备沿用舰娘当前配装。'))
}

module.exports = { PracticeTab }

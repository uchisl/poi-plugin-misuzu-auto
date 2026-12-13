'use strict'

/**
 * Modernization (近代化改修) tab.
 *
 * Mirrors `FleetTab`'s two-column workflow:
 *   - Left: filter modernizable ships by category (`全部` / `火力` / `雷装` / `对空` / `装甲`)
 *     and search query (name, pinyin initials, ship type, Lv80+, #id), then queue targets.
 *   - Right: push filtered ships into the in-game `/kcs2` picker (`gameFilter`, identical to
 *     编队/配装), inspect the target queue, preview safe fodder ships, and run/schedule
 *     automatic modernization (`modernizeFlow`).
 */

const React = require('react')
const { h } = require('../util')
const ui = require('./kit')
const { log } = require('../log')
const modernizePlan = require('../modernize-plan')
const modernizeFlow = require('../modernize-flow')
const gameFilter = require('../game-filter')

const { C, Button, Switch, NumberField, TextField, Select, Badge, Section, Row, Hint, Card } = ui

function statBadgeText(statDef, statInfo) {
  if (!statInfo) return `${statDef.short} 0`
  if (statInfo.cap <= 0) return `${statDef.short} -`
  if (statInfo.remaining <= 0) return `${statDef.short} 满`
  return `${statDef.short} +${statInfo.remaining}`
}

function formatLocation(ship) {
  if (ship.sailing) return `${ship.deckId}队 远征中`
  if (ship.docked) return '入渠中'
  if (ship.deckId > 0) return `${ship.deckId}队 #${ship.slotIndex + 1}`
  return '在库'
}

function ModernizeTab({ cfg, patch }) {
  const mod = cfg.modernize || {}
  const category = modernizePlan.normalizeCategory(mod.category)
  const [query, setQuery] = React.useState('')
  const [lockedOnly, setLockedOnly] = React.useState(true)
  const [inFleetOnly, setInFleetOnly] = React.useState(false)
  const [sortBy, setSortBy] = React.useState('remaining')
  const [running, setRunning] = React.useState(false)
  const [filterOn, setFilterOn] = React.useState(() => gameFilter.read().enabled)
  const [filterNote, setFilterNote] = React.useState('')
  const [filterState, setFilterState] = React.useState(null)

  React.useEffect(() => {
    let alive = true
    gameFilter.status().then(res => {
      if (alive && res && res.ok) setFilterState(res)
    })
    return () => {
      alive = false
    }
  }, [])

  const allShips = modernizePlan.listAllShips()
  const byId = new Map(allShips.map(s => [s.id, s]))

  const categoryCounts = modernizePlan.countByCategory(allShips, {
    lockedOnly,
    inFleetOnly,
    query,
  })

  const filteredShips = modernizePlan.listModernizableShips({
    ships: allShips,
    category,
    query,
    lockedOnly,
    inFleetOnly,
    sortBy,
  })

  const targetIds = Array.isArray(mod.targetIds) ? mod.targetIds.map(Number).filter(n => n > 0) : []
  const targetIdSet = new Set(targetIds)
  const queueShips = targetIds.map(id => byId.get(id)).filter(Boolean)

  const fodderPool = modernizePlan.eligibleFodder({
    ships: allShips,
    maxFodderLevel: mod.maxFodderLevel,
    protectSingleCopy: mod.protectSingleCopy,
    excludeMaruyu: mod.excludeMaruyu,
    excludeShipIds: targetIds,
  })

  const fodderStats = {
    firepower: fodderPool.filter(s => s.powup.firepower > 0).length,
    torpedo: fodderPool.filter(s => s.powup.torpedo > 0).length,
    antiAir: fodderPool.filter(s => s.powup.antiAir > 0).length,
    armor: fodderPool.filter(s => s.powup.armor > 0).length,
  }

  const nextPlan = modernizePlan.planNextAction(mod)
  const readiness = modernizeFlow.readiness({
    deckId: nextPlan && nextPlan.target && nextPlan.target.deckId > 0 ? nextPlan.target.deckId : mod.workingDeck,
    shipIndex: nextPlan && nextPlan.target && nextPlan.target.slotIndex >= 0 ? nextPlan.target.slotIndex : 0,
  })

  const catLabel = (modernizePlan.CATEGORIES.find(c => c.key === category) || {}).label || '全部'

  const setTargetIds = nextIds => {
    const clean = []
    for (const id of nextIds) {
      const n = Number(id) || 0
      if (n > 0 && !clean.includes(n)) clean.push(n)
    }
    patch('modernize.targetIds', clean)
  }

  const toggleTarget = shipId => {
    if (targetIdSet.has(shipId)) {
      setTargetIds(targetIds.filter(id => id !== shipId))
    } else {
      setTargetIds([...targetIds, shipId])
    }
  }

  const moveTarget = (index, delta) => {
    const to = index + delta
    if (to < 0 || to >= targetIds.length) return
    const next = targetIds.slice()
    const tmp = next[index]
    next[index] = next[to]
    next[to] = tmp
    setTargetIds(next)
  }

  async function pushToGame(list, label, enabledFlag) {
    if (!list.length) {
      log.warn('筛选结果为空，没有可推送到游戏内的舰娘')
      return
    }
    const res = await gameFilter.applyModernizeFilter(list, {
      enabled: enabledFlag,
      label,
      fodderIds: nextPlan && nextPlan.ok ? nextPlan.fodderIds : [],
    })
    if (res.ok) {
      setFilterNote(res.installed ? `已注入，${res.count} 舰` : `已更新，${res.count} 舰`)
      setFilterState(res.status || null)
    } else {
      setFilterNote(res.reason || '推送失败')
    }
  }

  async function toggleInGameFilter(next) {
    setFilterOn(next)
    if (!next) {
      await gameFilter.setEnabled(false)
      setFilterNote('已关闭')
      setFilterState(null)
      return
    }
    const list = queueShips.length ? queueShips : filteredShips
    const label = queueShips.length ? `近代化队列(${catLabel})` : `可改修(${catLabel})`
    await pushToGame(list, label, true)
  }

  async function refreshFilterState() {
    const res = await gameFilter.status()
    setFilterState(res.ok ? res : null)
    if (!res.ok) setFilterNote(res.reason || '游戏画面未打开')
  }

  async function executeOnce() {
    if (running) return
    setRunning(true)
    try {
      const res = await modernizeFlow.runModernize(nextPlan && nextPlan.ok ? nextPlan : null, { manual: true })
      if (!res.ok) {
        log.warn(`[近代化改修] ${res.reason}`)
      }
    } catch (err) {
      log.error(`[近代化改修] 异常：${err && err.message}`)
    } finally {
      setRunning(false)
    }
  }

  return h(
    'div',
    null,
    h(
      Section,
      {
        title: '自动近代化改修',
        right: h(
          Badge,
          { color: readiness.ok ? C.green : C.yellow },
          readiness.ok ? '锚点已就绪' : `缺少 ${readiness.missing.length} 个锚点`,
        ),
      },
      h(
        Row,
        { label: '启用自动改修' },
        h(Switch, {
          checked: Boolean(mod.enabled),
          onChange: v => patch('modernize.enabled', v),
        }),
        h('span', { style: { fontSize: 11, color: C.dim } }, '开启总开关后，调度器会在母港空闲时自动消耗安全素材'),
      ),
      h(
        Row,
        { label: '目标范围' },
        h(Select, {
          value: mod.scope || 'queue',
          options: [
            { value: 'queue', label: '指定待改修队列' },
            { value: 'fleets', label: '当前编队内可改修舰娘' },
            { value: 'all', label: '全港区已上锁可改修舰娘' },
          ],
          onChange: v => patch('modernize.scope', v),
          width: 210,
        }),
        h('span', { style: { fontSize: 11, color: C.muted } }, '工作舰队'),
        h(Select, {
          value: String(mod.workingDeck || 1),
          options: [1, 2, 3, 4].map(id => ({ value: String(id), label: `第 ${id} 舰队` })),
          onChange: v => patch('modernize.workingDeck', Number(v)),
          width: 100,
        }),
        h(Switch, {
          checked: Boolean(mod.autoComposeTarget),
          onChange: v => patch('modernize.autoComposeTarget', v),
          label: '自动编入非编队目标舰',
        }),
      ),
      h(
        Row,
        { label: '素材安全规则' },
        h('span', { style: { fontSize: 11, color: C.muted } }, '等级上限'),
        h(NumberField, {
          value: mod.maxFodderLevel !== undefined ? mod.maxFodderLevel : 1,
          min: 1,
          max: 20,
          width: 56,
          onChange: v => patch('modernize.maxFodderLevel', Math.max(1, Number(v) || 1)),
        }),
        h('span', { style: { fontSize: 11, color: C.muted } }, '最少素材数'),
        h(NumberField, {
          value: mod.minBatchSize !== undefined ? mod.minBatchSize : 1,
          min: 1,
          max: 5,
          width: 56,
          onChange: v => patch('modernize.minBatchSize', Math.max(1, Math.min(5, Number(v) || 1))),
        }),
        h(Switch, {
          checked: mod.protectSingleCopy !== false,
          onChange: v => patch('modernize.protectSingleCopy', v),
          label: '保留至少1艘同名船',
        }),
        h(Switch, {
          checked: mod.excludeMaruyu !== false,
          onChange: v => patch('modernize.excludeMaruyu', v),
          label: '跳过まるゆ',
        }),
        h(Switch, {
          checked: Boolean(mod.onlyCategoryFodder),
          onChange: v => patch('modernize.onlyCategoryFodder', v),
          label: '仅用当前分类素材',
        }),
      ),
      h(
        Card,
        { style: { marginTop: 6 } },
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' } },
          h(
            'div',
            { style: { flex: 1, fontSize: 12 } },
            nextPlan && nextPlan.ok
              ? h(
                  'span',
                  null,
                  `下次计划：${nextPlan.target.name}（Lv${nextPlan.target.lv}，${formatLocation(nextPlan.target)}）← `,
                  h(
                    'span',
                    { style: { color: C.green } },
                    nextPlan.batch.map(f => f.name).join('、'),
                  ),
                  `（${nextPlan.batch.length} 艘，预计 `,
                  modernizePlan.STAT_DEFS.filter(d => nextPlan.predictedGain[d.key] > 0)
                    .map(d => `${d.short}+${nextPlan.predictedGain[d.key]}`)
                    .join(' ') || '0',
                  '）',
                )
              : h('span', { style: { color: C.muted } }, `当前无可执行计划：${(nextPlan && nextPlan.reason) || '-'}`),
          ),
          h(
            Button,
            {
              small: true,
              intent: 'primary',
              disabled: running || !nextPlan || !nextPlan.ok,
              title: readiness.ok ? '前往改装界面自动执行这一次近代化改修' : `请先在设置中校准：${readiness.missing.join('、')}`,
              onClick: executeOnce,
            },
            running ? '执行中…' : '立即执行一次改修',
          ),
        ),
        !readiness.ok
          ? h(Hint, null, `自动点击需在「设置 → 打开画面校准」标好：${readiness.missing.join('、')}`)
          : null,
      ),
    ),

    h(
      'div',
      { style: { display: 'flex', gap: 14, alignItems: 'flex-start', flexWrap: 'wrap' } },
      /* Left column: ship filter by 火力/雷装/对空/装甲 */
      h(
        'div',
        { style: { flex: '1 1 56%', minWidth: 340 } },
        h(
          Section,
          {
            title: '可近代化改修舰娘筛选',
            right: h(Badge, { color: C.dim }, `共 ${filteredShips.length} 艘可改（${catLabel}）`),
          },
          h(
            'div',
            { style: { display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 8 } },
            modernizePlan.CATEGORIES.map(cat => {
              const active = category === cat.key
              const count = categoryCounts[cat.key] || 0
              return h(
                Button,
                {
                  key: cat.key,
                  small: true,
                  intent: active ? 'primary' : undefined,
                  onClick: () => patch('modernize.category', cat.key),
                },
                `${cat.label} (${count})`,
              )
            }),
          ),
          h(
            'div',
            { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 8 } },
            h(TextField, {
              value: query,
              onChange: setQuery,
              placeholder: '搜索：舰名 / 拼音(cx) / DD / Lv80+ / #id',
              width: 220,
            }),
            h(Select, {
              value: sortBy,
              options: [
                { value: 'remaining', label: '按可改缺口排序' },
                { value: 'level', label: '按等级排序' },
                { value: 'fleet', label: '按编队顺序排序' },
              ],
              onChange: setSortBy,
              width: 130,
            }),
            h(Switch, { checked: lockedOnly, onChange: setLockedOnly, label: '仅已上锁' }),
            h(Switch, { checked: inFleetOnly, onChange: setInFleetOnly, label: '仅编队内' }),
          ),
          h(
            'div',
            {
              style: {
                maxHeight: 360,
                overflowY: 'auto',
                border: `1px solid ${C.border}`,
                borderRadius: 4,
                background: C.panel,
              },
            },
            filteredShips.length
              ? filteredShips.slice(0, 120).map(ship => {
                  const queued = targetIdSet.has(ship.id)
                  return h(
                    'div',
                    {
                      key: ship.id,
                      style: {
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        padding: '5px 8px',
                        borderBottom: '1px solid rgba(255,255,255,0.05)',
                        fontSize: 12,
                      },
                    },
                    h(
                      'div',
                      { style: { flex: '1 1 130px', minWidth: 110 } },
                      h('span', { style: { fontWeight: 500 } }, ship.name),
                      h('span', { style: { color: C.muted, fontSize: 11, marginLeft: 6 } }, `Lv${ship.lv} ${ship.stypeAbbr}`),
                      ship.locked ? h('span', { style: { color: C.yellow, fontSize: 10, marginLeft: 4 } }, '🔒') : null,
                      h('div', { style: { fontSize: 10, color: ship.deckId > 0 ? C.green : C.dim } }, formatLocation(ship)),
                    ),
                    h(
                      'div',
                      { style: { display: 'flex', gap: 4, flexWrap: 'wrap' } },
                      modernizePlan.STAT_DEFS.map(def => {
                        const info = ship.stats[def.key]
                        const highlight = category === def.key && info.remaining > 0
                        const color = highlight ? C.yellow : info.remaining > 0 ? C.accent : C.dim
                        return h(
                          Badge,
                          { key: def.key, color },
                          statBadgeText(def, info),
                        )
                      }),
                    ),
                    h(
                      Button,
                      {
                        small: true,
                        intent: queued ? 'primary' : undefined,
                        onClick: () => toggleTarget(ship.id),
                      },
                      queued ? '✓ 在队列' : '+ 加入',
                    ),
                  )
                })
              : h('div', { style: { padding: 12, color: C.dim, fontSize: 12 } }, '没有符合当前筛选条件的可改修舰娘'),
          ),
          filteredShips.length > 120
            ? h(Hint, null, `仅显示前 120 艘（共 ${filteredShips.length} 艘），可使用搜索框或分类缩小范围`)
            : null,
        ),
      ),

      /* Right column: in-game filter, target queue, fodder pool */
      h(
        'div',
        { style: { flex: '1 1 38%', minWidth: 280 } },
        h(
          Section,
          {
            title: '游戏内筛选',
            right: h(
              Badge,
              { color: filterState && filterState.enabled ? C.green : C.dim },
              filterState && filterState.enabled
                ? `游戏中：${filterState.plan} 舰${filterState.shipMeta ? ` · 列表 ${filterState.shipMeta.shown}/${filterState.shipMeta.total}` : ''}`
                : '游戏中：未开启',
            ),
          },
          h(
            'div',
            { style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' } },
            h(Switch, { checked: filterOn, onChange: toggleInGameFilter, label: '只显示可改修舰娘' }),
            h(
              Button,
              {
                small: true,
                disabled: !filteredShips.length,
                onClick: () => pushToGame(filteredShips, `可改修·${catLabel}`, filterOn),
              },
              `推送当前筛选 (${filteredShips.length})`,
            ),
            h(
              Button,
              {
                small: true,
                disabled: !queueShips.length,
                onClick: () => pushToGame(queueShips, `待改修队列·${catLabel}`, filterOn),
              },
              `推送队列 (${queueShips.length})`,
            ),
            h(Button, { small: true, onClick: refreshFilterState }, '查看状态'),
          ),
          h(
            Hint,
            null,
            '与自动编队配装相同：推送后在游戏里打开「編成」选船时只显示筛选出的可改修舰娘，自动改修时也会自动将素材舰筛选到第一行。' +
              (filterNote ? `　${filterNote}` : ''),
          ),
        ),

        h(
          Section,
          {
            title: `待改修队列（${queueShips.length}）`,
            right: queueShips.length
              ? h(Button, { small: true, onClick: () => setTargetIds([]) }, '清空队列')
              : null,
          },
          queueShips.length
            ? h(
                'div',
                { style: { border: `1px solid ${C.border}`, borderRadius: 4, background: C.panel } },
                queueShips.map((ship, idx) =>
                  h(
                    'div',
                    {
                      key: ship.id,
                      style: {
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                        padding: '4px 8px',
                        borderBottom: '1px solid rgba(255,255,255,0.05)',
                        fontSize: 11,
                      },
                    },
                    h('span', { style: { color: C.dim, width: 18 } }, `${idx + 1}.`),
                    h('span', { style: { flex: 1 } }, `${ship.name} Lv${ship.lv} (${formatLocation(ship)})`),
                    h(
                      'span',
                      { style: { color: C.muted } },
                      modernizePlan.STAT_DEFS.filter(d => ship.stats[d.key].remaining > 0)
                        .map(d => `${d.short}+${ship.stats[d.key].remaining}`)
                        .join(' ') || '已满',
                    ),
                    h(Button, { small: true, disabled: idx === 0, onClick: () => moveTarget(idx, -1) }, '↑'),
                    h(Button, { small: true, onClick: () => toggleTarget(ship.id) }, '×'),
                  ),
                ),
              )
            : h(Hint, null, '点击左侧舰娘右侧的「+ 加入」添加待改修目标，或将目标范围改为「当前编队内 / 全港区」。'),
        ),

        h(
          Section,
          {
            title: `安全素材池（${fodderPool.length} 艘）`,
          },
          h(
            'div',
            { style: { display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 6 } },
            h(Badge, { color: C.dim }, `火力 +${fodderStats.firepower} 艘`),
            h(Badge, { color: C.dim }, `雷装 +${fodderStats.torpedo} 艘`),
            h(Badge, { color: C.dim }, `对空 +${fodderStats.antiAir} 艘`),
            h(Badge, { color: C.dim }, `装甲 +${fodderStats.armor} 艘`),
          ),
          fodderPool.length
            ? h(
                'div',
                {
                  style: {
                    maxHeight: 160,
                    overflowY: 'auto',
                    border: `1px solid ${C.border}`,
                    borderRadius: 4,
                    background: C.panel,
                  },
                },
                fodderPool.slice(0, 30).map(ship =>
                  h(
                    'div',
                    {
                      key: ship.id,
                      style: {
                        display: 'flex',
                        justifyContent: 'space-between',
                        padding: '3px 8px',
                        borderBottom: '1px solid rgba(255,255,255,0.04)',
                        fontSize: 11,
                      },
                    },
                    h('span', null, `${ship.name} Lv${ship.lv} ${ship.stypeAbbr}`),
                    h(
                      'span',
                      { style: { color: C.muted } },
                      modernizePlan.STAT_DEFS.filter(d => ship.powup[d.key] > 0)
                        .map(d => `${d.short}+${ship.powup[d.key]}`)
                        .join(' '),
                    ),
                  ),
                ),
              )
            : h(Hint, null, '当前没有符合安全规则（未锁定、不在舰队/入渠、等级达标）的素材舰'),
        ),
      ),
    ),
  )
}

module.exports = { ModernizeTab }

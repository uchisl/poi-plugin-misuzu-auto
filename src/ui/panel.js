'use strict'

const React = require('react')
const { h, fmtDuration, fmtClock, uid } = require('../util')
const ui = require('./kit')
const { settings } = require('../settings')
const { engine } = require('../engine')
const { log } = require('../log')
const domain = require('../domain')
const fleet = require('../fleet')
const learn = require('../learn')
const ezexped = require('../ezexped')
const equipment = require('../equipment')
const daihatsu = require('../daihatsu')
const { SlotPicker } = require('./ship-picker')
const { EquipPicker, listOwned } = require('./equip-picker')
const { ModernizeTab } = require('./modernize-tab')
const { PracticeTab } = require('./practice-tab')
const fleetPresets = require('../fleet-presets')
const uiAnchors = require('../ui-anchors')
const pngCodec = require('../vision/png')
const expeditionFlow = require('../expedition-flow')
const expeditionAreas = require('../data/expedition-areas')
const presetFile = require('../preset-file')
const { fleetDraft } = require('../fleet-draft')
const gameFilter = require('../game-filter')
const shipTypes = require('../data/ship-types')
const sparkle = require('../sparkle')
const bridge = require('../bridge')
const questData = require('../quest-data')
const questPlan = require('../quest-plan')
const sortiePresetIO = require('../sortie-presets')
const sortieLayout = require('../sortie-ui')
const sortieFlow = require('../sortie-flow')
const bossWatch = require('../boss-watch')
const sparkleFlow = require('../sparkle-flow')
const sparkleRun = require('../sparkle-run')
const fleetRotation = require('../fleet-rotation')
const capture = require('../vision/capture')
const vision = require('../vision/locate')
const picker = require('../vision/picker')
const poi = require('../poi')

const { C, Button, Switch, NumberField, TextField, Select, Badge, Section, Row, Hint, Card, Table, Tabs, Progress } = ui

/* ------------------------------------------------------------------ *
 * hooks
 * ------------------------------------------------------------------ */

function useForceUpdate() {
  return React.useReducer(count => count + 1, 0)[1]
}

function useSettings() {
  const force = useForceUpdate()
  React.useEffect(() => settings.subscribe(() => force()), [])
  const cfg = settings.get()
  const update = React.useCallback(fn => settings.update(fn), [])
  const patch = React.useCallback((path, value) => {
    settings.update(current => {
      const next = { ...current }
      const keys = path.split('.')
      let cursor = next
      for (let i = 0; i < keys.length - 1; i += 1) {
        cursor[keys[i]] = { ...(cursor[keys[i]] || {}) }
        cursor = cursor[keys[i]]
      }
      cursor[keys[keys.length - 1]] = value
      return next
    })
  }, [])
  return { cfg, update, patch }
}

function useEngineStatus() {
  const force = useForceUpdate()
  React.useEffect(() => engine.subscribe(() => force()), [])
  return engine.getStatus()
}

function useLogs() {
  const force = useForceUpdate()
  React.useEffect(() => log.subscribe(() => force()), [])
  return log.snapshot()
}

/* ------------------------------------------------------------------ *
 * shared bits
 * ------------------------------------------------------------------ */

const LEVEL_COLOR = { debug: C.dim, info: C.muted, warn: C.yellow, error: C.red }

function StatusPill({ ok, text }) {
  return h(
    'span',
    { style: { display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11, color: C.muted } },
    h('span', {
      style: {
        width: 7,
        height: 7,
        borderRadius: '50%',
        background: ok ? C.green : C.red,
        display: 'inline-block',
      },
    }),
    text,
  )
}

/* ------------------------------------------------------------------ *
 * tabs
 * ------------------------------------------------------------------ */

function OverviewTab({ status }) {
  const { cfg, patch } = useSettings()
  const fleets = poi.getFleets()
  const inventory = domain.inventory()
  const logs = useLogs().slice(-8).reverse()

  // Only the everyday modules are mirrored here.  远征刷闪 / 刷闪 / 特殊出击 stay on their own pages:
  // they are heavy or intrusive, and a single mis-click on an overview dashboard should not start
  // them.  Patching the dotted key keeps the two copies of each remaining switch the same setting.
  const modules = [
    { key: 'expedition.enabled', label: '远征', hint: '派遣与回收' },
    { key: 'repair.enabled', label: '修理', hint: '自动入渠' },
    { key: 'sortie.enabled', label: '出击', hint: '周回捞船' },
    { key: 'quest.enabled', label: '任务', hint: '领取与接取' },
  ]
  const readFlag = key => key.split('.').reduce((value, part) => (value ? value[part] : undefined), cfg)

  const caps = learn.DEFAULT_CAPS
  const resourceItems = [
    { key: 'fuel', label: '燃料', value: inventory.fuel, cap: caps.fuel },
    { key: 'ammo', label: '弹药', value: inventory.ammo, cap: caps.ammo },
    { key: 'steel', label: '钢材', value: inventory.steel, cap: caps.steel },
    { key: 'bauxite', label: '铝土', value: inventory.bauxite, cap: caps.bauxite },
  ]

  return h(
    'div',
    null,
    h(
      Card,
      null,
      h(
        'div',
        { style: { display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 10 } },
        resourceItems.map(item =>
          h(
            'div',
            { key: item.key },
            h('div', { style: { fontSize: 11, color: C.muted } }, item.label),
            h('div', { style: { fontSize: 16, fontWeight: 600 } }, Number(item.value || 0).toLocaleString()),
            h('div', { style: { marginTop: 4 } }, h(Progress, { value: item.value / item.cap, width: '100%' })),
          ),
        ),
      ),
      h(
        'div',
        { style: { display: 'flex', gap: 16, marginTop: 10, fontSize: 11, color: C.muted, flexWrap: 'wrap' } },
        h('span', null, `桶 ${inventory.bucket}`),
        h('span', null, `高速建造 ${inventory.instantBuild}`),
        h('span', null, `开发资材 ${inventory.devMat}`),
        h('span', null, `改修资材 ${inventory.screw}`),
      ),
    ),

    h(
      Section,
      { title: '模块开关' },
      h(
        'div',
        { style: { display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '4px 14px' } },
        modules.map(module =>
          h(
            'div',
            { key: module.key, style: { display: 'flex', alignItems: 'center', gap: 8 } },
            h(Switch, {
              checked: Boolean(readFlag(module.key)),
              onChange: value => patch(module.key, value),
              label: module.label,
            }),
            h('span', { style: { color: C.dim, fontSize: 11 } }, module.hint),
          ),
        ),
      ),
      h(Hint, null, '与对应分页的「启用」是同一份设置；其余模块请到各自页面开启。总开关在页面顶部，时间窗在「设置」页。'),
    ),

    h(
      Section,
      { title: '舰队' },
      h(Table, {
        columns: [
          {
            key: 'name',
            title: '舰队',
            render: deck => h('span', null, `${deck.api_id}. ${deck.api_name || ''}`),
          },
          {
            key: 'state',
            title: '状态',
            render: deck => {
              const mission = poi.fleetMission(deck)
              if (mission.state === 1) {
                return h(
                  'span',
                  { style: { color: C.yellow } },
                  `远征 ${mission.id} · 剩余 ${fmtDuration(Math.max(0, mission.completeAt - Date.now()))}`,
                )
              }
              if (mission.state === 2) return h('span', { style: { color: C.green } }, `远征 ${mission.id} 已归港`)
              return h('span', { style: { color: C.muted } }, '待机')
            },
          },
          {
            key: 'supply',
            title: '补给',
            align: 'right',
            render: deck => {
              const stats = domain.fleetStats(deck.api_id)
              if (!stats) return '-'
              const ratio = Math.min(stats.fuelRatio, stats.ammoRatio)
              const color = ratio > 0.95 ? C.green : ratio > 0.6 ? C.yellow : C.red
              return h('span', { style: { color } }, `${Math.round(ratio * 100)}%`)
            },
          },
          {
            key: 'cond',
            title: '士气',
            align: 'right',
            render: deck => {
              const stats = domain.fleetStats(deck.api_id)
              if (!stats) return '-'
              const color = stats.minCond >= 49 ? C.green : stats.minCond >= 30 ? C.yellow : C.red
              return h('span', { style: { color } }, String(stats.minCond))
            },
          },
          {
            key: 'hp',
            title: '损伤',
            align: 'right',
            render: deck => {
              const stats = domain.fleetStats(deck.api_id)
              if (!stats) return '-'
              const color = stats.minHpRatio > 0.75 ? C.green : stats.minHpRatio > 0.5 ? C.yellow : C.red
              return h('span', { style: { color } }, `${Math.round(stats.minHpRatio * 100)}%`)
            },
          },
        ],
        rows: fleets,
        empty: '还没有读取到舰队数据（请先进入游戏母港）',
        rowKey: deck => deck.api_id,
      }),
    ),

    h(
      Section,
      { title: '最近日志' },
      logs.length
        ? logs.map(entry =>
            h(
              'div',
              { key: entry.id, style: { fontSize: 11, color: LEVEL_COLOR[entry.level] || C.muted, marginBottom: 2 } },
              h('span', { style: { color: C.dim, marginRight: 6 } }, entry.clock),
              entry.message,
            ),
          )
        : h(Hint, null, '暂无日志'),
    ),

    h(
      'div',
      { style: { fontSize: 11, color: C.dim, marginTop: 8 } },
      `上次动作：${
        status.lastRun ? `${status.lastRun.label} ${status.lastRun.ok ? '✓' : '✗'}` : '无'
      }`,
    ),
  )
}

/** Map a composition plan's picks to live roster ships (fresh morale). */
function mapPlannedShips(plan) {
  const ships = domain.candidateShips()
  const byId = new Map(ships.map(ship => [Number(ship.id), ship]))
  return (plan && plan.picks ? plan.picks : []).map(pick => byId.get(Number(pick.shipId))).filter(Boolean)
}

/**
 * 刷闪 status: how many sparkled ships each participating fleet needs, how many
 * it already has, and who goes next.
 *
 * Progress is derived from live morale instead of a stored queue, so it stays
 * correct even if the player intervenes manually.
 */
function SparkleStatus({ expedition }) {
  const targets = []
  for (const deckId of expedition.fleets || []) {
    const deck = domain.getDeck(deckId)
    if (!deck) continue
    const missionId = Number((expedition.assign || {})[deckId]) || 0
    if (!missionId) continue
    const wantGreat = Boolean((expedition.gsAssign || {})[deckId])
    if (!wantGreat) continue
    targets.push({ deckId, missionId, greatSuccess: true })
  }

  // sequential planning: two fleets must not be told to use the same ship
  let planned = []
  try {
    planned = fleet.planSet(targets, { excluded: Array.from(domain.fleetRosterIds()) })
  } catch (_) {
    planned = []
  }

  const rows = []
  for (const item of planned) {
    let required = 0
    let reason = ''
    try {
      const req = ezexped.forExpedition(item.missionId)
      const plannedShips = mapPlannedShips(item.plan)
      if (!plannedShips.length) continue
      const info = sparkle.requiredFor(req, plannedShips.length)
      required = info.required
      reason = info.reason
      const now = sparkle.status(plannedShips)
      // the escort pool excludes ships reserved by every plan, this one included
      const worklist = sparkle.buildPlan(plannedShips, domain.candidateShips(), {
        needed: required,
        fleetIds: domain.fleetRosterIds(),
      })
      rows.push({
        deckId: item.deckId,
        missionId: item.missionId,
        required,
        reason,
        sparkled: now.sparkled,
        total: now.total,
        next: worklist[0] || null,
        ok: now.sparkled >= required,
      })
    } catch (_) {
      /* ezexped missing: nothing to show */
    }
  }
  if (!rows.length) return null

  return h(
    'div',
    { style: { marginTop: 6, marginBottom: 6 } },
    rows.map(row =>
      h(
        'div',
        { key: row.deckId, style: { fontSize: 11, color: C.muted, lineHeight: 1.7 } },
        h(
          'span',
          { style: { marginRight: 6 } },
          row.ok ? h(Badge, { color: C.green }, '闪足够') : h(Badge, { color: C.yellow }, '需要刷闪'),
        ),
        `第 ${row.deckId} 舰队 → #${row.missionId}：闪 ${row.sparkled}/${row.required}（${row.reason}）`,
        row.next
          ? h(
              'span',
              { style: { color: C.dim } },
              `　下一组：${row.next.target.name} Lv${row.next.target.level}（士气 ${row.next.target.cond}）` +
                ` + ${row.next.escort.name} Lv${row.next.escort.level}`,
            )
          : null,
      ),
    ),
    h(
      Hint,
      null,
      '刷闪需要改编成，而游戏没有编队接口：请用一次「1-1 刷闪宏」并让它包含换船，或手动换好后让插件重复执行。每打一次都会重读士气，闪了就自动换下一位。',
    ),
  )
}

function ExpeditionReadiness({ expedition }) {
  const decks = (expedition.fleets || []).filter(id => Number((expedition.assign || {})[id]) > 0)
  if (!decks.length) return null
  const rows = decks.map(deckId => {
    let ready = { ok: false, missing: [] }
    try {
      ready = expeditionFlow.readiness(deckId, Number((expedition.assign || {})[deckId]) || 0)
    } catch (_) {
      /* anchors module unavailable */
    }
    return { deckId, ...ready }
  })
  const allReady = rows.every(row => row.ok)

  return h(
    'div',
    { style: { marginTop: 4, marginBottom: 6 } },
    h(
      'div',
      { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 4 } },
      allReady
        ? h(Badge, { color: C.green }, '可自动识别远征')
        : h(Badge, { color: C.yellow }, '无法自动识别远征'),
      h(
        'span',
        { style: { fontSize: 11, color: C.dim } },
        allReady ? '无需校准远征行或按钮，派遣前会核对画面' : '请确认游戏已加载，并选择普通远征',
      ),
    ),
    rows.map(row =>
      h(
        'div',
        { key: row.deckId, style: { fontSize: 11, color: row.ok ? C.muted : C.yellow, lineHeight: 1.7 } },
        `第 ${row.deckId} 舰队：` +
          (row.ok ? '可识别' : row.missing.join('、')),
      ),
    ),
  )
}

function ExpeditionTab() {
  const { cfg, patch } = useSettings()
  const expedition = cfg.expedition
  const fleets = poi.getFleets().filter(deck => Number(deck.api_id) >= 2)
  // the daihatsu bonus shown here is the best case the inventory allows, so the
  // ranking reflects what the fleet will actually earn once loaded
  const daihatsuBonus = React.useMemo(() => {
    try {
      const pool = equipment.available().filter(item => item.daihatsuKind)
      return daihatsu.bonusFor(pool.slice(0, 8).map(item => ({
        kind: item.daihatsuKind,
        bonus: item.daihatsuBonus,
        level: item.level,
      }))).total
    } catch (_) {
      return 0
    }
  }, [cfg.master])
  const recommend = learn.recommend(poi.getResources(), {
    allowed: expedition.allowed,
    daihatsu: daihatsuBonus,
  })
  const catalogue = learn.catalogue()

  const setFleetList = (deckId, checked) => {
    const current = new Set(expedition.fleets || [])
    if (checked) current.add(deckId)
    else current.delete(deckId)
    patch('expedition.fleets', Array.from(current).sort((a, b) => a - b))
  }

  const setAssign = (deckId, missionId) => {
    const assign = { ...(expedition.assign || {}) }
    if (missionId) assign[deckId] = Number(missionId)
    else delete assign[deckId]
    patch('expedition.assign', assign)
  }

  const setGreatSuccess = (deckId, wanted) => {
    const gs = { ...(expedition.gsAssign || {}) }
    if (wanted) gs[deckId] = true
    else delete gs[deckId]
    patch('expedition.gsAssign', gs)
  }

  const applyRecommendation = () => {
    const idle = (expedition.fleets || []).slice()
    const picked = learn.suggestAssignment(poi.getResources(), idle.length, { allowed: expedition.allowed })
    const assign = {}
    idle.forEach((deckId, index) => {
      if (picked[index]) assign[deckId] = picked[index].id
    })
    patch('expedition.assign', assign)
  }

  // every deck row: participation, expedition, great-success flag
  const deckRows = poi
    .getFleets()
    .filter(deck => Number(deck.api_id) >= 2)
    .map(deck => {
      const deckId = Number(deck.api_id)
      return {
        deckId,
        deck,
        name: deck.api_name,
        participating: (expedition.fleets || []).includes(deckId),
        missionId: Number((expedition.assign || {})[deckId]) || 0,
        greatSuccess: Boolean((expedition.gsAssign || {})[deckId]),
      }
    })

  return h(
    'div',
    null,
    h(
      'div',
      { style: { display: 'flex', gap: 16, alignItems: 'flex-start', flexWrap: 'wrap' } },

      /* ---------------- left column: automation ---------------- */
      h(
        'div',
        { style: { flex: '1 1 44%', minWidth: 300 } },
        h(
          Section,
          { title: '远征自动化' },
          h(
            Row,
            { label: '启用' },
            h(Switch, { checked: expedition.enabled, onChange: value => patch('expedition.enabled', value) }),
          ),
          h(
            Row,
            { label: '自动回收' },
            h(Switch, { checked: expedition.autoRecall, onChange: value => patch('expedition.autoRecall', value) }),
            h('span', { style: { color: C.dim, fontSize: 11 } }, '舰队归港后自动回收'),
          ),
          h(
            Row,
            { label: '自动补给' },
            h(Switch, { checked: expedition.autoResupply, onChange: value => patch('expedition.autoResupply', value) }),
            h('span', { style: { color: C.dim, fontSize: 11 } }, '派遣前补给不足的舰队'),
          ),
          h(
            Row,
            { label: '自动再派遣' },
            h(Switch, { checked: expedition.autoRedispatch, onChange: value => patch('expedition.autoRedispatch', value) }),
          ),
          h(
            Row,
            { label: '自动编队' },
            h(Switch, {
              checked: expedition.autoCompose,
              onChange: value => patch('expedition.autoCompose', value),
            }),
            h(
              'span',
              { style: { color: C.dim, fontSize: 11 } },
              '编成不满足远征要求时自动生成编队方案',
            ),
          ),
          h(
            Hint,
            null,
            '编队时自动装大发动艇/特大発動艇（撑到 20% 上限），其余槽位一律用低级船补位。',
          ),
          h(ExpeditionReadiness, { expedition }),
          h(
            Row,
            { label: '自动刷闪' },
            h(Switch, {
              checked: Boolean((expedition.sparkle || {}).enabled),
              onChange: value => patch('expedition.sparkle.enabled', value),
            }),
            h(
              'span',
              { style: { color: C.dim, fontSize: 11 } },
              '大成功需要闪而编队里闪不够时，自动打 1-1 刷闪',
            ),
          ),
          (expedition.sparkle || {}).enabled
            ? h(SparkleStatus, { expedition })
            : null,
          (expedition.sparkle || {}).enabled
            ? h(
                Row,
                { label: '刷闪出击队' },
                h(Select, {
                  value: Number((expedition.sparkle || {}).deckId) || 1,
                  options: [1, 2, 3, 4].map(id => ({ value: id, label: `第 ${id} 舰队` })),
                  onChange: value => patch('expedition.sparkle.deckId', Number(value)),
                }),
                h('span', { style: { color: C.dim, fontSize: 11 } }, '把刷闪组合应用到这支队再出击'),
              )
            : null,
          expedition.autoCompose
            ? h(
                Hint,
                null,
                '自动编队会按远征要求挑船、配桶/大发并写进舰队；若已校准「改装」锚点（remodel.*），也会自动在改装界面装上对应装备。',
              )
            : null,
        ),
      ),

      /* ---------------- right column: merged fleet + assignment ---------------- */
      h(
        'div',
        { style: { flex: '1 1 52%', minWidth: 340 } },
        h(
          Section,
          {
            title: '舰队 → 远征分配',
            right: h(
              Button,
              { small: true, onClick: applyRecommendation, disabled: !recommend.rows.length },
              '自动分配',
            ),
          },
          h(Table, {
            columns: [
              {
                key: 'deck',
                title: '参与',
                render: row =>
                  h(Switch, {
                    checked: row.participating,
                    onChange: value => setFleetList(row.deckId, value),
                  }),
              },
              { key: 'name', title: '舰队', render: row => `${row.deckId}. ${row.name || ''}` },
              {
                key: 'mission',
                title: '远征',
                render: row => {
                  const info = row.missionId ? catalogue.find(item => item.id === Number(row.missionId)) : null
                  return h(
                    'span',
                    { style: { display: 'inline-flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' } },
                    h(NumberField, {
                      value: row.missionId || '',
                      min: 1,
                      max: 999,
                      width: 60,
                      onChange: value => setAssign(row.deckId, value),
                    }),
                    info
                      ? h('span', { style: { fontSize: 11, color: C.muted } }, `${info.name} · ${info.minutes}分`)
                      : null,
                  )
                },
              },
              {
                key: 'gs',
                title: '大成功',
                align: 'center',
                render: row =>
                  h('input', {
                    type: 'checkbox',
                    checked: row.greatSuccess,
                    title: '按大成功率要求配桶与校验',
                    onChange: event => setGreatSuccess(row.deckId, event.target.checked),
                  }),
              },
            ],
            rows: deckRows,
            empty: '没有可用的远征舰队（第 2 舰队起）',
            rowKey: row => row.deckId,
          }),
          h(
            Hint,
            null,
            '勾选「参与」才会自动派遣；「大成功」勾选后按大成功条件（桶数量/带桶舰数）校验并配桶。',
          ),
        ),
      ),
    ),

    h(ExpeditionReadiness),

    h(
      Section,
      { title: '远征推荐（资源感知）' },
      h(
        Row,
        { label: '可用远征' },
        h(TextField, {
          value: expedition.allowed || '',
          width: 260,
          placeholder: '如 2,5,21,37,38（留空 = 全部）',
          onChange: value => patch('expedition.allowed', value),
        }),
        h('span', { style: { fontSize: 11, color: C.dim } }, '只推荐你已解锁的远征，逗号分隔'),
      ),
      h(
        Hint,
        null,
        '收益取自 kcwiki 的固定基础值（普通成功，不含大发/大成功加成）；某项远征跑过之后，会用你的实测平均值替换表值。桶按奖励列的概率折算为期望值：桶低于 300 时会大幅提高桶的权重。',
      ),
      recommend.bucketLow
        ? h(
            'div',
            { style: { fontSize: 11, color: C.yellow, marginBottom: 6 } },
            `当前桶 ${recommend.current.bucket} 个（< 300），推荐已偏向能出桶的远征。`,
          )
        : null,
      h(Table, {
        columns: [
          {
            key: 'name',
            title: '远征',
            render: row => `#${row.id} ${row.name}`,
          },
          { key: 'minutes', title: '用时', align: 'right', render: row => `${Math.round(row.minutes)}分` },
          {
            key: 'per',
            title: '单次收益（燃/弹/钢/铝）',
            align: 'right',
            render: row =>
              `${Math.round(row.per.fuel)}/${Math.round(row.per.ammo)}/${Math.round(row.per.steel)}/${Math.round(
                row.per.bauxite,
              )}`,
          },
          {
            key: 'perHour',
            title: '每小时（燃/弹/钢/铝）',
            align: 'right',
            render: row =>
              `${Math.round(row.perHour.fuel)}/${Math.round(row.perHour.ammo)}/${Math.round(row.perHour.steel)}/${Math.round(
                row.perHour.bauxite,
              )}`,
          },
          {
            key: 'bucket',
            title: '桶/h',
            align: 'right',
            render: row => {
              const value = row.perHour.bucket || 0
              if (value <= 0) return h('span', { style: { color: C.dim } }, '-')
              const color = recommend.bucketLow ? C.yellow : C.muted
              return h('span', { style: { color } }, value.toFixed(2))
            },
          },
          {
            key: 'source',
            title: '数据',
            render: row =>
              row.source === 'measured'
                ? h(Badge, { color: C.green }, `实测×${row.runs}`)
                : h(Badge, { color: C.dim }, '表值'),
          },
          {
            key: 'score',
            title: '评分',
            align: 'right',
            render: row => Math.round(row.score),
          },
        ],
        rows: recommend.rows.slice(0, 12),
        empty: '没有可推荐的远征（检查「可用远征」设置）',
        rowKey: row => row.id,
      }),
      recommend.rows.length
        ? h(
            'div',
            { style: { fontSize: 11, color: C.dim, marginTop: 6 } },
            `当前资源权重：燃 ${recommend.weights.fuel.toFixed(2)} / 弹 ${recommend.weights.ammo.toFixed(
              2,
            )} / 钢 ${recommend.weights.steel.toFixed(2)} / 铝 ${recommend.weights.bauxite.toFixed(2)} / 桶 ${Number(
              recommend.weights.bucket || 0,
            ).toFixed(2)}（越低表示越充足）`,
          )
        : null,
    ),
  )
}

function RepairTab({ status }) {
  const { cfg, patch } = useSettings()
  const repair = cfg.repair
  const dockFlow = require('../dock-flow')
  const candidates = dockFlow.autoRepairCandidates(repair.hpThreshold, cfg, status.counters)
  const docks = poi.getDockStatus()

  // the plugin owns slots 1-3; slot 4 is deliberately left to the player
  const autoSlots = docks.filter(dock => dockFlow.isAutoSlot(dock.id))
  const manualSlots = docks.filter(dock => !dockFlow.isAutoSlot(dock.id))
  const freeAuto = autoSlots.filter(dock => !dock.shipId)
  const shipName = id => {
    const ship = (domain.candidateShips() || []).find(item => Number(item.id) === Number(id))
    return ship ? ship.name : `#${id}`
  }
  const slotRow = dock =>
    h(
      'div',
      {
        key: dock.id,
        style: {
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '6px 10px',
          borderBottom: `1px solid ${C.line}`,
          opacity: dockFlow.isAutoSlot(dock.id) ? 1 : 0.65,
        },
      },
      h('span', { style: { width: 62, color: C.dim } }, `栏位 ${dock.id}`),
      dockFlow.isAutoSlot(dock.id)
        ? h(Badge, { color: C.accent }, '自动')
        : h(Badge, { color: C.muted }, '留给你'),
      h(
        'span',
        { style: { flex: 1 } },
        dock.shipId
          ? h('span', { style: { color: C.yellow } }, `${shipName(dock.shipId)} · 剩余 ${fmtDuration(dock.completeAt - Date.now())}`)
          : h('span', { style: { color: C.green } }, '空闲'),
      ),
    )

  return h(
    'div',
    null,
    h(
      Section,
      { title: '自动入渠' },
      h(Row, { label: '启用' }, h(Switch, { checked: repair.enabled, onChange: value => patch('repair.enabled', value) })),
      h(
        Row,
        { label: '修理阈值' },
        h(NumberField, {
          value: repair.hpThreshold,
          min: 1,
          max: 99,
          suffix: '%',
          onChange: value => patch('repair.hpThreshold', value),
        }),
        h('span', { style: { color: C.dim, fontSize: 11 } }, '耐久低于该比例的舰娘会被送去修理'),
      ),
      h(Hint, null,
        '自动入渠只使用前 3 个栏位，第 4 个留给你；' +
        '只有自动出击 / 自动刷闪在舰队需要修理、前 3 个栏位又都占用时才会借用第 4 个。' +
        '普通入渠跳过远征中和待出击的舰娘（含轮换预设），按受损程度修理其余舰娘。出击前仍按出击设置修理。'),
      h(
        Row,
        { label: '操作' },
        h(
          Button,
          {
            intent: 'primary',
            disabled: !cfg.master || !freeAuto.length || !candidates.length,
            title: !cfg.master ? '总开关已关闭' : !freeAuto.length ? '前三个栏位都在使用中' : '',
            onClick: () => engine.runManual({ taskId: 'repair', label: '手动入渠', flow: { type: 'repair', threshold: repair.hpThreshold } }),
          },
          '立即入渠',
        ),
        h(
          'span',
          { style: { color: C.dim, fontSize: 11 } },
          `空闲 ${freeAuto.length}/3 · 待修理 ${candidates.length} 艘`,
        ),
      ),
    ),

    h(
      Section,
      { title: '入渠栏位' },
      autoSlots.length || manualSlots.length
        ? h('div', null, autoSlots.map(slotRow), manualSlots.map(slotRow))
        : h(Hint, null, '没有读到入渠栏位数据'),
    ),

    h(
      Section,
      { title: `待修理（${candidates.length}）` },
      h(Table, {
        columns: [
          { key: 'name', title: '舰娘' },
          {
            key: 'ratio',
            title: '耐久',
            align: 'right',
            render: row => {
              const color = row.ratio < 40 ? C.red : C.yellow
              return h('span', { style: { color } }, `${Math.round(row.ratio)}%`)
            },
          },
        ],
        rows: candidates.slice(0, 30),
        empty: '没有需要修理的舰娘',
        rowKey: row => row.id,
      }),
      candidates.length > 30
        ? h(Hint, null, `只显示前 30 艘，共 ${candidates.length} 艘待修理`)
        : null,
    ),
  )
}

/**
 * 刷闪: grind 1-1 until a fleet is sparkled.
 *
 * The panel only shows state and offers the manual trigger — the decision of *when* to grind
 * belongs to the task layer, and the grinding itself to `sparkle-flow`.  What is worth showing
 * here is the morale table, because 49 and 50 are one point apart and that one point is the
 * difference between an expedition's great success and a wasted run.
 */
function SparkleTab({ status }) {
  const { cfg, patch } = useSettings()
  const spark = cfg.sparkle || {}
  const [busy, setBusy] = React.useState(false)

  const deckId = Number(spark.fleet) || 1
  const ships = sparkleFlow.fleetShips(deckId).map(ship => ({
    ...ship,
    sparkled: ship.cond >= sparkleRun.SPARKLE_COND,
    // below 40 a sortie costs more morale than it earns, so the ship has to wait instead
    grindable: ship.cond >= sparkleRun.GRINDABLE_COND,
    taihaLine: Math.floor(ship.maxHp * 0.25),
  }))
  const sparkled = ships.filter(ship => ship.sparkled).length
  const grindable = ships.filter(ship => !ship.sparkled && ship.grindable)
  const waiting = ships.filter(ship => !ship.sparkled && !ship.grindable)
  const needed = Number(spark.needed) || 0
  const target = needed > 0 ? needed : ships.length
  const taiha = ships.filter(ship => ship.maxHp > 0 && ship.hp <= ship.taihaLine)
  const estimate = grindable.reduce((sum, ship) => sum + sparkleRun.runsForShip(ship.cond), 0)

  /** Run the grinder by hand, so the flow can be tried without turning automation on. */
  async function runOnce() {
    if (busy) return
    setBusy(true)
    try {
      const result = await sparkleFlow.run({
        deckId,
        needed,
        runs: Number(spark.runs) || 0,
        moraleTarget: Number(spark.moraleTarget) || 50,
        manual: true,
      })
      if (result.ok) {
        log.info(`[手动刷闪] ${result.action} · ${result.runs || 0} 次 · 目标 ${result.sparkled}/${result.total}`)
      } else {
        log.warn(`[手动刷闪] 失败：${result.reason}`)
      }
    } catch (err) {
      log.error(`[手动刷闪] 出错：${err && err.message}`)
    } finally {
      setBusy(false)
    }
  }

  return h(
    'div',
    null,
    h(
      Section,
      { title: '刷闪（1-1）' },
      h(
        Row,
        { label: '启用' },
        h(Switch, { checked: Boolean(spark.enabled), onChange: value => patch('sparkle.enabled', value) }),
      ),
      h(
        Row,
        { label: '刷闪舰队' },
        h(Select, {
          value: String(deckId),
          options: [1, 2, 3, 4].map(id => ({ value: String(id), label: `第 ${id} 舰队` })),
          onChange: value => patch('sparkle.fleet', Number(value)),
        }),
      ),
      h(
        Row,
        { label: '目标数量' },
        h(NumberField, { value: Number(spark.needed) || 0, min: 0, max: 6, onChange: value => patch('sparkle.needed', value) }),
        h('span', { style: { color: C.dim, fontSize: 11 } }, '0 = 全队都要闪'),
      ),
      h(
        Row,
        { label: '次数上限' },
        h(NumberField, { value: Number(spark.runs) || 0, min: 0, max: 200, onChange: value => patch('sparkle.runs', value) }),
        h('span', { style: { color: C.dim, fontSize: 11 } }, `已执行 ${status.counters.sparkleRuns || 0} 次（0 = 按士气自动推算）`),
      ),
      h(
        Row,
        { label: '目标士气' },
        h(NumberField, { value: Number(spark.moraleTarget) || 50, min: 50, max: 100, onChange: value => patch('sparkle.moraleTarget', value) }),
        h('span', { style: { color: C.dim, fontSize: 11 } }, '50 = 闪；刷到 85 更耐久'),
      ),
      h(
        Hint,
        null,
        '刷闪固定打 1-1，两个点全打完。只有旗舰能涨士气（每轮约 +13），僚舰会掉士气，所以一艘一艘刷：目标放旗舰位，后面编入低等级驱逐舰吸收伤害。士气 40 以下不能刷（出击只会更疲劳，自然回复每 3 分钟 +3，上限 49）。',
      ),
    ),
    h(
      Section,
      { title: `第 ${deckId} 舰队士气` },
      ships.length
        ? h(
            'div',
            null,
            h(
              'div',
              { style: { fontSize: 12, color: C.dim, marginBottom: 6 } },
              sparkled + "/" + ships.length + " 有闪" + (target ? " · 目标 " + target : "") + (grindable.length ? " · 可刷 " + grindable.length + " 艘（约 " + estimate + " 次）" : "") + (waiting.length ? " · 需休息 " + waiting.length + " 艘" : ""),
            ),
            h(
              'table',
              { style: { width: '100%', fontSize: 12, borderCollapse: 'collapse' } },
              h(
                'thead',
                null,
                h(
                  'tr',
                  { style: { color: C.dim } },
                  h('th', { style: { textAlign: 'left', padding: '2px 4px' } }, '舰娘'),
                  h('th', { style: { textAlign: 'right', padding: '2px 4px' } }, '士气'),
                  h('th', { style: { textAlign: 'right', padding: '2px 4px' } }, '耐久'),
                  h('th', { style: { textAlign: 'left', padding: '2px 4px' } }, '状态'),
                ),
              ),
              h(
                'tbody',
                null,
                ships.map((ship, index) => {
                  const isTaiha = taiha.some(hit => hit.id === ship.id)
                  const color = isTaiha ? C.red : ship.sparkled ? C.green : ship.grindable ? C.yellow : C.dim
                  // 40 is the line between 'can be ground' and 'must rest': below it a sortie
                  // costs more morale than it earns, so the label has to say so
                  const label = isTaiha ? '大破' : ship.sparkled ? '闪' : ship.grindable ? '可刷闪' : '需休息'
                  return h(
                    'tr',
                    { key: ship.id },
                    h('td', { style: { padding: '2px 4px' } }, `${index === 0 ? '★ ' : ''}${ship.name}`),
                    h('td', { style: { padding: '2px 4px', textAlign: 'right', color, fontWeight: ship.sparkled ? 'bold' : 'normal' } }, String(ship.cond)),
                    h('td', { style: { padding: '2px 4px', textAlign: 'right', color: C.dim } }, `${ship.hp}/${ship.maxHp}`),
                    h('td', { style: { padding: '2px 4px', color } }, label),
                  )
                }),
              ),
            ),
            h(
              'div',
              { style: { fontSize: 11, color: C.dim, marginTop: 6 } },
              '★ = 旗舰（每轮 +13 士气）· 士气 40 以上才能刷 · 低于 40 出击只会更疲劳，自然回复每 3 分钟 +3（上限 49）',
            ),
          )
        : h(Hint, null, `读不到第 ${deckId} 舰队的舰娘`),
    ),
    h(
      Section,
      { title: '手动执行' },
      h(
        'div',
        { style: { display: 'flex', gap: 8, alignItems: 'center' } },
        h(
          Button,
          {
            intent: 'primary',
            small: true,
            disabled: busy || taiha.length > 0,
            title: taiha.length > 0 ? '舰队有大破，不能刷闪' : '实际出去刷一轮',
            onClick: runOnce,
          },
          busy ? '刷闪中…' : '刷到目标为止',
        ),
        h('span', { style: { fontSize: 11, color: C.dim } }, '会真的出击 1-1，请确认舰队状态'),
      ),
      taiha.length
        ? h(
            'div',
            { style: { color: C.red, marginTop: 6, fontSize: 12 } },
            `⚠ 大破：${taiha.map(ship => `${ship.name} ${ship.hp}/${ship.maxHp}`).join('、')} —— 不会刷闪`,
          )
        : null,
    ),
    h(
      Section,
      { title: '说明' },
      h(
        Hint,
        null,
        '刷闪独立运行，也可以被远征流程调用：开启「远征 → 刷闪」后，远征前会自动把需要的舰娘刷到有闪。' +
          '两者共用同一套 1-1 流程，所以大破保护完全一致。',
      ),
    ),
  )
}

/** The rotation entries the sortie tab is editing, in the backend's canonical shape. */
function rotationEntriesOf(sortie) {
  return fleetRotation.rotationEntries(sortie || {})
}

function SortieTab({ status }) {
  const { cfg, patch } = useSettings()
  const sortie = cfg.sortie
  const fleets = poi.getFleets()
  // 已保存的编成方案，供每支轮换舰队挑选；在编成页保存后这里下一次渲染就能读到。
  const savedPresets = settings.readData('fleetPresets', {}) || {}
  // 添加式轮换的暂存选择：点「添加」才写入设置，中途改下拉不会污染已保存的轮换。
  const [rotDeck, setRotDeck] = React.useState(1)
  const [rotPreset, setRotPreset] = React.useState('')
  // 能动分歧: the direction button is the player's to point at, so the pending press is edited
  // here and only written to the settings when 添加 is pressed.
  const branchCfg = sortie.branch || { enabled: false, points: [] }
  const [rotCell, setRotCell] = React.useState(0)
  const [rotX, setRotX] = React.useState(600)
  const [rotY, setRotY] = React.useState(640)
  const runsUsed = status.counters.sortieRuns
  // Boss stop rule.  Normalise here so a preset written by an older build still shows a valid
  // dropdown value, and read the accumulated count from the engine status.
  const bossCfg = {
    rank: bossWatch.normaliseRank(sortie.bossStop),
    count: Math.max(1, Math.min(999, Number(sortie.bossStop && sortie.bossStop.count) || 1)),
  }
  const bossProgress = status.bossStop || bossCfg
  const [busy, setBusy] = React.useState(false)
  // Sortie presets: save / load the entire sortie settings block, so a player can keep
  // one configuration per map and switch with a single click.  Same pattern as fleet
  // presets — stored via `settings.writeData('sortiePresets', ...)`.
  const [sortiePresetName, setSortiePresetName] = React.useState('')
  const [selectedSortiePreset, setSelectedSortiePreset] = React.useState('')
  const [sortiePresets, setSortiePresets] = React.useState(() => {
    try {
      const data = settings.readData('sortiePresets', {})
      return data && typeof data === 'object' ? data : {}
    } catch (_) {
      return {}
    }
  })

  /** Save the current sortie settings as a named preset. */
  const saveSortiePreset = () => {
    const name = sortiePresetName.trim()
    if (!name) {
      log.warn('请先输入方案名称')
      return
    }
    // Deep copy the entire sortie block so the stored preset is independent of future edits
    const snapshot = JSON.parse(JSON.stringify(sortie))
    const next = { ...sortiePresets, [name]: snapshot }
    settings.writeData('sortiePresets', next)
    setSortiePresets(next)
    setSortiePresetName('')
    log.info(`出击方案「${name}」已保存（${sortiePresetIO.describe(snapshot)}）`)
  }

  /** Load a preset, replacing the current sortie settings wholesale. */
  const loadSortiePreset = name => {
    setSelectedSortiePreset(name)
    const entry = sortiePresets[name]
    if (!entry) return
    settings.update(current => ({ ...current, sortie: JSON.parse(JSON.stringify(entry)) }))
    log.info(`已载入出击方案「${name}」`)
  }

  const deleteSortiePreset = name => {
    const next = { ...sortiePresets }
    delete next[name]
    settings.writeData('sortiePresets', next)
    setSortiePresets(next)
    if (selectedSortiePreset === name) setSelectedSortiePreset('')
    log.info(`出击方案「${name}」已删除`)
  }

  const exportSortiePresets = async () => {
    try {
      const text = sortiePresetIO.toExport(sortiePresets)
      const result = await presetFile.saveText(text, {
        title: '导出出击方案',
        fileName: presetFile.defaultFileName('poi-sortie-presets'),
      })
      if (result.saved) log.info(`已导出 ${Object.keys(sortiePresets).length} 个出击方案 → ${result.path}`)
      else log.info('已取消导出')
    } catch (err) {
      log.error(`导出失败：${err.message}`)
    }
  }

  const importSortiePresets = async () => {
    try {
      const file = await presetFile.openText({ title: '导入出击方案' })
      if (!file.loaded) {
        log.info('已取消导入')
        return
      }
      const parsed = sortiePresetIO.parse(file.text)
      const next = sortiePresetIO.merge(sortiePresets, parsed)
      settings.writeData('sortiePresets', next)
      setSortiePresets(next)
      log.info(`从 ${file.path} 导入 ${Object.keys(parsed).length} 个出击方案（同名已自动加后缀）`)
    } catch (err) {
      log.error(`导入失败：${err.message}`)
    }
  }
  // Live fleet state, so "is it safe to sortie" can be answered before pressing anything.
  //
  // The fleet shown is the one that is actually at sea when a sortie is running, and the
  // first fleet otherwise — while a fleet is out, the 母港 fleet is not the one taking
  // damage, so showing it would answer the wrong question.
  //
  // HP comes from `sortieFlow.fleetShips`, which prefers the figure worked out from the last
  // battle response: right after a fight poi's own snapshot still holds the pre-battle
  // numbers, and that is exactly when the 大破 question is asked.
  const sailing = sortieFlow.currentSortieDeck()
  const shownDeck = sortieFlow.displayDeck(Number(sortie.fleet) || 1)
  const ships = sortieFlow.fleetShips(shownDeck).map(ship => ({
    id: ship.id,
    name: ship.name,
    hp: ship.hp,
    maxHp: ship.maxHp,
    fromBattle: ship.fromBattle,
    /** the 大破 line: at or below 25% of max HP the ship can sink if it advances */
    taihaLine: Math.floor(ship.maxHp * 0.25),
  }))
  const condById = {}
  for (const ship of domain.getDeckShips(shownDeck)) {
    condById[Number(ship.api_id)] = Number(ship.api_cond) || 0
  }
  for (const ship of ships) ship.cond = condById[ship.id] || 0
  const taiha = ships.filter(ship => ship.maxHp > 0 && ship.hp <= ship.taihaLine)
  const hpFromBattle = ships.some(ship => ship.fromBattle)
  const minCond = ships.length ? Math.min(...ships.map(ship => ship.cond)) : 0

  const mapNames = ['1-1', '1-2', '1-3', '1-4', '1-5', '1-6', '2-1', '2-2', '2-3']
  const formationNames = ['単縦陣', '複縦陣', '輪形陣', '梯形陣', '単横陣']

  /**
   * Per-ship repair thresholds, edited inline.
   *
   * The player asked for the sortie repair bar to apply per ship.  Two places own it:
   *   - rotation off → keyed on the selected 出击舰队, stored on `sortie.repairPerShip`
   *   - rotation on  → keyed per rotation entry, stored on `entry.repairPerShip`
   * An empty field inherits the fleet-wide 修理阈值, so the simple case stays simple.
   *
   * @param {number} deckId fleet whose ships are listed
   * @param {Object<number, number>} values ship id → percent (current overrides)
   * @param {(next: Object<number, number>) => void} commit write the whole map back
   * @param {number[]} [onlyIds] when a preset names the ships, list exactly those
   */
  const shipThresholdEditor = (deckId, values, commit, onlyIds) => {
    // The live fleet covers the ships currently in this deck.  A rotation entry can also name
    // ships from a saved preset that are *not* in the fleet right now — those have no fleetShips
    // row, so fall back to the roster (+ master data) to resolve a real name instead of `#id`.
    const byId = {}
    for (const ship of sortieFlow.fleetShips(deckId)) {
      const id = Number(ship.id)
      // empty slots come back as id 0 (or NaN); they have no ship to set a threshold on
      if (id > 0) byId[id] = ship
    }
    const roster = poi.getShips() || {}
    const resolveName = id => {
      const live = byId[id]
      if (live && live.name && !/^#\d+$/.test(live.name)) return { name: live.name, hpText: live.maxHp > 0 ? ` ${live.hp}/${live.maxHp}` : '' }
      const ship = roster[id] || roster[String(id)]
      if (ship) {
        const master = domain.shipMaster(ship.api_ship_id) || domain.shipMaster(ship.api_id)
        const name = (master && master.api_name) || ship.api_name || `#${id}`
        const maxHp = Number(ship.api_maxhp) || 0
        const hp = Number(ship.api_nowhp) || 0
        return { name, hpText: maxHp > 0 ? ` ${hp}/${maxHp}` : '' }
      }
      return { name: `#${id}`, hpText: '' }
    }
    const ids = Array.isArray(onlyIds) && onlyIds.length
      ? onlyIds.map(Number).filter(id => id > 0)
      : Object.keys(byId).map(Number)
    if (!ids.length) return h(Hint, null, '该舰队暂无舰娘')
    return h(
      Card,
      { style: { padding: 8, marginBottom: 10, marginLeft: 128 } },
      h(
        'div',
        { style: { fontSize: 11, color: C.dim, marginBottom: 6 } },
        `第 ${deckId} 舰队单舰阈值（留空 = 用全局 ${Number(sortie.repairBelow) || 0}%）`,
      ),
      ids.map(id => {
        const { name, hpText } = resolveName(id)
        const own = values && values[id] !== undefined && values[id] !== '' ? Number(values[id]) : ''
        return h(
          'div',
          { key: `ship-th-${id}`, style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 } },
          h('span', { style: { fontSize: 12, width: 150, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, name + hpText),
          h(NumberField, {
            value: own,
            min: 0,
            max: 100,
            width: 60,
            onChange: value => {
              const next = { ...(values || {}) }
              if (value === '' || value === undefined) delete next[id]
              else next[id] = Math.max(0, Math.min(100, Number(value) || 0))
              commit(next)
            },
          }),
          h('span', { style: { fontSize: 11, color: C.muted } }, '%'),
        )
      }),
    )
  }

  /** Run a whole sortie by hand, so the flow can be tried without turning automation on. */
  async function runOnce() {
    if (busy) return
    setBusy(true)
    try {
      const result = await sortieFlow.runSortie({
        fleetId: Number(sortie.fleet) || 1,
        mapIndex: Number(sortie.mapIndex) || 0,
        formationId: Number(sortie.formation) || 1,
        minCond: Number(sortie.moraleMin) || 0,
        runsWanted: Number(sortie.runs) || 0,
        runsDone: runsUsed,
        // the same plan a scheduled run would use, so the button is a real trial of the settings
        nodes: nodePlan,
        policy: 'perNode',
        nodeBudget: Number(sortie.nodeBudget) || 6,
        manual: true,
      })
      if (result.ok) {
        log.info(
          `[手动出击] ${result.action || 'ok'} · ${result.nodes || 0} 个点${result.reason ? ` · ${result.reason}` : ''}`,
        )
      } else {
        log.warn(`[手动出击] 失败：${result.reason}`)
      }
    } catch (err) {
      log.error(`[手动出击] 出错：${err && err.message}`)
    } finally {
      setBusy(false)
    }
  }


  // The per-node plan: one entry per battle node, each with its own formation and night switch.
  //
  // Padded on read, so a config with fewer entries still renders six rows and the rest can be
  // filled in without the tab breaking.
  const NODE_ROWS = 6
  const nodePlan = Array.from({ length: NODE_ROWS }, (_, index) => {
    const entry = (sortie.nodes || [])[index] || {}
    return { formation: Number(entry.formation) || 1, night: entry.night === true, smoke: entry.smoke === true }
  })
  /** Patch one node, copying the other five through unchanged. */
  function setNode(index, changes) {
    const next = nodePlan.map((entry, i) => (i === index ? { ...entry, ...changes } : { ...entry }))
    patch('sortie.nodes', next)
  }

  // Live fuel/ammo for the deck that would sortie, so the toggle can say whether it will act.
  const supplyState = require('../resupply-flow').needsSupply(Number(sortie.fleet) || 1)

  const layoutReady = sortieLayout.ready()
  const missing = sortieLayout.missing()

  return h(
    'div',
    null,
    h(
      Section,
      { title: '周回出击' },
      h(Row, { label: '启用' }, h(Switch, { checked: sortie.enabled, onChange: value => patch('sortie.enabled', value) })),
      h(
        Row,
        { label: '海域' },
        h(Select, {
          value: String(Number(sortie.world) || 1),
          options: [1, 2, 3, 4, 5, 6, 7].map(world => ({ value: String(world), label: `第 ${world} 海域` })),
          onChange: value => {
            patch('sortie.world', Number(value))
            // the map number is per world, so a world switch resets it to that world's first map
            patch('sortie.mapIndex', 0)
            patch('sortie.mapId', `${Number(value)}-1`)
          },
        }),
      ),
      h(
        Row,
        { label: '地图' },
        h(Select, {
          value: String(Number(sortie.mapIndex) || 0),
          // world 7 only ever shipped four maps and draws no page-turn arrow, so its list stops at 4
          options: (Number(sortie.world) === 7 ? [1, 2, 3, 4] : [1, 2, 3, 4, 5, 6]).map((mapNo, index) => ({
            value: String(index),
            label: `${Number(sortie.world) || 1}-${mapNo}`,
          })),
          onChange: value => {
            patch('sortie.mapIndex', Number(value))
            patch('sortie.mapId', `${Number(sortie.world) || 1}-${Number(value) + 1}`)
          },
        }),
      ),
      h(
        Row,
        { label: '捞船目标' },
        h(TextField, {
          value: sortie.dropTargets || '',
          placeholder: '舰名，逗号分隔，如：明石、大淀',
          width: 220,
          onChange: value => patch('sortie.dropTargets', value),
        }),
      ),
      h(
        Row,
        { label: '高速修復材' },
        h(Switch, {
          checked: sortie.useBucket !== false,
          onChange: value => patch('sortie.useBucket', value),
        }),
        h(
          Hint,
          null,
          sortie.bucketRepairMinutes > 0
            ? '按下方时间阈值逐舰决定（此开关作为无修理时间数据时的兜底）'
            : sortie.useBucket === false
              ? '入渠排队等修理完成再出击'
              : '入渠后用高速修復材立即完成。自动出击等待修理时也会读取最新设置',
        ),
      ),
      h(
        Row,
        { label: '省桶时间阈值' },
        h(NumberField, {
          value: sortie.bucketRepairMinutes === undefined ? 0 : Number(sortie.bucketRepairMinutes),
          min: 0,
          width: 90,
          onChange: value => patch('sortie.bucketRepairMinutes', Math.max(0, Number(value) || 0)),
        }),
        h(
          Hint,
          null,
          '分钟。大于 0 时按舰分别处理：修理时间 ≥ 阈值用桶秒修，< 阈值入渠等待（省桶）；0 = 关闭，按上面的开关全员统一',
        ),
      ),
      h(
        Row,
        { label: '空船位下限' },
        h(NumberField, {
          value: sortie.minFreeSlots === undefined ? 5 : Number(sortie.minFreeSlots),
          min: 0,
          max: 100,
          width: 70,
          onChange: value => patch('sortie.minFreeSlots', Math.max(0, Math.min(100, Number(value) || 0))),
        }),
        h(Hint, null, '剩余船位少于该数时拒绝出击（0 = 不检查）'),
      ),
      h(
        Row,
        { label: '修理阈值' },
        h(NumberField, {
          value: sortie.repairBelow === undefined ? 50 : Number(sortie.repairBelow),
          min: 0,
          max: 100,
          width: 70,
          onChange: value => patch('sortie.repairBelow', Math.max(0, Math.min(100, Number(value) || 0))),
        }),
        h(Hint, null, '血量低于该百分比时先入渠修理再出击（0 = 不修）'),
      ),
      // 非轮换编成时，按当前选择的舰队列出舰娘，允许逐舰设阈值。
      rotationEntriesOf(sortie).length === 0
        ? shipThresholdEditor(
            Number(sortie.fleet) || 1,
            sortie.repairPerShip,
            next => patch('sortie.repairPerShip', next),
          )
        : null,
      h(
        Row,
        { label: '出击舰队' },
        h(Select, {
          value: String(Number(sortie.fleet) || 1),
          options: fleets.map(deck => ({ value: String(deck.api_id), label: `第 ${deck.api_id} 舰队` })),
          onChange: value => patch('sortie.fleet', Number(value)),
        }),
      ),
      h(
        Row,
        { label: '轮换编成' },
        h(Select, {
          value: String(rotDeck),
          width: 110,
          options: [1, 2, 3, 4].map(id => ({ value: String(id), label: `第 ${id} 舰队` })),
          onChange: value => setRotDeck(Number(value)),
        }),
        h(Select, {
          value: rotPreset,
          width: 180,
          options: [
            { value: '', label: '不改编成（用当前编成）' },
            ...Object.keys(savedPresets).map(name => ({ value: name, label: name })),
          ],
          onChange: value => setRotPreset(value),
        }),
        h(
          Button,
          {
            small: true,
            intent: 'primary',
            onClick: () => {
              const entries = rotationEntriesOf(sortie)
              if (entries.length >= fleetRotation.MAX_ENTRIES) return
              // appending, not replacing: the same fleet may be listed again with a
              // different composition so a damaged heavy deck can fall back to a light one
              patch('sortie.rotation', [...entries, { deckId: Number(rotDeck), preset: rotPreset }])
            },
          },
          '添加',
        ),
      ),
      rotationEntriesOf(sortie).length
        ? h(
            Card,
            { style: { padding: 8, marginBottom: 10, marginLeft: 128 } },
            rotationEntriesOf(sortie).map((entry, index) =>
              h(
                'div',
                {
                  key: `rot-${index}-${entry.deckId}-${entry.preset}`,
                  style: { marginBottom: index === rotationEntriesOf(sortie).length - 1 ? 0 : 10 },
                },
                h(
                  'div',
                  { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 } },
                h('span', { style: { color: C.dim, fontSize: 11, width: 20 } }, `${index + 1}.`),
                h('span', { style: { fontSize: 12 } }, `第 ${entry.deckId} 舰队`),
                h(
                  'span',
                  { style: { fontSize: 12, color: entry.preset ? C.text : C.dim } },
                  entry.preset ? `方案「${entry.preset}」` : '不改编成',
                ),
                h('span', { style: { flex: 1 } }),
                h(
                  Button,
                  {
                    small: true,
                    disabled: index === 0,
                    title: '上移',
                    onClick: () => {
                      const next = [...rotationEntriesOf(sortie)]
                      const tmp = next[index - 1]
                      next[index - 1] = next[index]
                      next[index] = tmp
                      patch('sortie.rotation', next)
                    },
                  },
                  '↑',
                ),
                h(
                  Button,
                  {
                    small: true,
                    disabled: index === rotationEntriesOf(sortie).length - 1,
                    title: '下移',
                    onClick: () => {
                      const next = [...rotationEntriesOf(sortie)]
                      const tmp = next[index + 1]
                      next[index + 1] = next[index]
                      next[index] = tmp
                      patch('sortie.rotation', next)
                    },
                  },
                  '↓',
                ),
                h(
                  Button,
                  {
                    small: true,
                    intent: 'danger',
                    title: '删除',
                    onClick: () => {
                      const next = rotationEntriesOf(sortie).filter((_, at) => at !== index)
                      patch('sortie.rotation', next)
                    },
                  },
                  '删除',
                ),
              ),
                // 每条轮换编成各有自己的单舰修理阈值；有方案时按方案的舰娘列出。
                shipThresholdEditor(
                  entry.deckId,
                  entry.repairPerShip,
                  next => {
                    const list = rotationEntriesOf(sortie).map((item, at) =>
                      at === index ? { ...item, repairPerShip: next } : item,
                    )
                    patch('sortie.rotation', list)
                  },
                  entry.preset ? (savedPresets[entry.preset] || {}).ships : undefined,
                ),
              ),
            ),
          )
        : null,
      h(
        Hint,
        null,
        '按列表顺序尝试，第一条能出击的就出发（先补桶修好，再看士气）。同一支舰队可以加多条不同方案。',
      ),
      h(
        Row,
        { label: '阵型' },
        h(Select, {
          value: String(Number(sortie.formation) || 1),
          options: formationNames.map((name, index) => ({ value: String(index + 1), label: `${index + 1}. ${name}` })),
          onChange: value => patch('sortie.formation', Number(value)),
        }),
      ),
      h(
        Row,
        { label: '次数上限' },
        h(NumberField, { value: sortie.runs, min: 0, max: 999, onChange: value => patch('sortie.runs', value) }),
        h('span', { style: { color: C.dim, fontSize: 11 } }, `已执行 ${runsUsed} 次（0 = 不限）`),
      ),
      h(
        Row,
        { label: '士气下限' },
        h(NumberField, { value: sortie.moraleMin, min: 0, max: 100, onChange: value => patch('sortie.moraleMin', value) }),
        h('span', { style: { color: C.dim, fontSize: 11 } }, '低于该士气不自动出击'),
      ),
      h(
        Row,
        { label: '能动分歧' },
        h(Switch, {
          checked: Boolean(branchCfg.enabled),
          onChange: value => patch('sortie.branch.enabled', value),
        }),
        h('span', { style: { color: C.dim, fontSize: 11 } }, '到分歧点时按下面配置的位置点一下选择方向'),
      ),
      h(
        Row,
        { label: '分歧点' },
        h(NumberField, {
          value: rotCell,
          min: 0,
          max: 999,
          width: 64,
          onChange: value => setRotCell(value),
        }),
        h('span', { style: { color: C.dim, fontSize: 11 } }, 'cell'),
        h(NumberField, {
          value: rotX,
          min: 1,
          max: 1199,
          width: 64,
          onChange: value => setRotX(value),
        }),
        h('span', { style: { color: C.dim, fontSize: 11 } }, 'x'),
        h(NumberField, {
          value: rotY,
          min: 1,
          max: 719,
          width: 64,
          onChange: value => setRotY(value),
        }),
        h('span', { style: { color: C.dim, fontSize: 11 } }, 'y'),
        h(
          Button,
          {
            small: true,
            intent: 'primary',
            onClick: () => {
              const existing = Array.isArray(branchCfg.points) ? branchCfg.points : []
              if (existing.length >= 20) return
              patch('sortie.branch.points', [
                ...existing,
                { cell: Number(rotCell) || 0, x: Number(rotX), y: Number(rotY) },
              ])
            },
          },
          '添加',
        ),
      ),
      (Array.isArray(branchCfg.points) ? branchCfg.points : []).length
        ? h(
            Card,
            { style: { padding: 8, marginBottom: 10, marginLeft: 128 } },
            (Array.isArray(branchCfg.points) ? branchCfg.points : []).map((point, index) =>
              h(
                'div',
                {
                  key: `br-${index}-${point.cell}-${point.x}-${point.y}`,
                  style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 },
                },
                h('span', { style: { color: C.dim, fontSize: 11, width: 20 } }, `${index + 1}.`),
                h(
                  'span',
                  { style: { fontSize: 12 } },
                  Number(point.cell) ? `cell ${point.cell}` : '任意分歧点',
                ),
                h('span', { style: { fontSize: 12, color: C.text } }, `(${point.x}, ${point.y})`),
                h('span', { style: { flex: 1 } }),
                h(
                  Button,
                  {
                    small: true,
                    intent: 'danger',
                    title: '删除',
                    onClick: () => {
                      const next = (branchCfg.points || []).filter((_, at) => at !== index)
                      patch('sortie.branch.points', next)
                    },
                  },
                  '删除',
                ),
              ),
            ),
          )
        : null,
      h(
        Hint,
        null,
        '到分歧点时游戏不会自己选路，需要点一下方向按钮。cell 留 0 = 任意分歧点都用这个位置；填具体 cell 只在那一个点用。x/y 是游戏内坐标（画面 1200x720）。',
      ),
      h(
        Row,
        { label: '打完 N 场撤退' },
        h(NumberField, {
          value: sortie.retreatAfterNode || 0,
          min: 0,
          max: 9,
          width: 64,
          onChange: value => patch('sortie.retreatAfterNode', Number(value) || 0),
        }),
        h(
          'span',
          { style: { color: C.dim, fontSize: 11 } },
          (Number(sortie.retreatAfterNode) || 0) > 0
            ? `打完第 ${Number(sortie.retreatAfterNode)} 场就撤退回港（0 = 不撤退）`
            : '0 = 一直打到该图的结局',
        ),
      ),
      h(
        Row,
        { label: 'Boss 停止' },
        h(Select, {
          value: bossCfg.rank,
          options: [
            { value: 'off', label: '不检测' },
            { value: 'arrive', label: '到达' },
            { value: 'B', label: 'B胜' },
            { value: 'A', label: 'A胜' },
            { value: 'S', label: 'S胜' },
          ],
          onChange: value => patch('sortie.bossStop.rank', value),
        }),
        h(NumberField, {
          value: bossCfg.count,
          min: 1,
          max: 999,
          width: 64,
          onChange: value =>
            patch('sortie.bossStop.count', Math.max(1, Math.min(999, Number(value) || 1))),
        }),
        h(
          'span',
          { style: { color: C.dim, fontSize: 11 } },
          `次达成后停止 · 已达成 ${Number(bossProgress.hits) || 0} / ${bossCfg.count}`,
        ),
      ),
      h(
        Hint,
        null,
        'Boss 由游戏地图数据标记（终点不一定是 Boss，道中撤退也不会计数）；胜级来自游戏结算包。' +
          '「到达」只要打到 Boss 就算；胜级按包含关系计数：B胜含B/A/S，A胜含A/S，S胜只算S。' +
          '达成设定次数后自动关闭「出击」开关，重新打开会从 0 计数。',
      ),
      h(
        Row,
        { label: '大破立即撤退' },
        h(Switch, {
          checked: (cfg.safety || {}).guardTaiha !== false,
          onChange: value => patch('safety.guardTaiha', value),
        }),
        h('span', { style: { color: C.dim, fontSize: 11 } }, '关闭后大破也会继续进击——这是唯一会沉船的开关'),
      ),
      h(
        Row,
        { label: '出击前补给' },
        h(Switch, {
          checked: sortie.autoResupply !== false,
          onChange: value => patch('sortie.autoResupply', value),
        }),
        h(
          'span',
          { style: { color: C.dim, fontSize: 11 } },
          '油 ' + Math.round(Number(supplyState.fuelRatio) * 100) + '% · 弹 ' +
            Math.round(Number(supplyState.ammoRatio) * 100) + '%' +
            (supplyState.needs ? ' · 出击前会补给' : ' · 已满'),
        ),
      ),
    ),
    h(
      Section,
      { title: '出击方案' },
      h(
        Hint,
        null,
        '保存当前出击页的全部参数（海域、地图、舰队、轮换、阵型、逐点设置、分歧、捞船目标等）为一个方案，' +
          '一键载入即可切换配置。导出为 .json 文件可备份或分享，导入时同名方案自动加 (2) 后缀。',
      ),
      h(
        Row,
        { label: '保存当前' },
        h(TextField, {
          value: sortiePresetName,
          placeholder: '方案名称',
          width: 180,
          onChange: value => setSortiePresetName(value),
        }),
        h(
          Button,
          { small: true, intent: 'primary', onClick: saveSortiePreset },
          '保存',
        ),
      ),
      h(
        Row,
        { label: '载入方案' },
        h(Select, {
          value: selectedSortiePreset,
          width: 180,
          options: [
            { value: '', label: '— 选择方案 —' },
            ...Object.keys(sortiePresets).map(name => ({ value: name, label: name })),
          ],
          onChange: value => loadSortiePreset(value),
        }),
        h(
          Button,
          {
            small: true,
            intent: 'danger',
            disabled: !selectedSortiePreset,
            onClick: () => {
              if (selectedSortiePreset) deleteSortiePreset(selectedSortiePreset)
            },
          },
          '删除',
        ),
      ),
      Object.keys(sortiePresets).length
        ? h(
            Card,
            { style: { padding: 8, marginBottom: 10, marginLeft: 128 } },
            Object.keys(sortiePresets).map((name, index) =>
              h(
                'div',
                {
                  key: `sp-${index}-${name}`,
                  style: {
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    marginBottom: index === Object.keys(sortiePresets).length - 1 ? 0 : 6,
                  },
                },
                h('span', { style: { fontSize: 12, fontWeight: 'bold' } }, name),
                h(
                  'span',
                  { style: { fontSize: 11, color: C.dim, flex: 1 } },
                  sortiePresetIO.describe(sortiePresets[name]),
                ),
                h(
                  Button,
                  {
                    small: true,
                    intent: selectedSortiePreset === name ? 'primary' : 'default',
                    onClick: () => loadSortiePreset(name),
                  },
                  '载入',
                ),
                h(
                  Button,
                  {
                    small: true,
                    intent: 'danger',
                    onClick: () => deleteSortiePreset(name),
                  },
                  '删除',
                ),
              ),
            ),
          )
        : null,
      h(
        Row,
        { label: '文件' },
        h(
          Button,
          { small: true, onClick: exportSortiePresets, disabled: !Object.keys(sortiePresets).length },
          '导出到文件',
        ),
        h(
          Button,
          { small: true, intent: 'primary', onClick: importSortiePresets },
          '从文件导入',
        ),
      ),
    ),
    h(
      Section,
      { title: '逐点设置' },
      h(
        Hint,
        null,
        '每个战斗节点单独选择阵型、是否进夜战和是否拉烟。勾选拉烟时，插件会先点阵型界面上的' +
          '拉烟按钮（645,520）再点阵型；夜战和拉烟默认都不勾选，要不要用由地图决定。',
      ),
      h('table', { style: { width: '100%', fontSize: 12, borderCollapse: 'collapse', marginTop: 6 } },
        h(
          'thead',
          null,
          h(
            'tr',
            { style: { color: C.dim } },
            h('th', { style: { textAlign: 'left', padding: '2px 4px' } }, '节点'),
            h('th', { style: { textAlign: 'left', padding: '2px 4px' } }, '阵型'),
            h('th', { style: { textAlign: 'center', padding: '2px 4px' } }, '夜战'),
            h('th', { style: { textAlign: 'center', padding: '2px 4px' } }, '拉烟'),
          ),
        ),
        h(
          'tbody',
          null,
          nodePlan.map((entry, index) =>
            h(
              'tr',
              { key: index },
              h('td', { style: { padding: '2px 4px' } }, '第 ' + (index + 1) + ' 点'),
              h('td', { style: { padding: '2px 4px' } },
                h(Select, {
                  value: String(Number(entry.formation) || 1),
                  options: formationNames.map((name, i) => ({ value: String(i + 1), label: (i + 1) + '. ' + name })),
                  width: 120,
                  onChange: value => setNode(index, { formation: Number(value) }),
                }),
              ),
              h('td', { style: { padding: '2px 4px', textAlign: 'center' } },
                h(Switch, {
                  checked: entry.night === true,
                  onChange: value => setNode(index, { night: value }),
                }),
              ),
              h('td', { style: { padding: '2px 4px', textAlign: 'center' } },
                h(Switch, {
                  checked: entry.smoke === true,
                  onChange: value => setNode(index, { smoke: value }),
                }),
              ),
            ),
          ),
        ),
      ),
      h(
        Row,
        { label: '节点上限' },
        h(NumberField, {
          value: Number(sortie.nodeBudget) || 6,
          min: 1,
          max: 6,
          onChange: value => patch('sortie.nodeBudget', value),
        }),
        h('span', { style: { color: C.dim, fontSize: 11 } }, '绝大部分图不会有超过 6 场战斗'),
      ),
    ),
    h(
      Section,
      { title: '出击前检查' },
      ships.length
        ? h(
            'div',
            null,
            h(
              'div',
              { style: { fontSize: 12, color: C.dim, marginBottom: 6 } },
              `${sailing ? `第 ${shownDeck} 舰队（出击中）` : `第 ${shownDeck} 舰队`} · ${ships.length} 艘 · 最低士气 ${minCond} · 大破线 = 耐久 ≤ 25%`,
            ),
            h(
              'table',
              { style: { width: '100%', fontSize: 12, borderCollapse: 'collapse' } },
              h(
                'thead',
                null,
                h(
                  'tr',
                  { style: { color: C.dim } },
                  h('th', { style: { textAlign: 'left', padding: '2px 4px' } }, '舰娘'),
                  h('th', { style: { textAlign: 'right', padding: '2px 4px' } }, '耐久'),
                  h('th', { style: { textAlign: 'right', padding: '2px 4px' } }, '大破线'),
                  h('th', { style: { textAlign: 'right', padding: '2px 4px' } }, '士气'),
                  h('th', { style: { textAlign: 'left', padding: '2px 4px' } }, '状态'),
                ),
              ),
              h(
                'tbody',
                null,
                ships.map(ship => {
                  const isTaiha = taiha.some(hit => hit.id === ship.id)
                  const low = ship.hp <= ship.taihaLine + Math.ceil(ship.maxHp * 0.15)
                  const color = isTaiha ? C.red : low ? C.yellow : C.green
                  return h(
                    'tr',
                    { key: ship.id },
                    h('td', { style: { padding: '2px 4px' } }, ship.name),
                    h('td', { style: { padding: '2px 4px', textAlign: 'right', color, fontWeight: isTaiha ? 'bold' : 'normal' } },
                      `${ship.hp}/${ship.maxHp}`),
                    h('td', { style: { padding: '2px 4px', textAlign: 'right', color: C.dim } }, String(ship.taihaLine)),
                    h('td', { style: { padding: '2px 4px', textAlign: 'right', color: C.dim } }, String(ship.cond)),
                    h('td', { style: { padding: '2px 4px', color } }, isTaiha ? '大破' : low ? '接近大破' : ''),
                  )
                }),
              ),
            ),
            h(
              'div',
              { style: { fontSize: 11, color: C.dim, marginTop: 6 } },
              hpFromBattle
                ? 'HP 来源：最近一次战斗响应（比 poi 缓存更及时）'
                : 'HP 来源：poi 缓存',
            ),
            h(
              'div',
              { style: { color: taiha.length ? C.red : C.green, marginTop: 4 } },
              taiha.length ? `⚠ 大破：${taiha.map(ship => ship.name).join('、')} —— 不会出击` : '✓ 没有大破舰，可以出击',
            ),
          )
        : h(Hint, null, `读不到第 ${shownDeck} 舰队的舰娘`),
    ),
    h(
      Section,
      { title: '坐标状态' },
      layoutReady
        ? h(Badge, { color: C.green }, '出击坐标已就绪')
        : h(Badge, { color: C.red }, `缺少坐标：${missing.join('、')}`),
      h(
        'div',
        { style: { display: 'flex', gap: 8, alignItems: 'center', marginTop: 8 } },
        h(
          Button,
          {
            intent: 'primary',
            small: true,
            disabled: busy || !layoutReady || taiha.length > 0,
            title: taiha.length > 0 ? '舰队有大破，不能出击' : !layoutReady ? '坐标未测量完' : '实际出击一次，用于验证坐标',
            onClick: runOnce,
          },
          busy ? '出击中…' : '出击一次',
        ),
        h('span', { style: { fontSize: 11, color: C.dim } }, '会真的让舰队出海，请确认舰队状态'),
      ),
    ),
    h(
      Section,
      { title: '安全说明' },
      h(
        Hint,
        null,
        '大破（耐久 ≤ 25%）时引擎拒绝出击；战斗后检测到大破会立刻点「撤退」回港，绝不会点「進撃」。' +
          '士气不足时也不出击。出击过程中如果游戏没有按预期响应，流程会中止而不是继续乱点。',
      ),
    ),
  )
}

function QuestChain() {
  const { cfg, patch } = useSettings()
  const chain = cfg.questChain
  const plans = require('../quest-plan-cache').accountCache()
  const catalog = require('../quest-catalog')
  const [query, setQuery] = React.useState('')
  const board = questData.known()
  const listed = new Set(board.map(q => q.no))
  const all = [...board.map(item => ({ ...catalog.lookup(item.no), title: item.title })),
    ...catalog.load().quests.filter(q => !listed.has(q.no))]
  const candidates = all.filter(q => (q.no + ' ' + q.code + ' ' + q.title + ' ' + (q.raw?.name || ''))
    .toLowerCase().includes(query.trim().toLowerCase()))
  let order = [], error = ''
  try { order = catalog.parseOrder(chain.order) } catch (err) { error = err.message }
  const change = value => patch('questChain', { ...chain, order: value, index: 0, attempts: 0, progress: {}, status: '' })
  const toggle = enabled => patch('questChain', {
    ...chain, enabled, session: Date.now(), notices: enabled ? [] : chain.notices,
    status: enabled ? '等待调度' : '已暂停，当前操作结束后停止',
  })
  return h(Section, { title: '连续任务 · brainoff' },
    h(Row, { label: '自动执行' },
      h(Switch, { checked: chain.enabled, disabled: !chain.enabled && Boolean(error), onChange: toggle }),
      h(Hint, null, !cfg.master ? '需打开总开关，独立于下方自动任务' : '独立于下方自动任务'),
    ),
    !chain.enabled && h(Row, { label: '添加任务' },
      h(TextField, { value: query, width: 105, placeholder: '名称或编号', onChange: setQuery }),
      h(Select, {
        value: '', width: 250,
        options: [{ value: '', label: '选择追加 · 任务栏优先' }, ...candidates.map(q => ({
          value: q.no, label: (listed.has(q.no) ? '● ' : '') + q.code + ' ' + q.title,
        }))],
        onChange: value => {
          if (!value || order.some(q => q.no === Number(value))) return
          change([chain.order.trim(), value].filter(Boolean).join(', '))
          setQuery('')
        },
      }),
    ),
    !chain.enabled && h(Row, { label: '任务顺序' },
      h(TextField, { value: chain.order, width: 280, placeholder: '代号或任务号，逗号分隔', onChange: change }),
      h(Button, { small: true, onClick: () => change('') }, '清空'),
    ),
    !chain.enabled && h(Row, { label: '批量添加' },
      h(Button, {
        small: true, disabled: !board.length || Boolean(chain.order.trim() && error),
        onClick: () => {
          const ids = new Set(order.map(q => q.no))
          for (const item of board) {
            const q = catalog.lookup(item.no)
            if (q.map || q.raw?.category === 'sortie') ids.add(item.no)
          }
          change([...ids].join(', '))
        },
      }, '追加任务栏全部出击任务'),
      h(Hint, null, board.length ? '自动去重，执行前重新核对' : '在游戏中打开任务页后可用')),
    error && h(Hint, null, error),
    h('div', { style: { maxHeight: 162, overflowY: 'auto' } },
      order.map((q, i) => {
        let text
        try {
          const steps = catalog.stages(q)
          text = steps.map(t => t.map + ' ' + t.rank + '×' + (t.count || (t.no === 249 ? 1 : 3))).join(' → ') || (q.raw?.category === 'composition' ? '自动编成' : '仅接取和检查领奖')
        } catch (err) { text = '跳过 · ' + err.message }
        return h('div', { key: q.no, style: { padding: '3px 0', color: i === chain.index ? C.text : C.muted } },
          (i === chain.index ? '▶ ' : '') + (i + 1) + '. ' + q.code + ' ' + q.title + ' · ' + text +
          (q.choice ? ' · 手动领奖' : ''))
      })),
    h(Row, { label: '每项出击上限' }, chain.enabled ? String(chain.limit) :
      h(NumberField, { value: chain.limit, min: 1, max: 99, onChange: value => patch('questChain.limit', value) }),
      h(Hint, null, 'Boss 目标胜率低于 30% 或无法确认时跳过')),
    h(Row, { label: '本地方案缓存' },
      h(Hint, null, plans ? `已存 ${plans.count()} 份，复核通过后沿用上次模拟结果` : '等待港区数据'),
      h(Button, {
        small: true, disabled: chain.enabled || !plans?.count(),
        onClick: () => {
          plans.clear()
          patch('questChain.status', '本账号的方案缓存已清空，下次执行时重新模拟')
        },
      }, '清空缓存')),
    h(Hint, null, '阵型和夜战按 brainoff 的实际地图节点执行，能动分歧沿用出击页设置。'),
    h(Hint, null, '更换第一舰队装备，补强增设只换已开孔的槽位。运行时暂停普通周回、刷闪、特殊出击、开发建造日常和通用接领。'),
    chain.status && h('div', { style: { marginTop: 6 } }, chain.status),
    h('div', { style: { maxHeight: 110, overflowY: 'auto', color: '#e4a34b' } },
      chain.notices.map((text, i) => h('div', { key: i }, '⚠ ' + text))),
  )
}

function IdleQuestSettings({ quest, patch, skipNumbers }) {
  const { routes } = require('../quest-routes')
  const [code, choose] = React.useState('Bw1')
  const row = routes.find(r => r.code === code) || routes[0]
  const mapOf = r => quest.idleMaps?.[r.code] ?? r.map
  const fleet = quest.idleFleets?.[row.code] || ''
  const preset = row.hunt === 'AP' && mapOf(row) === '2-2'
  const display = map => map.replace(/^(\d-\d)-(\d)$/, '$1 P$2')
  return h('div', null,
    h(Row, { label: '空闲出击' },
      h(Switch, { checked: Boolean(quest.idleSortie), onChange: value => patch('quest.idleSortie', value) }),
      h(Hint, null, '普通出击停止后才执行，沿用下方跳过名单。')),
    h(Row, { label: '作战地图' },
      h(Select, { value: row.code, width: 230, onChange: choose,
        options: routes.map(r => ({ value: r.code, label: r.code + ' ' + r.title + ' · ' + display(mapOf(r)) +
          (skipNumbers.includes(r.no) ? '（跳过）' : '') })) }),
      h(Select, { value: mapOf(row), width: 100,
        options: row.maps.map(map => ({ value: map, label: display(map) })),
        onChange: value => patch('quest.idleMaps.' + row.code, value) })),
    h(Row, { label: '任务编队' }, preset ? h(Hint, null, '使用「2-2补给」的第一舰队及装备')
      : h(TextField, { value: fleet, width: 170, placeholder: '留空由 BrainOff 决定',
        onChange: v => patch('quest.idleFleets.' + row.code, v) }),
      !preset && h(Button, { small: true, onClick: () => patch('quest.idleFleets.' + row.code, 'SS/SSV=6') }, '六潜艇'),
      !preset && h(Button, { small: true, onClick: () => patch('quest.idleFleets.' + row.code, '') }, '自动')),
    !preset && h(Hint, null, '可自定义舰种数量，例如 CL=1,DD>=3。地图和编队按任务分别保存。'),
    h(Row, { label: '每项每日上限' },
      h(NumberField, { value: quest.idleLimit, min: 1, max: 200, onChange: v => patch('quest.idleLimit', v) }),
      h(Hint, null, '次。每轮出击一次，重新核对任务后再继续。')),
    h(Hint, null, '补给舰任务选 2-2 时，使用同名出击和编成预设「2-2补给」。缺少预设时跳过。'))
}

function QuestTab() {
  const { cfg, patch } = useSettings()
  const quest = cfg.quest
  const { activeNum } = domain.completedQuests()
  const [busy, setBusy] = React.useState(false)

  // enough data is known to plan without touching the game, so the panel can show exactly
  // what the engine would do next
  const quests = questData.known()
  const unknownSkips = []
  const skipNumbers = questData.parseQuestNumbers(quest.skipQuests, unknownSkips)
  const decision = questPlan.nextAction(quests, {
    ...questData.acceptanceOptions(cfg),
    meetsCollect: item => questData.readyToCollect(item.no),
    freeSlots: questData.freeSlots(),
    maxAccept: Number(quest.maxAccept) || 1,
  })
  const slots = questData.freeSlots()
  const claimable = quests.filter(item => item.state === questData.STATE.COMPLETED)
  const waitList = quests
    .filter(item => item.state === questData.STATE.UNSELECTED)
    .sort(questPlan.compare)

  /** Run one action by hand, so the flow can be tried without turning automation on. */
  async function runOnce() {
    if (busy) return
    setBusy(true)
    try {
      const questFlow = require('../quest-flow')
      const result = await questFlow.runOne({ maxAccept: Number(quest.maxAccept) || 1, manual: true })
      if (result.ok) log.info(`[手动任务] ${result.action === 'none' ? '没有可处理的任务' : `已${result.action === 'claim' ? '领取' : '接取'} ${questData.label(result.quest)}`}`)
      else log.warn(`[手动任务] 失败：${result.reason}`)
    } catch (err) {
      log.error(`[手动任务] 出错：${err && err.message}`)
    } finally {
      setBusy(false)
    }
  }

  return h(
    'div',
    null,
    h(QuestChain),
    h(
      Section,
      { title: '自动任务' },
      h(Row, { label: '启用' }, h(Switch, { checked: quest.enabled, onChange: value => patch('quest.enabled', value) })),
      h(IdleQuestSettings, { quest, patch, skipNumbers }),
      h(
        Row,
        { label: '开发建造日常' },
        h(Switch, {
          checked: Boolean(cfg.dailyCraft && cfg.dailyCraft.enabled),
          onChange: value => patch('dailyCraft.enabled', value),
        }),
        h(Hint, null, 'Fd1→Fd5 期间暂停其他自动流程，保留待解体舰娘。完成后自动关闭，手动关闭也会解除暂停。'),
      ),
      h(
        Row,
        { label: '每轮最多接取' },
        h(NumberField, {
          value: quest.maxAccept,
          min: 1,
          max: 5,
          onChange: value => patch('quest.maxAccept', value),
        }),
      ),
      h(
        Row,
        { label: '跳过任务' },
        h(TextField, {
          value: quest.skipQuests || '',
          placeholder: '代号或任务号，如 Bd7, 410',
          width: 220,
          onChange: value => patch('quest.skipQuests', value),
        }),
        h(Hint, null, skipNumbers.length ? '不自动接取：' + skipNumbers.join('、') : '不自动接取指定任务'),
        unknownSkips.length > 0 && h(Hint, null, '未识别，请核对代号或改用任务号：' + unknownSkips.join('、')),
      ),
      h(
        Row,
        { label: '任务条件' },
        h(TextField, {
          value: quest.conditions || '',
          placeholder: '每行一条，如 410: 远征110',
          width: 220,
          onChange: value => patch('quest.conditions', value),
        }),
        h(Hint, null, '已内置 8 条需要特定海域/远征的任务；这里可以覆盖，写 任意 可清除'),
      ),
      h(
        'div',
        { style: { display: 'flex', gap: 8, alignItems: 'center', marginTop: 4 } },
        h(
          Button,
          {
            intent: 'primary',
            small: true,
            disabled: busy || !decision,
            title: decision ? '立刻处理一个任务（领奖优先）' : '当前没有可处理的任务',
            onClick: runOnce,
          },
          busy ? '执行中…' : '立即处理一次',
        ),
        h(
          'span',
          { style: { fontSize: 11, color: C.dim } },
          `进行中 ${activeNum} · 空闲位 ${slots} · 可领 ${claimable.length} · 待接 ${waitList.length}`,
        ),
      ),
      decision
        ? h(
            Hint,
            null,
            `下一步：${decision.action === 'claim' ? '领取' : '接取'} ${questData.label(decision.quest)}` +
              `（${questData.typeName(decision.quest)}·${questData.categoryName(decision.quest)}）`,
          )
        : h(Hint, null, '当前没有需要处理的任务。'),
      h(
        Hint,
        null,
        '任务内容与状态直接读取游戏数据，不靠截图识别；只有翻页和点击行用到固定坐标。' +
          '先领奖，再接日常和周常，包括演习任务及当天出现的 Bd4、Bd6。启用演习或近代化改修时优先接取对应任务。',
      ),
    ),
    h(
      Section,
      { title: '已完成待领取' },
      h(Table, {
        columns: [
          { key: 'no', title: '编号', align: 'right' },
          { key: 'title', title: '标题' },
          { key: 'typeName', title: '类型' },
          { key: 'categoryName', title: '分类' },
        ],
        rows: claimable.map(item => ({
          ...item,
          typeName: questData.typeName(item),
          categoryName: questData.categoryName(item),
        })),
        empty: '没有已完成的任务',
        rowKey: row => row.no,
      }),
    ),
    h(
      Section,
      { title: '可接取（前 12 个）' },
      h(Table, {
        columns: [
          { key: 'no', title: '编号', align: 'right' },
          { key: 'title', title: '标题' },
          { key: 'typeName', title: '类型' },
          { key: 'categoryName', title: '分类' },
        ],
        rows: waitList.slice(0, 12).map(item => ({
          ...item,
          typeName: questData.typeName(item),
          categoryName: questData.categoryName(item),
        })),
        empty: '没有待接取的任务（可能需要在游戏里打开一次任务页刷新数据）',
        rowKey: row => row.no,
      }),
    ),
  )
}

function FleetTab() {
  const { cfg } = useSettings()
  const ships = domain.candidateShips()
  const byId = new Map(ships.map(ship => [ship.id, ship]))
  const inventory = React.useMemo(() => {
    try {
      return listOwned(equipment.inventory())
    } catch (_) {
      return []
    }
  }, [ships.length])
  const typeNames = React.useMemo(() => {
    const types = poi.getStore('const.$equipTypes') || {}
    const out = {}
    for (const key of Object.keys(types)) out[Number(key)] = types[key].api_name
    return out
  }, [])
  const [fleetId, setFleetId] = React.useState(1)
  const [draft, setDraft] = React.useState(() => {
    const shared = fleetDraft.getDeck(1)
    return shared ? shared.ships.slice() : readDraft(1)
  })
  const [equipDraft, setEquipDraft] = React.useState(() => {
    const shared = fleetDraft.getDeck(1)
    return shared ? shared.equips.map(list => list.slice()) : readEquipDraft(1)
  })
  const [draftSource, setDraftSource] = React.useState(() => {
    const shared = fleetDraft.getDeck(1)
    return shared ? shared.source : ''
  })
  const [presetName, setPresetName] = React.useState('')
  const [selectedPreset, setSelectedPreset] = React.useState('')
  const [presets, setPresets] = React.useState(() => loadPresets())
  /** true while the composition is being written into the game */
  const [applying, setApplying] = React.useState(false)
  /** in-game page filter: switch, last push result, and what the game page reports */
  const [filterOn, setFilterOn] = React.useState(() => gameFilter.read().enabled)
  const [filterNote, setFilterNote] = React.useState('')
  const [filterState, setFilterState] = React.useState(null)

  /** Push the draft into the game page so 編成/改装 list only what the plan needs. */
  async function pushFilter(enabled) {
    if (!draft.some(n => Number(n) > 0)) {
      log.warn('配队是空的，没有可推送的方案')
      return
    }
    const res = await gameFilter.applyDraft(
      {
        ships: draft,
        equips: equipDraft,
        masterIdOf: id => (byId.get(Number(id)) || {}).mstId || 0,
        nameOf: id => (byId.get(Number(id)) || {}).name || '',
      },
      { enabled },
    )
    if (res.ok) {
      setFilterNote(res.installed ? `已注入，${res.count} 舰` : `已更新，${res.count} 舰`)
      setFilterState(res.status || null)
    } else {
      setFilterNote(res.reason || '推送失败')
    }
  }

  async function toggleFilter(next) {
    setFilterOn(next)
    if (!next) {
      await gameFilter.setEnabled(false)
      setFilterNote('已关闭')
      setFilterState(null)
      return
    }
    await pushFilter(true)
  }

  /** Ask the game page what it is filtering right now. */
  async function refreshFilterState() {
    const res = await gameFilter.status()
    setFilterState(res.ok ? res : null)
    if (!res.ok) setFilterNote(res.reason || '游戏画面未打开')
  }

  React.useEffect(() => {
    let alive = true
    gameFilter.status().then(res => {
      if (alive && res && res.ok) setFilterState(res)
    })
    return () => {
      alive = false
    }
  }, [])

  /**
   * Write the draft into the game's deck (ships on 編成, and equipment on 改装 when calibrated).
   */
  async function applyToGame() {
    if (applying) return
    const shipIds = []
    const activeEquips = []
    for (let i = 0; i < 6; i += 1) {
      const id = Number(draft[i]) || 0
      if (id > 0) {
        shipIds.push(id)
        activeEquips.push((equipDraft[i] || []).map(n => Number(n) || 0))
      }
    }
    if (!shipIds.length) return
    const hasAnyEquip = activeEquips.some(list => list.some(id => id > 0))
    setApplying(true)
    try {
      const applyFleet = require('../apply-fleet')
      // `manual: true` — the player pressed this button, so the master switch (which
      // governs automatic behaviour) must not block it.
      const result = await applyFleet.applyComposition(
        fleetId,
        { ships: shipIds, equips: hasAnyEquip ? activeEquips : null },
        { manual: true, equipOptional: true, ignoreEmptyWithoutRemove: true },
      )
      if (result.ok) {
        const equipMsg = result.equipChanged
          ? `，已换装 ${result.equipChanged} 槽`
          : result.equipSkipped
            ? `（装备未应用：${result.equipReason}）`
            : ''
        log.info(`[一键应用配队] 第 ${fleetId} 舰队已写入 ${result.placed.length} 艘${equipMsg}`)
        reloadFromGame()
      } else {
        log.warn(`[一键应用配队] 第 ${fleetId} 舰队失败：${result.reason}`)
      }
    } catch (err) {
      log.error(`[一键应用配队] 出错：${err && err.message}`)
    } finally {
      setApplying(false)
    }
  }

  /** Apply only the equipment draft on the 改装 screen for the ships currently in this deck. */
  async function applyEquipsOnly() {
    if (applying) return
    setApplying(true)
    try {
      const remodelFlow = require('../remodel-flow')
      const result = await remodelFlow.applyDeckEquipment(fleetId, equipDraft, { manual: true })
      if (result.ok) {
        if (result.skipped) log.info(`[自动换装] 第 ${fleetId} 舰队装备已与方案一致`)
        else log.info(`[自动换装] 第 ${fleetId} 舰队已换装 ${result.changed} 槽（游戏内已确认）`)
        reloadFromGame()
      } else {
        log.warn(`[自动换装] 第 ${fleetId} 舰队失败：${result.reason}`)
      }
    } catch (err) {
      log.error(`[自动换装] 出错：${err && err.message}`)
    } finally {
      setApplying(false)
    }
  }

  function readDraft(id) {
    const deck = domain.getDeck(id)
    const ids = (deck && deck.api_ship ? deck.api_ship : []).map(n => Math.max(0, Number(n) || 0))
    const slots = new Array(6).fill(0)
    for (let i = 0; i < 6; i += 1) slots[i] = ids[i] || 0
    return slots
  }

  /** Current equipment of the game deck, as master ids per ship slot. */
  function readEquipDraft(id) {
    const deck = domain.getDeck(id)
    // the API pads empty slots with -1
    const ids = (deck && deck.api_ship ? deck.api_ship : []).map(n => Math.max(0, Number(n) || 0))
    const equips = Array.from({ length: 6 }, () => [])
    const instances = poi.getStore('info.equips') || {}
    for (let i = 0; i < 6; i += 1) {
      const ship = byId.get(ids[i])
      if (!ship) continue
      const plan = []
      for (const instId of ship.api_slot || []) {
        const instance = instances[Number(instId)]
        plan.push(instance ? Number(instance.api_slotitem_id) : 0)
      }
      if (equipment.expansionOpen(ship)) plan[6] = Number(instances[ship.api_slot_ex]?.api_slotitem_id) || 0
      equips[i] = plan
    }
    return equips
  }

  function loadPresets() {
    try {
      const data = settings.readData('fleetPresets', {})
      return data && typeof data === 'object' ? data : {}
    } catch (_) {
      return {}
    }
  }

  const switchFleet = id => {
    setFleetId(id)
    // a draft imported from the expedition page wins over the in-game fleet
    const shared = fleetDraft.getDeck(id)
    setDraft(shared ? shared.ships.slice() : readDraft(id))
    setEquipDraft(shared ? shared.equips.map(list => list.slice()) : readEquipDraft(id))
    setDraftSource(shared ? shared.source : '')
    setSelectedPreset('')
  }

  // react to a draft pushed while this tab is open
  React.useEffect(() => {
    const off = fleetDraft.subscribe(deckId => {
      if (Number(deckId) !== fleetId) return
      const shared = fleetDraft.getDeck(deckId)
      if (!shared) return
      setDraft(shared.ships.slice())
      setEquipDraft(shared.equips.map(list => list.slice()))
      setDraftSource(shared.source)
    })
    return off
  }, [fleetId])

  const setSlot = (index, ship) => {
    setDraft(prev => {
      const next = prev.slice()
      next[index] = ship ? ship.id : 0
      return next
    })
    // equipment follows the ship: a new ship starts with empty slots
    setEquipDraft(prev => {
      const next = prev.map(list => list.slice())
      next[index] = []
      return next
    })
  }

  const setEquip = (shipIndex, equipIndex, masterId) => {
    setEquipDraft(prev => {
      const next = prev.map(list => list.slice())
      if (!next[shipIndex]) next[shipIndex] = []
      while (next[shipIndex].length <= equipIndex) next[shipIndex].push(0)
      next[shipIndex][equipIndex] = masterId || 0
      return next
    })
  }

  const reloadFromGame = () => {
    fleetDraft.clearDeck(fleetId)
    setDraft(readDraft(fleetId))
    setEquipDraft(readEquipDraft(fleetId))
    setDraftSource('')
    log.info(`已读取第 ${fleetId} 舰队的当前编成与装备`)
  }

  const savePreset = () => {
    const name = presetName.trim()
    if (!name) {
      log.warn('请先输入方案名称')
      return
    }
    const next = {
      ...presets,
      [name]: { fleetId, ships: draft.slice(), equips: equipDraft.map(list => list.slice()) },
    }
    settings.writeData('fleetPresets', next)
    setPresets(next)
    setPresetName('')
    log.info(`方案「${name}」已保存（第 ${fleetId} 舰队，含装备）`)
  }

  const applyPreset = name => {
    setSelectedPreset(name)
    const entry = presets[name]
    if (!entry) return
    const slots = new Array(6).fill(0)
    ;(entry.ships || []).forEach((id, i) => {
      if (i < 6 && byId.has(Number(id))) slots[i] = Number(id)
    })
    const equips = Array.from({ length: 6 }, (_, i) => (entry.equips && entry.equips[i] ? entry.equips[i].slice() : []))
    setDraft(slots)
    setEquipDraft(equips)
    // a preset is just a composition: it loads into whichever fleet tab is open,
    // it does not force the tab it was originally saved from
    log.info(`已载入方案「${name}」到第 ${fleetId} 舰队`)
  }

  const deletePreset = name => {
    const next = { ...presets }
    delete next[name]
    settings.writeData('fleetPresets', next)
    setPresets(next)
    if (selectedPreset === name) setSelectedPreset('')
    log.info(`方案「${name}」已删除`)
  }

  const gameSlots = readDraft(fleetId)
  const gameEquips = readEquipDraft(fleetId)
  const differences = draft.filter((id, index) => Number(id) !== Number(gameSlots[index])).length
  const equipDifferences = draft.reduce((sum, id, index) => {
    const shipId = Number(id) || 0
    if (!shipId) return sum
    const ship = byId.get(shipId)
    const slots = ship ? Math.max(1, Math.min(5, Number(ship.slotCount) || 3)) : 0
    const wanted = equipDraft[index] || []
    const actual = Number(gameSlots[index]) === shipId ? gameEquips[index] || [] : []
    let diff = 0
    for (let s = 0; s < slots; s += 1) {
      if ((Number(wanted[s]) || 0) !== (Number(actual[s]) || 0)) diff += 1
    }
    if (equipment.expansionOpen(ship) && wanted[6] && wanted[6] !== actual[6]) diff += 1
    return sum + diff
  }, 0)

  const doExport = async () => {
    try {
      const text = fleetPresets.toExport(presets, {
        shipName: id => (byId.get(Number(id)) || {}).name || '',
        equipName: masterId => (inventory.find(item => item.masterId === Number(masterId)) || {}).name || '',
      })
      const result = await presetFile.saveText(text)
      if (result.saved) log.info(`已导出 ${Object.keys(presets).length} 个方案 → ${result.path}`)
      else log.info('已取消导出')
    } catch (err) {
      log.error(`导出失败：${err.message}`)
    }
  }

  const doImport = async () => {
    try {
      const file = await presetFile.openText()
      if (!file.loaded) {
        log.info('已取消导入')
        return
      }
      const parsed = fleetPresets.parse(file.text)
      const shipByName = name => ships.find(ship => ship.name === name) || null
      const equipByName = name => inventory.find(item => item.name === name) || null
      const result = fleetPresets.resolve(parsed, {
        shipById: id => byId.get(Number(id)) || null,
        shipByName,
        equipByMasterId: masterId => inventory.find(item => item.masterId === Number(masterId)) || null,
        equipByName,
      })
      const next = fleetPresets.merge(presets, result.presets)
      settings.writeData('fleetPresets', next)
      setPresets(next)
      const { stats } = result
      log.info(
        `从 ${file.path} 导入 ${stats.presets} 个方案：舰娘 ${stats.ships} 位` +
          (stats.shipsMissing ? `（${stats.shipsMissing} 位找不到）` : '') +
          `，装备 ${stats.equips} 件` +
          (stats.equipsMissing ? `（${stats.equipsMissing} 件找不到）` : ''),
      )
    } catch (err) {
      log.error(`导入失败：${err.message}`)
    }
  }

  const slotCountOf = ship => Math.max(1, Math.min(5, Number(ship && ship.slotCount) || 3))

  return h(
    'div',
    null,
    h(
      Section,
      {
        title: '编队编辑',
        right: h(Badge, { color: C.dim }, `${ships.length} 艘可编入 · ${inventory.length} 种装备`),
      },
      h(Tabs, {
        tabs: [1, 2, 3, 4].map(id => ({
          id: String(id),
          label: `${domain.getDeck(id) ? domain.getDeck(id).api_name || `第${id}舰队` : `第${id}舰队`}`,
        })),
        value: String(fleetId),
        onChange: value => switchFleet(Number(value)),
      }),
      h(
        'div',
        { style: { display: 'flex', gap: 16, alignItems: 'flex-start', flexWrap: 'wrap' } },
        h(
          'div',
          { style: { flex: '1 1 56%', minWidth: 340 } },
          [0, 1, 2, 3, 4, 5].map(index => {
            const pickedShip = draft[index] ? byId.get(Number(draft[index])) : null
            const gameShip = byId.get(Number(gameSlots[index])) || null
            const slots = pickedShip ? slotCountOf(pickedShip) : 0
            const currentEquips = equipDraft[index] || []
            const gameEquipIds = gameEquips[index] || []
            return h(
              'div',
              { key: index, style: { marginBottom: 8 } },
              h(SlotPicker, {
                slot: index,
                gameShip,
                picked: pickedShip,
                ships,
                onPick: ship => setSlot(index, ship),
              }),
              slots
                ? h(
                    'div',
                    { style: { marginLeft: 30 } },
                    Array.from({ length: slots }, (_, i) => i)
                      .concat(equipment.expansionOpen(pickedShip) ? [6] : []).map(equipIndex =>
                      h(EquipPicker, {
                        key: equipIndex,
                        index: equipIndex,
                        owned: equipIndex === 6
                          ? inventory.filter(item => equipment.canMountExpansion(pickedShip, item))
                          : inventory,
                        typeNames,
                        value: Number(currentEquips[equipIndex]) || 0,
                        gameName: (() => {
                          const masterId = Number(gameEquipIds[equipIndex])
                          if (!masterId) return null
                          const found = inventory.find(item => item.masterId === masterId)
                          return found ? found.name : `#${masterId}`
                        })(),
                        onPick: masterId => setEquip(index, equipIndex, masterId),
                      }),
                    ),
                  )
                : null,
            )
          }),
          h(
            'div',
            { style: { display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' } },
            h(Button, { small: true, onClick: reloadFromGame }, '读取游戏当前编成'),
            h(
              Button,
              {
                small: true,
                onClick: () => {
                  setDraft(new Array(6).fill(0))
                  setEquipDraft(Array.from({ length: 6 }, () => []))
                },
              },
              '清空',
            ),
            h(
              Button,
              {
                small: true,
                intent: 'primary',
                disabled: !draft.some(n => Number(n) > 0) || applying,
                title: !draft.some(n => Number(n) > 0)
                  ? '配队是空的'
                  : '把左侧舰娘与装备应用到游戏内的这支舰队（装备需先在设置里校准改装锚点）',
                onClick: applyToGame,
              },
              applying ? '应用中…' : '一键应用配队',
            ),
            h(
              Button,
              {
                small: true,
                disabled: !draft.some(n => Number(n) > 0) || applying,
                title: '只按左侧装备格自动去「改装」界面换装（需先校准 remodel.* 锚点）',
                onClick: applyEquipsOnly,
              },
              '只换装备',
            ),
            differences || equipDifferences
              ? h(
                  Badge,
                  { color: C.yellow },
                  `与游戏内不同：${differences ? `${differences} 位` : ''}${differences && equipDifferences ? ' · ' : ''}${equipDifferences ? `${equipDifferences} 装备` : ''}`,
                )
              : h(Badge, { color: C.green }, '与游戏内一致'),
            draftSource
              ? h(Badge, { color: C.accent }, `来自 ${draftSource}`)
              : null,
          ),
        ),
        h(
          'div',
          { style: { flex: '1 1 40%', minWidth: 280 } },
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
              { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
              h(Switch, { checked: filterOn, onChange: toggleFilter, label: '编成/装备只显示方案' }),
              h(
                Button,
                {
                  small: true,
                  disabled: !draft.some(n => Number(n) > 0),
                  title: '把左侧这支舰队与装备推到游戏页面，游戏里打开编成选船或改装选装备时只留方案内的',
                  onClick: () => pushFilter(filterOn),
                },
                '推送当前方案',
              ),
              h(Button, { small: true, onClick: refreshFilterState }, '查看状态'),
            ),
            h(
              Hint,
              null,
              '在游戏里打开「編成」选船时列表只留方案内的舰娘（按方案顺序），「改装」换装备时只留该槽位需要的那件。' +
                '纯界面过滤，不发送任何请求；关掉开关即刻恢复原样。' +
                (filterNote ? `　${filterNote}` : ''),
            ),
          ),
          h(
            Section,
            { title: '保存方案' },
            h(
              'div',
              { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
              h(TextField, {
                value: presetName,
                onChange: setPresetName,
                placeholder: '方案名称，如 东京急行编成',
                width: 200,
              }),
              h(Button, { small: true, intent: 'primary', onClick: savePreset }, '保存编成+装备'),
            ),
          ),
          h(
            Section,
            { title: `已保存方案（${Object.keys(presets).length}）` },
            h(Table, {
              columns: [
                { key: 'name', title: '名称' },
                {
                  key: 'ships',
                  title: '编成',
                  render: row =>
                    (row.ships || [])
                      .map(id => (byId.get(Number(id)) || {}).name)
                      .filter(Boolean)
                      .join(' / ') || '（空）',
                },
                {
                  key: 'actions',
                  title: '',
                  align: 'right',
                  render: row =>
                    h(
                      'span',
                      { style: { display: 'inline-flex', gap: 6 } },
                      h('button', {
                        type: 'button',
                        onClick: () => applyPreset(row.name),
                        style: {
                          fontSize: 11,
                          background: C.panel,
                          color: C.text,
                          border: `1px solid ${C.border}`,
                          borderRadius: 3,
                          padding: '2px 6px',
                          cursor: 'pointer',
                        },
                      }, '载入'),
                      h('button', {
                        type: 'button',
                        onClick: () => deletePreset(row.name),
                        style: {
                          fontSize: 11,
                          background: 'rgba(255,115,115,0.15)',
                          color: C.red,
                          border: `1px solid ${C.border}`,
                          borderRadius: 3,
                          padding: '2px 6px',
                          cursor: 'pointer',
                        },
                      }, '删除'),
                    ),
                },
              ],
              rows: Object.keys(presets).map(name => ({ name, ships: presets[name].ships || [] })),
              empty: '还没有保存的方案',
              rowKey: row => row.name,
            }),
          ),
          h(
            Section,
            { title: '导入 / 导出' },
            h(
              'div',
              { style: { display: 'flex', gap: 6, marginBottom: 6, flexWrap: 'wrap' } },
              h(Button, { small: true, onClick: doExport, disabled: !Object.keys(presets).length }, '导出到文件'),
              h(Button, { small: true, intent: 'primary', onClick: doImport }, '从文件导入'),
            ),
            h(
              Hint,
              null,
              '导出为 .json 文件（默认存到「文档」），可备份或分享；导入时同名方案会自动加 (2) 后缀，不会覆盖现有方案。',
            ),
          ),
          h(
            Hint,
            null,
            '点击「一键应用配队」会自动编入舰娘；若在「设置 → 打开画面校准」校准了改装（remodel.*）锚点，也会自动完成换装。点「只换装备」可单独同步装备。两种操作都会对需要换装的入渠舰娘使用高速修复桶，确认出渠后再换装。',
          ),
        ),
      ),
    ),
  )
}

/**
 * Expedition readiness: requirement checks + composition proposal.
 *
 * Lives in the expedition tab because both only make sense next to the
 * "deck -> expedition" assignment above them.
 */
function ExpeditionReadiness() {
  const { cfg, patch } = useSettings()
  const expedition = cfg.expedition
  // which deck's per-item checks are expanded; 0 = follow the first assigned one
  const [detailDeck, setDetailDeck] = React.useState(0)
  // 编成检查 page: 'actual' checks the deck as it is now, 'plan' checks the
  // auto-composed preset — the two often disagree before the fleet is composed
  const [checkMode, setCheckMode] = React.useState('actual')
  const decks = (expedition.fleets || []).map(id => domain.getDeck(id)).filter(Boolean)
  const missions = poi.getStore('const.$missions') || {}

  // deck -> planned expedition (from the assignment map)
  const rows = decks.map(deck => {
    const missionId = Number((expedition.assign || {})[deck.api_id]) || 0
    if (!missionId) {
      return { deckId: Number(deck.api_id), name: deck.api_name, missionId: 0, check: null }
    }
    const wantGreat = Boolean((expedition.gsAssign || {})[deck.api_id])
    let check = null
    try {
      check = fleet.checkDeck(Number(deck.api_id), missionId, { greatSuccess: wantGreat })
    } catch (err) {
      check = { ok: false, problems: [err.message], drums: { have: 0, need: 0 } }
    }
    const mission = missions[missionId]
    return {
      deckId: Number(deck.api_id),
      name: deck.api_name,
      missionId,
      missionName: mission ? mission.api_name : `远征 ${missionId}`,
      wantGreat,
      check,
    }
  })

  // the deck whose details are shown: the clicked one, else the first assigned
  // (resolved below, once the page's rows are known)

  // one plan per participating deck, so the whole expedition fleet set can be
  // reviewed (and imported) at a glance instead of one deck at a time.
  // Planning must be sequential: a ship can only serve one fleet.
  const crewExcluded = []
  for (const deck of poi.getFleets()) {
    for (const id of deck.api_ship || []) {
      if (Number(id) > 0) crewExcluded.push(Number(id))
    }
  }
  let plans = []
  try {
    plans = expedition.autoCompose
      ? fleet
          .planSet(
            rows
              .filter(row => row.missionId)
              .map(row => ({
                deckId: row.deckId,
                missionId: row.missionId,
                greatSuccess: Boolean(row.wantGreat),
              })),
            { excluded: crewExcluded },
          )
          .map(item => {
            const row = rows.find(r => r.deckId === item.deckId) || item
            return { ...row, plan: item.plan }
          })
      : rows.filter(row => row.missionId).map(row => ({ ...row, plan: null }))
  } catch (err) {
    plans = rows.filter(row => row.missionId).map(row => ({ ...row, plan: { error: err.message } }))
  }

  // page 2: the same check, but against the auto-composed fleet
  const planRows = plans.map(item => ({
    deckId: item.deckId,
    name: item.name,
    missionId: item.missionId,
    missionName: item.missionName,
    wantGreat: item.wantGreat,
    plan: item.plan,
    check: item.missionId ? fleet.checkPlan(item.missionId, item.plan) : null,
  }))
  const checkRows = checkMode === 'plan' ? planRows : rows
  // the deck whose details are shown: the clicked one, else the first assigned
  const activeDeckId = detailDeck || ((checkRows.find(row => row.missionId) || {}).deckId || 0)

  return h(
    'div',
    null,
    h(
      Section,
      {
        title: '编成检查',
        right: h(
          Badge,
          { color: ezexped.available() ? C.green : C.red },
          ezexped.available() ? `ezexped v${ezexped.version()}` : '缺少 ezexped',
        ),
      },
      h(
        Row,
        { label: '派遣前检查' },
        h(Switch, {
          checked: expedition.checkComposition !== false,
          onChange: value => patch('expedition.checkComposition', value),
        }),
        h('span', { style: { fontSize: 11, color: C.dim } }, '编成/装备不满足远征要求时不会硬点派遣'),
      ),
      h(Tabs, {
        tabs: [
          { id: 'actual', label: '当前编成' },
          { id: 'plan', label: '自动编成' },
        ],
        value: checkMode,
        onChange: value => {
          setCheckMode(value)
          setDetailDeck(0)
        },
      }),
      checkMode === 'plan' && !expedition.autoCompose
        ? h(Hint, null, '「自动编队」没有开启，这一页显示的是按远征要求推算的方案，仅供参考。')
        : null,
      h(Table, {
        columns: [
          { key: 'deck', title: '舰队', render: row => `${row.deckId}. ${row.name || ''}` },
          { key: 'mission', title: '远征', render: row => (row.missionId ? `#${row.missionId} ${row.missionName}` : '-') },
          {
            key: 'status',
            title: '出击条件',
            render: row => {
              if (!row.missionId) return h('span', { style: { color: C.dim } }, '未分配')
              if (!row.check) return h('span', { style: { color: C.dim } }, '-')
              if (row.check.ok) {
                const drums = row.check.drums || {}
                return h(
                  'span',
                  { style: { display: 'inline-flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' } },
                  h(Badge, { color: C.green }, '满足'),
                  drums.need
                    ? h('span', { style: { fontSize: 11, color: C.muted } }, `桶 ${drums.have}/${drums.need}`)
                    : null,
                )
              }
              return h('span', { style: { color: C.red, fontSize: 11 } }, row.check.problems.join('；'))
            },
          },
          {
            key: 'great',
            title: '大成功',
            render: row => {
              if (!row.missionId || !row.check) return h('span', { style: { color: C.dim } }, '-')
              const drums = row.check.drums || {}
              const familyLabel = { drum: '运输桶类', flagship: '旗舰等级类', normal: '通常' }[row.check.family]
              const parts = []
              if (familyLabel) parts.push(h(Badge, { key: 'f', color: C.dim }, familyLabel))
              if (row.check.greatOk === true) {
                parts.push(h(Badge, { key: 'ok', color: C.green }, '条件满足'))
              } else if (row.check.greatOk === false) {
                parts.push(h(Badge, { key: 'bad', color: C.yellow }, '条件不足'))
              }
              if (drums.gsNeed) {
                parts.push(
                  h(
                    'span',
                    { key: 'd', style: { fontSize: 11, color: C.muted } },
                    `需 ${drums.gsCarriers} 艘带桶 / 共 ${drums.gsNeed} 桶（现有 ${drums.have}）`,
                  ),
                )
              }
              return h('span', { style: { display: 'inline-flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' } }, parts)
            },
          },
        ],
        rows: checkRows,
        empty: '先在「远征」页勾选参与舰队并分配远征',
        rowKey: row => row.deckId,
        onRowClick: row => setDetailDeck(row.deckId),
        isSelected: row => row.deckId === activeDeckId,
      }),
      (() => {
        const active = checkRows.find(row => row.deckId === activeDeckId)
        if (!active || !active.missionId) return null
        const items = (active.check && active.check.checks ? active.check.checks : []).concat(
          active.check && active.check.greatChecks ? active.check.greatChecks : [],
        )
        if (!items.length) {
          return h(
            Hint,
            null,
            active.check && active.check.source === 'none'
              ? '缺少 poi-plugin-ezexped，无法逐项校验'
              : '该舰队没有可显示的校验项',
          )
        }
        return h(
          'div',
          { style: { marginTop: 8 } },
          h(
            'div',
            { style: { fontSize: 11, color: C.muted, marginBottom: 4 } },
            `逐项校验：${active.deckId}. ${active.name || ''} → #${active.missionId} ${active.missionName}`,
          ),
          h(Table, {
            columns: [
              { key: 'label', title: '要求' },
              { key: 'actual', title: '当前', align: 'right' },
              {
                key: 'ok',
                title: '结果',
                align: 'right',
                render: item =>
                  item.informational
                    ? h(Badge, { color: C.dim }, '参考')
                    : h(Badge, { color: item.ok ? C.green : C.red }, item.ok ? '通过' : '不满足'),
              },
            ],
            rows: items,
            empty: '无',
            rowKey: (item, index) => `${item.type}-${index}`,
          }),
        )
      })(),
    ),

    h(
      Section,
      {
        title: expedition.autoCompose ? '编队方案（三队）' : '编队方案（三队，自动编队未开启）',
        right: h(
          Button,
          {
            small: true,
            disabled: !plans.some(item => item.plan && item.plan.picks && item.plan.picks.length),
            onClick: () => {
              let count = 0
              for (const item of plans) {
                if (!item.plan || !item.plan.picks || !item.plan.picks.length) continue
                fleetDraft.setDeck(
                  item.deckId,
                  fleetDraft.constructor.fromPlan(
                    item.plan,
                    `远征 ${item.missionId} ${item.missionName || ''}`.trim(),
                  ),
                )
                count += 1
              }
              log.info(`已把 ${count} 支舰队的编队方案导入「编队」页`)
            },
          },
          '全部导入编队',
        ),
      },
      plans.length
        ? h(
            'div',
            { style: { display: 'flex', gap: 10, alignItems: 'stretch', flexWrap: 'wrap' } },
            plans.map(item => h(PlanCard, { key: item.deckId, item })),
          )
        : h(Hint, null, '先在「舰队 → 远征分配」里给舰队指定远征'),
      h(
        Hint,
        null,
        '开启「自动编队」后插件会自动在「編成」挑船；校准改装（remodel.*）锚点后也会自动在「改装」装上桶与大发。大发按 kcwiki 公式：基础补正上限 20%、特大发特效最高 6%、改修最高 2%。',
      ),
    ),
  )
}

/** One fleet's composition plan, shown as a compact card. */
function PlanCard({ item }) {
  const { deckId, name, missionId, missionName, plan } = item
  const importOne = () => {
    if (!plan || !plan.picks || !plan.picks.length) return
    fleetDraft.setDeck(deckId, fleetDraft.constructor.fromPlan(plan, `远征 ${missionId} ${missionName || ''}`.trim()))
    log.info(`已把远征 ${missionId} 的编成导入第 ${deckId} 舰队`)
  }
  const ok = plan && plan.validation && !(plan.validationProblems || []).length

  return h(
    'div',
    {
      style: {
        flex: '1 1 240px',
        minWidth: 230,
        maxWidth: 340,
        border: `1px solid ${C.border}`,
        borderRadius: 4,
        padding: 8,
        background: C.panel,
      },
    },
    h(
      'div',
      { style: { display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6, flexWrap: 'wrap' } },
      h('span', { style: { fontWeight: 600, fontSize: 12 } }, `第 ${deckId} 舰队`),
      h('span', { style: { color: C.muted, fontSize: 11 } }, `#${missionId} ${missionName}`),
      h('span', { style: { marginLeft: 'auto' } },
        ok ? h(Badge, { color: C.green }, '达标') : h(Badge, { color: C.yellow }, '待调整')),
    ),

    plan && plan.error
      ? h('div', { style: { fontSize: 11, color: C.red } }, `生成失败：${plan.error}`)
      : plan && plan.picks && plan.picks.length
        ? h(
            'div',
            null,
            plan.picks.map((pick, index) =>
              h(
                'div',
                {
                  key: pick.shipId,
                  style: {
                    fontSize: 11,
                    padding: '2px 0',
                    borderBottom: '1px solid rgba(255,255,255,0.05)',
                    lineHeight: 1.5,
                  },
                },
                h('span', { style: { color: C.dim, marginRight: 4 } }, `${index + 1}.`),
                h('span', null, pick.shipName),
                h('span', { style: { color: C.muted, marginLeft: 4 } }, `Lv${pick.level}`),
                h('span', { style: { color: C.dim, marginLeft: 4 } }, shipTypes.abbr(pick.stype)),
                h(
                  'div',
                  { style: { color: C.muted, fontSize: 10, paddingLeft: 14 } },
                  (pick.equipment || [])
                    .filter(e => e.type !== 'empty' && e.type !== 'missing')
                    .map(e => e.label)
                    .join(' · ') || '（空）',
                ),
              ),
            ),
            h(
              'div',
              { style: { fontSize: 10, color: C.dim, marginTop: 4 } },
              [
                plan.drumsNeeded ? `桶 ${plan.drumsPlanned}/${plan.drumsNeeded}` : null,
                plan.daihatsu && plan.daihatsu.count
                  ? `大发 +${daihatsu.formatPercent(plan.daihatsu.total)}`
                  : '无大发',
              ]
                .filter(Boolean)
                .join(' · '),
            ),
            plan.validationProblems && plan.validationProblems.length
              ? h(
                  'div',
                  { style: { fontSize: 10, color: C.yellow, marginTop: 3 } },
                  plan.validationProblems.join('；'),
                )
              : null,
            h(
              Button,
              { small: true, style: { marginTop: 6 }, onClick: importOne },
              `导入到第 ${deckId} 舰队`,
            ),
          )
        : h('div', { style: { fontSize: 11, color: C.dim } }, '没有可用舰娘或未开启自动编队'),
  )
}

function VisionTab() {
  const { cfg, patch } = useSettings()
  const [shot, setShot] = React.useState(null)
  const [name, setName] = React.useState('')
  const [drag, setDrag] = React.useState(null)
  const [rect, setRect] = React.useState(null)
  const [busy, setBusy] = React.useState(false)
  const [templates, setTemplates] = React.useState([])
  const [scan, setScan] = React.useState(null)
  const imgRef = React.useRef(null)

  const refresh = React.useCallback(() => {
    try {
      setTemplates(capture.list())
    } catch (err) {
      log.error(`读取模板失败：${err.message}`)
    }
  }, [])

  React.useEffect(() => {
    refresh()
  }, [refresh])

  const grab = async () => {
    setBusy(true)
    try {
      const frame = await picker.grab()
      setShot(frame)
      setRect(null)
      log.info(`截图完成：${frame.width}×${frame.height}`)
    } catch (err) {
      log.error(`截图失败：${err.message}`)
    } finally {
      setBusy(false)
    }
  }

  const pointFromEvent = event => {
    const img = imgRef.current
    if (!img) return { x: 0, y: 0 }
    const box = img.getBoundingClientRect()
    const scaleX = shot.width / box.width
    const scaleY = shot.height / box.height
    return {
      x: Math.max(0, Math.min(shot.width, (event.clientX - box.left) * scaleX)),
      y: Math.max(0, Math.min(shot.height, (event.clientY - box.top) * scaleY)),
    }
  }

  const onDown = event => {
    if (!shot) return
    const point = pointFromEvent(event)
    setDrag(point)
    setRect({ x: point.x, y: point.y, width: 0, height: 0 })
  }
  const onMove = event => {
    if (!drag || !shot) return
    const point = pointFromEvent(event)
    setRect({
      x: Math.min(drag.x, point.x),
      y: Math.min(drag.y, point.y),
      width: Math.abs(point.x - drag.x),
      height: Math.abs(point.y - drag.y),
    })
  }
  const onUp = () => {
    setDrag(null)
  }

  const save = async () => {
    if (!name.trim()) {
      log.warn('请先给模板起个名字，例如「远征按钮」')
      return
    }
    if (!rect || rect.width < 4 || rect.height < 4) {
      log.warn('请先在截图上框选按钮区域')
      return
    }
    setBusy(true)
    try {
      await picker.saveFromLastFrame(name.trim(), rect)
      log.info(`模板「${name.trim()}」已保存`)
      setName('')
      setRect(null)
      refresh()
    } catch (err) {
      log.error(`保存模板失败：${err.message}`)
    } finally {
      setBusy(false)
    }
  }

  const runScan = async () => {
    setBusy(true)
    try {
      const result = await vision.scan({ maxResults: 2 })
      setScan(result)
      const found = result.results.filter(item => item.hits.length)
      log.info(`识别完成：${found.length}/${result.results.length} 个模板当前可见`)
    } catch (err) {
      log.error(`识别失败：${err.message}`)
    } finally {
      setBusy(false)
    }
  }

  const testOne = async templateName => {
    try {
      const hit = await vision.find(templateName, { timeout: 0 })
      if (hit.found) log.info(`「${templateName}」在 (${Math.round(hit.x)}, ${Math.round(hit.y)})，score ${hit.score.toFixed(3)}`)
      else log.warn(`「${templateName}」当前不可见`)
    } catch (err) {
      log.error(`测试失败：${err.message}`)
    }
  }

  return h(
    'div',
    null,
    h(
      Section,
      { title: '截图与模板' },
      h(Row, { label: '用途' }, h(Span, null, '让流程用图案定位按钮，分辨率变化后也不只依赖固定坐标。')),
      h(
        Row,
        { label: '截图' },
        h(Button, { intent: 'primary', onClick: grab, disabled: busy }, '抓取当前画面'),
        shot ? h('span', { style: { fontSize: 11, color: C.dim } }, `${shot.width}×${shot.height}`) : null,
        h(Button, { small: true, onClick: runScan, disabled: busy || !templates.length }, '测试全部模板'),
      ),
      shot
        ? h(
            'div',
            {
              style: {
                position: 'relative',
                marginTop: 8,
                border: `1px solid ${C.border}`,
                display: 'inline-block',
                cursor: 'crosshair',
                userSelect: 'none',
                maxWidth: '100%',
              },
              onMouseDown: onDown,
              onMouseMove: onMove,
              onMouseUp: onUp,
              onMouseLeave: onUp,
            },
            h('img', {
              ref: imgRef,
              src: shot.dataUrl,
              draggable: false,
              style: { display: 'block', maxWidth: '100%' },
            }),
            rect
              ? h('div', {
                  style: {
                    position: 'absolute',
                    left: `${(rect.x / shot.width) * 100}%`,
                    top: `${(rect.y / shot.height) * 100}%`,
                    width: `${(rect.width / shot.width) * 100}%`,
                    height: `${(rect.height / shot.height) * 100}%`,
                    border: `2px solid ${C.green}`,
                    background: 'rgba(61,204,145,0.15)',
                    pointerEvents: 'none',
                  },
                })
              : null,
          )
        : h(Hint, null, '点击「抓取当前画面」，然后在截图上框选按钮。'),
      rect
        ? h(
            'div',
            { style: { display: 'flex', gap: 8, alignItems: 'center', marginTop: 8, flexWrap: 'wrap' } },
            h(TextField, { value: name, onChange: setName, placeholder: '模板名称，如 远征按钮', width: 180 }),
            h(
              'span',
              { style: { fontSize: 11, color: C.dim } },
              `选区 ${Math.round(rect.width)}×${Math.round(rect.height)} @ (${Math.round(rect.x)}, ${Math.round(rect.y)})`,
            ),
            h(Button, { intent: 'primary', onClick: save, disabled: busy }, '保存为模板'),
          )
        : null,
    ),

    h(
      Section,
      { title: `模板库（${templates.length}）` },
      h(Table, {
        columns: [
          { key: 'name', title: '名称' },
          { key: 'size', title: '尺寸', align: 'right', render: row => `${row.width}×${row.height}` },
          {
            key: 'threshold',
            title: '阈值',
            render: row =>
              h(NumberField, {
                value: row.threshold,
                min: 0.3,
                max: 0.999,
                step: 0.01,
                width: 70,
                onChange: value => {
                  capture.setThreshold(row.name, value)
                  refresh()
                },
              }),
          },
          {
            key: 'actions',
            title: '',
            align: 'right',
            render: row =>
              h(
                'span',
                { style: { display: 'inline-flex', gap: 6 } },
                h(Button, { small: true, onClick: () => testOne(row.name) }, '测试'),
                h(
                  Button,
                  {
                    small: true,
                    intent: 'danger',
                    onClick: () => {
                      capture.remove(row.name)
                      refresh()
                    },
                  },
                  '删除',
                ),
              ),
          },
        ],
        rows: templates,
        empty: '还没有模板：先抓画面并框选一个按钮',
        rowKey: row => row.name,
      }),
      h(Hint, null, `模板保存在 ${(() => { try { return capture.templateDir() } catch (_) { return '%APPDATA%/poi/kan-auto/templates' } })()}`),
    ),

    scan
      ? h(
          Section,
          { title: '识别结果' },
          h(Table, {
            columns: [
              { key: 'name', title: '模板' },
              { key: 'hits', title: '命中', render: row => row.hits.length },
              {
                key: 'pos',
                title: '位置（游戏坐标）',
                render: row =>
                  row.hits.length
                    ? row.hits.map(hit => `(${Math.round(hit.x)}, ${Math.round(hit.y)}) ${hit.score.toFixed(2)}`).join('  ')
                    : h('span', { style: { color: C.dim } }, '未找到'),
              },
            ],
            rows: scan.results,
            empty: '无',
            rowKey: row => row.name,
          }),
        )
      : null,
  )
}

function Span({ children }) {
  return h('span', { style: { fontSize: 11, color: C.muted } }, children)
}

function LogTab() {
  const { cfg } = useSettings()
  const logs = useLogs()
  const level = cfg.logLevel || 'debug'
  const threshold = { debug: 0, info: 1, warn: 2, error: 3 }[level] || 0
  const order = { debug: 0, info: 1, warn: 2, error: 3 }
  const filtered = logs.filter(entry => order[entry.level] >= threshold).slice(-300).reverse()
  return h(
    'div',
    null,
    h(
      Row,
      { label: '显示级别' },
      h(Select, {
        value: level,
        options: [
          { value: 'debug', label: '全部' },
          { value: 'info', label: '信息以上' },
          { value: 'warn', label: '警告以上' },
          { value: 'error', label: '仅错误' },
        ],
        onChange: value => settings.update(current => ({ ...current, logLevel: value })),
      }),
      h(Button, { small: true, onClick: () => log.clear() }, '清空'),
    ),
    h(
      'div',
      { style: { fontFamily: 'Consolas, monospace', fontSize: 11, maxHeight: 420, overflow: 'auto' } },
      filtered.map(entry =>
        h(
          'div',
          { key: entry.id, style: { color: LEVEL_COLOR[entry.level] || C.muted, padding: '1px 0' } },
          h('span', { style: { color: C.dim, marginRight: 6 } }, entry.clock),
          entry.message,
        ),
      ),
    ),
  )
}

function SettingsTab({ status, onOpenTab = () => {} }) {
  const { cfg, patch } = useSettings()
  const [measure, setMeasure] = React.useState(null)
  const [exported, setExported] = React.useState('')

  const doMeasure = async () => {
    try {
      const result = await bridge.status()
      setMeasure(result)
      log.info(`游戏区域：${JSON.stringify(result.rect || null)}`)
    } catch (err) {
      setMeasure({ ok: false, reason: err.message })
    }
  }

  const testClick = async () => {
    try {
      const point = await bridge.clickGame(Number(cfg.coords.testX || 600), Number(cfg.coords.testY || 360))
      log.info(`测试点击已发送 → 视口 (${point.x}, ${point.y})`)
    } catch (err) {
      log.error(`测试点击失败：${err && err.message}`)
    }
  }

  return h(
    'div',
    null,
    h(
      Section,
      { title: '安全' },
      h(
        Row,
        { label: '操作间隔' },
        h(NumberField, { value: cfg.safety.minDelay, min: 200, max: 10000, step: 100, onChange: value => patch('safety.minDelay', value) }),
        '~',
        h(NumberField, { value: cfg.safety.maxDelay, min: 200, max: 20000, step: 100, onChange: value => patch('safety.maxDelay', value) }),
        h('span', { style: { color: C.dim, fontSize: 11 } }, '毫秒，随机延迟'),
      ),
      h(
        Row,
        { label: '错误冷却' },
        h(NumberField, { value: cfg.safety.errorBackoff, min: 5000, max: 600000, step: 5000, onChange: value => patch('safety.errorBackoff', value) }),
        h('span', { style: { color: C.dim, fontSize: 11 } }, '毫秒'),
      ),
      h(
        Row,
        { label: '连续失败' },
        h(NumberField, { value: cfg.safety.stopAfterErrors, min: 1, max: 20, onChange: value => patch('safety.stopAfterErrors', value) }),
        h('span', { style: { color: C.dim, fontSize: 11 } }, '次后自动关闭总开关'),
      ),
    ),

    h(
      Section,
      { title: '时间窗口' },
      h(
        Row,
        { label: '启用' },
        h(Switch, { checked: cfg.schedule.enabled, onChange: value => patch('schedule.enabled', value) }),
        h('span', { style: { color: C.dim, fontSize: 11 } }, '只在指定时段自动操作'),
      ),
      h(
        Row,
        { label: '时段' },
        h(TextField, { value: cfg.schedule.from, width: 70, onChange: value => patch('schedule.from', value) }),
        '→',
        h(TextField, { value: cfg.schedule.to, width: 70, onChange: value => patch('schedule.to', value) }),
        h('span', { style: { color: C.dim, fontSize: 11 } }, 'HH:mm，支持跨天（如 22:00 → 06:00）'),
      ),
      h(
        Row,
        { label: '星期' },
        ['日', '一', '二', '三', '四', '五', '六'].map(day =>
          h(
            'label',
            { key: day, style: { fontSize: 11, display: 'inline-flex', gap: 3, alignItems: 'center', marginRight: 6 } },
            h('input', {
              type: 'checkbox',
              checked: (cfg.schedule.days || []).includes(['日', '一', '二', '三', '四', '五', '六'].indexOf(day)),
              onChange: event => {
                const index = ['日', '一', '二', '三', '四', '五', '六'].indexOf(day)
                const days = new Set(cfg.schedule.days || [])
                if (event.target.checked) days.add(index)
                else days.delete(index)
                patch('schedule.days', Array.from(days).sort((a, b) => a - b))
              },
            }),
            day,
          ),
        ),
      ),
    ),

    h(
      Section,
      { title: '坐标校准' },
      h(
        Row,
        { label: '偏移' },
        h(NumberField, { value: cfg.coords.offsetX, min: -200, max: 200, width: 64, suffix: 'x', onChange: value => patch('coords.offsetX', value) }),
        h(NumberField, { value: cfg.coords.offsetY, min: -200, max: 200, width: 64, suffix: 'y', onChange: value => patch('coords.offsetY', value) }),
        h(NumberField, { value: cfg.coords.scale, min: 0.5, max: 2, step: 0.01, width: 64, suffix: '×', onChange: value => patch('coords.scale', value) }),
      ),
      h(
        Row,
        { label: '测试点击' },
        h(NumberField, { value: cfg.coords.testX || 600, min: 0, max: 1200, width: 64, onChange: value => patch('coords.testX', value) }),
        h(NumberField, { value: cfg.coords.testY || 360, min: 0, max: 720, width: 64, onChange: value => patch('coords.testY', value) }),
        h(Button, { small: true, onClick: testClick }, '发送'),
        h(Button, { small: true, onClick: doMeasure }, '测量游戏区域'),
      ),
      measure
        ? h(
            'div',
            { style: { fontSize: 11, color: C.dim, marginTop: 6, fontFamily: 'monospace' } },
            JSON.stringify({ ok: measure.ok, rect: measure.rect, url: measure.url, reason: measure.reason }, null, 1),
          )
        : null,
      h(
        Hint,
        null,
        '如果点击总是偏一点，用偏移修正；如果整体缩放不对，调比例。',
      ),
    ),

    h(
      Section,
      { title: '工具入口' },
      h(
        Row,
        { label: '画面 / 模板' },
        h(Button, { small: true, onClick: () => onOpenTab('calibrate') }, '打开画面校准'),
        h(Button, { small: true, onClick: () => onOpenTab('vision') }, '打开模板识别'),
      ),
      h(Hint, null, '这两个工具已从页签中收起，需要标锚点或框选模板时从这里进入。'),
    ),

    h(
      Section,
      { title: '配置' },
      h(
        Row,
        { label: '导出' },
        h(Button, { small: true, onClick: () => setExported(JSON.stringify(cfg, null, 2)) }, '生成 JSON'),
        h(Button, { small: true, onClick: () => { navigator.clipboard.writeText(JSON.stringify(cfg, null, 2)); log.info('配置已复制') } }, '复制'),
      ),
      exported
        ? h('textarea', {
            value: exported,
            readOnly: true,
            rows: 6,
            style: {
              width: '100%',
              fontFamily: 'monospace',
              fontSize: 11,
              background: 'rgba(0,0,0,0.25)',
              color: 'inherit',
              border: `1px solid ${C.border}`,
            },
          })
        : null,
    ),

    h(
      Section,
      { title: '维护' },
      h(
        'div',
        { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
        h(
          Button,
          {
            small: true,
            intent: 'danger',
            onClick: () => {
              engine.resetCounters()
              log.info('计数已重置')
            },
          },
          '重置计数',
        ),
        h(
          Button,
          {
            small: true,
            intent: 'danger',
            onClick: () => {
              learn.reset()
              log.warn('已清空远征学习数据')
            },
          },
          '清空学习数据',
        ),
        h(Button, { small: true, onClick: () => log.clear() }, '清空日志'),
      ),
      h('div', { style: { fontSize: 11, color: C.dim, marginTop: 8 } }, `调度器：${status.hasGame ? '已连接游戏页面' : '未找到游戏页面'}`),
    ),
  )
}

/**
 * 特殊出击：把会重新载入游戏的两种刷资源流程从普通出击页里独立出来。
 * 两者共用 farm-flow（同一时刻只能跑一个），但开关和次数各自独立。
 */
function SpecialSortieTab() {
  const { cfg, patch } = useSettings()
  const spray = cfg.farm || { enabled: false, maxCycles: 0 }
  const material = cfg.farmMaterials || { enabled: false, maxCycles: 0 }

  const section = (title, hint, mapId, value, prefix) =>
    h(
      Section,
      { title },
      h(Hint, null, hint),
      h(Row, { label: '启用' }, h(Switch, { checked: Boolean(value.enabled), onChange: v => patch(`${prefix}.enabled`, v) })),
      h(
        Row,
        { label: '循环次数' },
        h(NumberField, {
          value: value.maxCycles,
          min: 0,
          max: 999,
          onChange: v => patch(`${prefix}.maxCycles`, v),
        }),
        h(Hint, null, '0 表示一直跑到手动停止'),
      ),
      h(
        Row,
        { label: '地图' },
        h('span', { style: { color: C.dim, fontSize: 12 } }, `${mapId}（固定）`),
        h(Hint, null, '重载与重新登录各需要约 10 秒，一轮下来 40 秒左右；仍受总开关控制'),
      ),
    )

  return h(
    'div',
    null,
    section(
      '偷资源（刷喷火）',
      '2-1 打完第一场后点「进击」：第一个罗盘照常点掉，通往资源点；过资源点后第二个罗盘出现时' +
        '不点它，直接「重新载入游戏」——此时资源已经结算，重载可以跳过下一场战斗。' +
        '代价是每次都要重新登录，插件会自己点「開始」。',
      '2-1',
      spray,
      'farm',
    ),
    section(
      '刷资材',
      '2-4 打完第一场后点「进击」：第一、第二个罗盘都照常点掉；过资源点后第三个罗盘出现时' +
        '不点它，直接「重新载入游戏」——此时资材已经结算，重载可以跳过下一场战斗。' +
        '地图固定 2-4；与刷喷火相比要多点一个罗盘，其余完全相同；代价是每次都要重新登录，插件会自己点「開始」。',
      '2-4',
      material,
      'farmMaterials',
    ),
  )
}

/* ------------------------------------------------------------------ *
 * panel
 * ------------------------------------------------------------------ */

const TABS = [
  { id: 'overview', label: '总览' },
  { id: 'expedition', label: '远征' },
  { id: 'fleet', label: '编队' },
  { id: 'modernize', label: '近代化' },
  { id: 'repair', label: '修理' },
  { id: 'sortie', label: '出击' },
  { id: 'practice', label: '演习' },
  { id: 'special', label: '特殊出击' },
  { id: 'sparkle', label: '刷闪' },
  { id: 'quest', label: '任务' },
  { id: 'log', label: '日志' },
  { id: 'settings', label: '设置' },
]

function CalibrationTab() {
  const [shot, setShot] = React.useState(null)
  const [busy, setBusy] = React.useState(false)
  const [selected, setSelected] = React.useState('port.sortie')
  const [anchors, setAnchors] = React.useState(() => uiAnchors.load())
  const [cursor, setCursor] = React.useState(null)
  const [scores, setScores] = React.useState({})
  // bumped to re-render the click audit table after clearing it
  const [clickTick, setClickTick] = React.useState(0)
  // drag selection in game space: {x0,y0,x1,y1} while dragging, then the rect.
  // The live value lives in a ref as well: mouseup fires in the same tick as the
  // last mousemove, so reading state there would still see the stale rectangle.
  const [drag, setDrag] = React.useState(null)
  const dragRef = React.useRef(null)

  const setDragBoth = value => {
    dragRef.current = value
    setDrag(value)
  }

  const refresh = () => setAnchors(uiAnchors.load())

  const capture = React.useCallback(async () => {
    setBusy(true)
    try {
      const frame = await uiAnchors.grabFrame(bridge)
      setShot(pngCodec.encode(frame).toString('base64'))
    } catch (err) {
      log.error(`截图失败：${err.message}`)
    } finally {
      setBusy(false)
    }
  }, [])

  React.useEffect(() => {
    capture()
  }, [capture])

  const toGame = event => {
    const rect = event.currentTarget.getBoundingClientRect()
    return {
      x: ((event.clientX - rect.left) / rect.width) * uiAnchors.GAME_WIDTH,
      y: ((event.clientY - rect.top) / rect.height) * uiAnchors.GAME_HEIGHT,
    }
  }

  const finishDrag = async () => {
    const current = dragRef.current
    if (!current) return
    const x = Math.min(current.x0, current.x1)
    const y = Math.min(current.y0, current.y1)
    const w = Math.abs(current.x1 - current.x0)
    const h = Math.abs(current.y1 - current.y0)
    setDragBoth(null)
    if (w < 6 || h < 6) {
      log.warn('框选区域太小，请拖出一个矩形')
      return
    }
    try {
      await uiAnchors.recordRect(bridge, selected, { x, y, w, h })
      refresh()
      // walk the whole list in order so every anchor on this screen can be
      // dragged in a single pass without re-capturing the screenshot
      const next = uiAnchors.nextToCalibrate(selected, missionIds)
      if (next) {
        setSelected(next)
        log.info(`下一个：${next}`)
      }
    } catch (err) {
      log.error(`记录失败：${err.message}`)
    }
  }

  const verifyAll = async () => {
    const names = Object.keys(anchors)
    const out = {}
    for (const name of names) {
      try {
        const result = await uiAnchors.verify(bridge, name)
        out[name] = result.score
      } catch (err) {
        out[name] = -1
      }
    }
    setScores(out)
    log.info(`校验完成：${names.length} 个锚点`)
  }

  const expeditionCfg = (settings.get() || {}).expedition || {}
  const missionIds = Array.from(
    new Set(
      Object.values(expeditionCfg.assign || {})
        .map(Number)
        .filter(Boolean)
        .sort((a, b) => a - b),
    ),
  )
  // Show the controls that can still benefit from manual calibration.
  const options = uiAnchors.calibrationOrder(missionIds).map(item => ({
    value: item.name,
    label: `[${item.screen}] ${item.label}${item.calibrated ? ' ✓' : ''}`,
  }))

  return h(
    'div',
    null,
    h(
      Section,
      {
        title: '画面校准',
        right: h(Badge, { color: Object.keys(anchors).length ? C.green : C.yellow }, `${Object.keys(anchors).length} 个锚点`),
      },
      h(
        Hint,
        null,
        '在截图上拖一个框，圈住按钮上的文字部分（不要包含周围背景 —— 母港背景是动态的）。框选后立即保存图案；运行时会在全屏范围内搜索这个图案，找到就点它实际出现的位置。',
      ),
      h(
        Row,
        { label: '要记录的按钮' },
        h(Select, { value: selected, options, onChange: setSelected, width: 260 }),
        h(Button, { small: true, onClick: capture, disabled: busy }, busy ? '截图中…' : '重新截图'),
        h(Button, { small: true, onClick: verifyAll, disabled: busy || !Object.keys(anchors).length }, '校验全部'),
      ),
      h(
        'div',
        {
          style: {
            position: 'relative',
            marginTop: 8,
            border: `1px solid ${C.border}`,
            borderRadius: 4,
            overflow: 'hidden',
            background: '#000',
            lineHeight: 0,
            cursor: 'crosshair',
          },
          onMouseDown: event => {
            const p = toGame(event)
            setDragBoth({ x0: p.x, y0: p.y, x1: p.x, y1: p.y })
          },
          onMouseMove: event => {
            const p = toGame(event)
            setCursor({ x: Math.round(p.x), y: Math.round(p.y) })
            const current = dragRef.current
            if (current) setDragBoth({ ...current, x1: p.x, y1: p.y })
          },
          onMouseUp: () => finishDrag(),
          onMouseLeave: () => {
            setCursor(null)
            if (dragRef.current) finishDrag()
          },
        },
        shot
          ? h('img', {
              src: `data:image/png;base64,${shot}`,
              draggable: false,
              style: { width: '100%', display: 'block', userSelect: 'none' },
            })
          : h('div', { style: { padding: 24, color: C.dim, fontSize: 12 } }, busy ? '截图中…' : '点击「重新截图」获取游戏画面'),
        // the rectangle being dragged, drawn in percentages so it tracks the image
        drag
          ? h('div', {
              style: {
                position: 'absolute',
                left: `${(Math.min(drag.x0, drag.x1) / uiAnchors.GAME_WIDTH) * 100}%`,
                top: `${(Math.min(drag.y0, drag.y1) / uiAnchors.GAME_HEIGHT) * 100}%`,
                width: `${(Math.abs(drag.x1 - drag.x0) / uiAnchors.GAME_WIDTH) * 100}%`,
                height: `${(Math.abs(drag.y1 - drag.y0) / uiAnchors.GAME_HEIGHT) * 100}%`,
                border: `2px solid ${C.accent}`,
                background: 'rgba(45,114,210,0.22)',
                pointerEvents: 'none',
              },
            })
          : null,
        // the rectangle already recorded for the selected anchor, so it is obvious
        // when a box is far larger than the button it is supposed to cover
        (() => {
          const saved = anchors[selected]
          if (!saved || !saved.rect) return null
          const rect = saved.rect
          return h('div', {
            style: {
              position: 'absolute',
              left: `${(rect.x / uiAnchors.GAME_WIDTH) * 100}%`,
              top: `${(rect.y / uiAnchors.GAME_HEIGHT) * 100}%`,
              width: `${(rect.w / uiAnchors.GAME_WIDTH) * 100}%`,
              height: `${(rect.h / uiAnchors.GAME_HEIGHT) * 100}%`,
              border: `2px dashed ${C.green}`,
              pointerEvents: 'none',
            },
          })
        })(),
        // grid every 100 game px, so a coordinate can be read off directly
        h('div', {
          style: {
            position: 'absolute',
            inset: 0,
            pointerEvents: 'none',
            backgroundImage:
              'repeating-linear-gradient(to right, rgba(255,255,255,0.12) 0 1px, transparent 1px ' +
              (100 / uiAnchors.GAME_WIDTH) * 100 +
              '%), repeating-linear-gradient(to bottom, rgba(255,255,255,0.12) 0 1px, transparent 1px ' +
              (100 / uiAnchors.GAME_HEIGHT) * 100 +
              '%)',
          },
        }),
      ),
      cursor
        ? h(
            'div',
            { style: { fontSize: 11, color: C.muted, marginTop: 4 } },
            `光标：(${cursor.x}, ${cursor.y})　目标：${selected}` +
              (drag
                ? `　框选：${Math.round(Math.abs(drag.x1 - drag.x0))} × ${Math.round(Math.abs(drag.y1 - drag.y0))}`
                : ''),
          )
        : null,
    ),
    h(
      Section,
      { title: `已记录锚点（${Object.keys(anchors).length}）` },
      h(Table, {
        columns: [
          { key: 'name', title: '名称', render: row => row.name },
          { key: 'label', title: '说明', render: row => row.label },
          {
            key: 'pos',
            title: '坐标',
            align: 'right',
            render: row => (row.anchor ? `${row.anchor.gx}, ${row.anchor.gy}` : '-'),
          },
          {
            key: 'score',
            title: '画面匹配',
            align: 'right',
            render: row => {
              const score = scores[row.name]
              if (score === undefined) return h('span', { style: { color: C.dim } }, '-')
              if (score < 0) return h(Badge, { color: C.red }, '失败')
              return h(Badge, { color: score >= 0.72 ? C.green : C.yellow }, score.toFixed(2))
            },
          },
          {
            key: 'actions',
            title: '',
            align: 'right',
            render: row =>
              h(
                'span',
                { style: { display: 'inline-flex', gap: 6 } },
                h(
                  Button,
                  {
                    small: true,
                    onClick: async () => {
                      try {
                        const result = await uiAnchors.verify(bridge, row.name)
                        setScores(prev => ({ ...prev, [row.name]: result.score }))
                        log.info(`${row.name} 匹配 ${result.score}`)
                      } catch (err) {
                        log.error(err.message)
                      }
                    },
                  },
                  '校验',
                ),
                h(
                  Button,
                  {
                    small: true,
                    onClick: async () => {
                      try {
                        const result = await uiAnchors.probe(bridge, row.name)
                        if (result.changed) {
                          log.info(`${row.name} 试点击：画面已变化 ✓`)
                        } else {
                          const size = row.anchor ? `${row.anchor.w}×${row.anchor.h}` : '?'
                          log.warn(
                            `${row.name} 试点击：画面没有变化 —— 中心点可能没压在按钮上，` +
                              `请只框住按钮文字重新框选（当前 ${size}）`,
                          )
                        }
                      } catch (err) {
                        log.error(err.message)
                      }
                    },
                  },
                  '试点击',
                ),
                h(
                  Button,
                  {
                    small: true,
                    onClick: () => {
                      uiAnchors.remove(row.name)
                      refresh()
                    },
                  },
                  '删除',
                ),
              ),
          },
        ],
        rows: uiAnchors.list().filter(row => row.calibrated),
        empty: '还没有校准任何按钮',
        rowKey: row => row.name,
      }),
    ),
    h(
      Section,
      {
        title: '点击记录',
        right: h(
          Button,
          {
            small: true,
            onClick: () => {
              bridge.clearClickLog()
              setClickTick(t => t + 1)
            },
          },
          '清空',
        ),
      },
      h(
        Hint,
        null,
        '每次点击游戏都会记在这里，含来源与调用栈。排查「点了两次」时看这里：同一坐标短时间内出现两条，就能看出是谁发的。',
      ),
      (() => {
        const rows = bridge.recentClicks(30).slice().reverse()
        return h(Table, {
          columns: [
            { key: 'time', title: '时间', width: 90, render: row => fmtClock(row.at) },
            { key: 'pos', title: '坐标', width: 90, render: row => `${row.x}, ${row.y}` },
            { key: 'source', title: '来源', render: row => row.source },
            {
              key: 'caller',
              title: '调用位置',
              render: row => (row.callers && row.callers.length ? row.callers[0] : '-'),
            },
            {
              key: 'flag',
              title: '',
              width: 70,
              render: row =>
                row.skipped ? h(Badge, { color: C.yellow }, '已拦截') : h(Badge, { color: C.green }, '已发送'),
            },
          ],
          rows,
          empty: '还没有点击记录',
          rowKey: row => `${row.at}-${row.x}-${row.y}`,
        })
      })(),
    ),
  )
}

function Panel(props) {
  const { cfg, patch } = useSettings()
  const status = useEngineStatus()
  const [tab, setTab] = React.useState((props && props.initialTab) || 'overview')
  /** mirrors the bridge's emergency flag so the button can show its state */
  const [stopped, setStopped] = React.useState(() => bridge.isEmergencyStopped())

  const toggleMaster = value => {
    patch('master', value)
    if (value) {
      engine.resetCounters()
      log.info('总开关已开启')
    } else {
      log.info('总开关已关闭')
    }
  }

  /**
   * Emergency stop / resume.
   *
   * The stop is absolute: it blocks every click, every key press and every wheel event
   * even when a flow was started by hand, and running flows abort at their next step
   * because they check it after every wait.
   */
  const toggleEmergencyStop = () => {
    if (bridge.isEmergencyStopped()) {
      bridge.resumeFromEmergency()
      setStopped(false)
      log.info('紧急停止已解除')
    } else {
      bridge.emergencyStop()
      bridge.clearClickLog()
      setStopped(true)
      log.warn('紧急停止：所有操作已中断')
    }
  }

  /**
   * The calibration and vision tools are opened from 设置 rather than the tab bar.  Keep a way back
   * on their pages so opening one is never a dead end.
   */
  const toolView = child =>
    h(
      'div',
      null,
      h(
        'div',
        { style: { marginBottom: 6 } },
        h(Button, { small: true, onClick: () => setTab('settings') }, '← 返回设置'),
      ),
      child,
    )

  const body =
    tab === 'overview'
      ? h(OverviewTab, { status })
      : tab === 'expedition'
        ? h(ExpeditionTab)
        : tab === 'fleet'
          ? h(FleetTab)
          : tab === 'modernize'
            ? h(ModernizeTab, { cfg, patch })
            : tab === 'calibrate'
            ? toolView(h(CalibrationTab))
            : tab === 'repair'
              ? h(RepairTab, { status })
              : tab === 'practice'
                ? h(PracticeTab, { cfg, patch })
              : tab === 'sortie'
                ? h(SortieTab, { status })
                : tab === 'special'
                  ? h(SpecialSortieTab)
                  : tab === 'sparkle'
                    ? h(SparkleTab, { status })
                    : tab === 'quest'
                      ? h(QuestTab)
                      : tab === 'vision'
                        ? toolView(h(VisionTab))
                        : tab === 'log'
                          ? h(LogTab)
                          : h(SettingsTab, { status, onOpenTab: setTab })

  const stateBadge = status.runningFlow
    ? h(Badge, { color: C.yellow }, '执行中')
    : !status.master
      ? h(Badge, { color: C.dim }, '已停止')
      : status.scheduleActive
        ? h(Badge, { color: C.green }, '运行中')
        : h(Badge, { color: C.dim }, '时段外')

  return h(
    'div',
    {
      style: {
        fontSize: 12,
        padding: '4px 2px',
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        minHeight: 320,
      },
    },
    h(
      'div',
      { style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' } },
      h('span', { style: { fontWeight: 600, fontSize: 13 } }, '美铃小助手'),
      stateBadge,
      h(
        'span',
        { style: { marginLeft: 'auto', display: 'flex', gap: 12, alignItems: 'center' } },
        h(StatusPill, { ok: status.hasGame, text: status.hasGame ? '游戏已连接' : '未连接游戏' }),
        h(
          'span',
          { style: { display: 'flex', gap: 6, alignItems: 'center' } },
          h(Switch, { checked: cfg.master, onChange: toggleMaster, label: '总开关' }),
        ),
      ),
    ),
    h(
      'div',
      { style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' } },
      h(
        Button,
        {
          intent: 'danger',
          onClick: toggleEmergencyStop,
          title: stopped
            ? '解除紧急停止，恢复自动操作（总开关仍按原设置生效）'
            : '立刻停止所有操作：包括正在执行的流程和手动操作，任何点击都不会再发出',
        },
        stopped ? '解除紧急停止' : '紧急停止',
      ),
      stopped
        ? h(Badge, { color: C.red }, '已紧急停止：不会发出任何点击')
        : h('span', { style: { fontSize: 11, color: C.dim } }, '按下后立刻停止所有操作'),
    ),
    status.backoffLeft > 0
      ? h(
          'div',
          { style: { fontSize: 11, color: C.yellow } },
          `错误冷却中，剩余 ${Math.ceil(status.backoffLeft / 1000)}s${status.lastError ? ` · ${status.lastError}` : ''}`,
        )
      : null,
    h(Tabs, { tabs: TABS, value: tab, onChange: setTab }),
    body,
    h(
      'div',
      { style: { marginTop: 'auto', fontSize: 10, color: C.dim, paddingTop: 6, borderTop: `1px solid ${C.border}` } },
      `v0.1.0 · 已执行 ${status.counters.actions} 次 · 失败 ${status.counters.errors} 次${
        status.lastProposal ? ` · 当前计划：${status.lastProposal.label}` : ''
      }`,
    ),
  )
}

module.exports = { Panel }

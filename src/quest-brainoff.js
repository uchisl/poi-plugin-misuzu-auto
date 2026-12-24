'use strict'

const { execFile } = require('child_process')
const { promisify } = require('util')
const fs = require('fs').promises
const path = require('path')
const { log } = require('./log')

function composition(q, raw, result = {}) {
  const plan = raw.plans ? raw.plans[raw.activeIndex || 0] : raw
  if (!plan || plan.map !== q.map || !Array.isArray(plan.ships) || !plan.ships.length || plan.ships.length > 6)
    throw new Error('brainoff 未生成目标海域的有效方案')
  const ships = plan.ships.map(s => s.rosterId)
  if (new Set(ships).size !== ships.length || ships.some(id => !Number.isInteger(id) || id <= 0))
    throw new Error('方案舰娘编号无效')
  if (q.no === 261 && ships.length > 4) throw new Error('1-5 舰数超限')
  if (q.no === 249 && !['妙高', '那智', '羽黒'].every(name => plan.ships.some(s => s.name.startsWith(name))))
    throw new Error('第五战队缺少妙高、那智或羽黒')
  const equips = plan.ships.map(s => {
    if (!Array.isArray(s.slots) || !s.slots.length) throw new Error('方案缺少装备格')
    const slots = s.slots.map(slot => {
      if (slot === null) return 0
      if (!Number.isInteger(slot.masterId) || slot.masterId <= 0) throw new Error('方案装备编号无效')
      return slot.masterId
    })
    if (s.exSlot) {
      if (!Number.isInteger(s.exSlot.masterId) || s.exSlot.masterId <= 0) throw new Error('方案增设装备编号无效')
      slots[6] = s.exSlot.masterId
    }
    return slots
  })
  const tactics = require('./quest-tactics').fromPlan(plan, result)
  return { ships, equips, tactics, source: 'brainoff ' + q.code }
}

async function optimize(q) {
  const cli = require('./brainoff-path')('cli.js')
  const dir = await fs.mkdtemp(path.join(require('os').tmpdir(), 'kan-quest-'))
  const file = path.join(dir, 'plan.json')
  try {
    // 5 minutes of search at full width.  The old 40 s / 2-worker cap cut every stage after the
    // first (brainoff says so itself: 「截断阶段: 第 2 阶段初筛…第 3 阶段局部搜索…第 4 阶段最终复验」),
    // and the 2-5 answer it returned was 76.4 % boss reach with an empty 5th slot on 武蔵改二,
    // against 84.8 % with the same fleet shape when the web UI ran to convergence.
    //
    // No `--healthy`.  It only adds one exclusion on top of the web UI's defaults (which already
    // drop docked and expedition ships): HP <= 50 %.  That turned a scratched 那智改二 (14/56) into
    // 「任务约束无解 … 可用 2 艘（另有 那智改二 被 --healthy 排除）」 and the whole quest was skipped.
    // A hurt ship is the sortie's repair gate's business, not a reason to give up the quest.
    const args = [path.join(__dirname, 'quest-brainoff-cli.js'), cli, 'opt', q.map, '--global', '--workers', '10',
      '--max-wall', '300', '--push-plan', ...q.args]
    const { stdout } = await promisify(execFile)(process.execPath, args, {
      // The child has to outlive its own wall cap: 5 min of search plus start-up and the plan push.
      windowsHide: true, timeout: 420000, maxBuffer: 4 * 1024 * 1024,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', KC_PLAN_PATH: file,
        MISUZU_TRAINEES: JSON.stringify(q.trainees || []),
        MISUZU_BOSS_RANK: q.args.includes('kills') ? '' : q.rank },
    })
    for (const line of stdout.split(/\r?\n/)) {
      if (line.includes('⚠')) log.warn(line)
      else if (line.startsWith('[空母复验]')) log.info(line)
    }
    const result = JSON.parse(await fs.readFile(file + '.result', 'utf8'))
    if (q.args.includes('kills') && !(result.kills > 0)) throw new Error('模拟未击沉目标舰种，请核对任务地图和编队')
    const rate = result.rates['boss' + q.rank]
    if (!Number.isFinite(rate) || rate < 0 || rate > 100) throw new Error('无法确认 Boss ' + q.rank + ' 胜率')
    const raw = JSON.parse(await fs.readFile(file, 'utf8'))
    return { ...composition(q, raw, result), rate, ...(result.air ? { air: result.air } : {}) }
  } finally {
    await fs.unlink(file).catch(() => {})
    await fs.unlink(file + '.result').catch(() => {})
    await fs.rmdir(dir).catch(() => {})
  }
}

function matches(plan, fleet, inventory) {
  return fleet.length === plan.ships.length && fleet.every((s, i) =>
    Number(s.api_id) === plan.ships[i] && plan.equips[i].every((id, j) => {
      if (j === 6 && !require('./equipment').expansionOpen(s)) return false
      const instance = j === 6 ? s.api_slot_ex : s.api_slot[j]
      return id ? Number((inventory[instance] || {}).api_slotitem_id) === id : instance <= 0
    }))
}

module.exports = { composition, optimize, matches }

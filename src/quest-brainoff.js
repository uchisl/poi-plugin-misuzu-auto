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
  const cli = path.join(process.env.APPDATA, 'poi', 'plugins', 'node_modules', 'poi-plugin-brainoff', 'src', 'cli.js')
  const dir = await fs.mkdtemp(path.join(require('os').tmpdir(), 'kan-quest-'))
  const file = path.join(dir, 'plan.json')
  try {
    const args = [path.join(__dirname, 'quest-brainoff-cli.js'), cli, 'opt', q.map, '--global', '--healthy', '--workers', '2',
      '--max-wall', '40', '--push-plan', ...q.args]
    const { stdout } = await promisify(execFile)(process.execPath, args, {
      windowsHide: true, timeout: 180000, maxBuffer: 4 * 1024 * 1024,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', KC_PLAN_PATH: file },
    })
    for (const line of stdout.split(/\r?\n/)) if (line.includes('⚠')) log.warn(line)
    const result = JSON.parse(await fs.readFile(file + '.result', 'utf8'))
    const rate = result.rates['boss' + q.rank]
    if (!Number.isFinite(rate) || rate < 0 || rate > 100) throw new Error('无法确认 Boss ' + q.rank + ' 胜率')
    const raw = JSON.parse(await fs.readFile(file, 'utf8'))
    return { ...composition(q, raw, result), rate }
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

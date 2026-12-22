'use strict'

// Only ordinary daily/weekly sortie quests. The board, not a calendar, determines availability.
const rows = [
  [201, 'Bd1', '击破敌舰队', '7-2-1'],
  [216, 'Bd2', '击破敌主力', '7-2-1'],
  [210, 'Bd3', '击破敌舰队 10 次', '7-2-1'],
  [211, 'Bd4', '空母 3 艘', '1-4', 'CV'],
  [218, 'Bd5', '补给舰 3 艘', '2-2', 'AP'],
  [212, 'Bd6', '输送船团', '2-2', 'AP'],
  [226, 'Bd7', '南西诸岛', '2-1', null, '2-1 2-2 2-3 2-4 2-5'],
  [230, 'Bd8', '压制潜艇', '1-5', 'SS'],
  [214, 'Bw1', 'あ号作战', '7-2-1'],
  [220, 'Bw2', 'い号作战', '1-4', 'CV'],
  [213, 'Bw3', '海上通商破坏', '2-2', 'AP'],
  [221, 'Bw4', 'ろ号作战', '2-2', 'AP'],
  [228, 'Bw5', '海上护卫战', '1-5', 'SS'],
  [229, 'Bw6', '东方舰队', '4-1', null, '4-1 4-2 4-3 4-4 4-5'],
  [241, 'Bw7', '北方舰队', '3-3', null, '3-3 3-4 3-5'],
  [242, 'Bw8', '东方中枢', '4-4', null, '4-4'],
  [243, 'Bw9', '珊瑚海', '5-2', null, '5-2'],
  [261, 'Bw10', '海上运输路', '1-5', null, '1-5'],
]
const maps = '1-1 1-2 1-3 1-4 1-5 2-1 2-2 2-3 2-4 2-5 3-1 3-2 3-3 3-4 3-5 4-1 4-2 4-3 4-4 4-5 5-1 5-2 5-3 5-4 5-5 6-1 6-2 6-3 6-4 6-5 7-1 7-2-1 7-2-2 7-3-1 7-3-2 7-4'.split(' ')
const routes = rows.map(([no, code, title, map, hunt, allowed]) =>
  ({ no, code, title, map, hunt, restricted: Boolean(allowed), maps: allowed ? allowed.split(' ') : maps }))
const defaults = Object.fromEntries(routes.map(r => [r.code, r.map]))

function routeFor(no, cfg) {
  const row = routes.find(r => r.no === Number(no))
  if (!row) return null
  const map = cfg.quest.idleMaps?.[row.code] ?? row.map
  if (!row.maps.includes(map)) return null
  const [world, n] = map.split('-').map(Number)
  const preset = row.hunt === 'AP' && map === '2-2' ? '2-2补给' : ''
  const fleet = preset ? '' : String(cfg.quest.idleFleets?.[row.code] || '').trim()
  const trainees = preset || row.hunt === 'CV' ? [] : [...new Set(cfg.quest.idleTrainees || [])]
  return { ...row, map, world, mapIndex: n - 1, preset, fleet, trainees }
}

function check(no, table, cfg) {
  const route = cfg.quest?.idleSortie && !cfg.sortie?.enabled && routeFor(no, cfg)
  const config = route ? { ...cfg, sortie: { ...cfg.sortie, world: route.world, mapIndex: route.mapIndex } } : cfg
  return require('./quest-conditions').allowQuest(no, table, config)
}

function stage(route) {
  const { no, code, map, hunt } = route
  const rank = ['Bw9', 'Bw1'].includes(code) ? 'S' : code === 'Bw10' ? 'A' : 'B'
  const args = hunt ? ['--obj', 'kills', '--target-stype', hunt] : rank === 'S' ? [] : ['--obj', 'bossA']
  if (map === '1-5') args.push('--max-ships', '4')
  if (map === '7-2-1') args.push('--max-ships', '5')
  if (route.fleet) args.push('--require-stype', route.fleet)
  const trainees = route.trainees || []
  const key = trainees.length ? 'idle-v1/train-flagship/' + trainees.join(',') : 'idle-v1'
  return { no, code, map, rank, args, key, trainees }
}

// Import only the first time this profile upgrades. Subsequent edits in poi win.
function importProfile(quest, root) {
  if (!root || !quest || quest.idleSortie !== undefined) return
  const file = require('path').join(root, 'misuzu-idle-quests.json')
  const fs = require('fs')
  if (!fs.existsSync(file)) return
  const profile = JSON.parse(fs.readFileSync(file, 'utf8'))
  const idleMaps = {}, idleFleets = {}
  for (const row of routes) {
    const map = profile.idleMaps?.[row.code]
    const fleet = profile.idleFleets?.[row.code]
    if (map !== undefined && !row.maps.includes(map)) throw new Error(row.code + ' 地图不适用')
    if (map) idleMaps[row.code] = map
    if (typeof fleet === 'string') idleFleets[row.code] = fleet
  }
  Object.assign(quest, { idleMaps, idleFleets, idleSortie: profile.idleSortie === true })
}

module.exports = { routes, defaults, routeFor, check, stage, importProfile }

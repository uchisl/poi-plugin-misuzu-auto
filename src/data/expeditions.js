'use strict'

/**
 * Expedition catalogue.
 *
 * Values are the fixed base rewards published on kcwiki
 * (https://zh.kcwiki.cn/wiki/远征列表): a normal success without
 * daihatsu / great-success bonuses.  The plugin still learns the real
 * numbers from `api_req_mission/result` and prefers those when available.
 *
 * Row format:
 *   [id, nameZh, nameJa, minutes, fuel, ammo, steel, bauxite, reward, rewardGreat]
 */

const EXPEDITIONS = [
  [1, "练习航海", "練習航海", 15, 0, 30, 0, 0, "", ""],
  [2, "长距离练习航海", "長距離練習航海", 30, 0, 100, 30, 0, "高速修复材x1", ""],
  [3, "警备任务", "警備任務", 20, 30, 30, 40, 0, "", ""],
  [4, "对潜警戒任务", "対潜警戒任務", 50, 0, 70, 0, 0, "高速修复材x1", "家具箱（小）x1"],
  [5, "海上护卫任务", "海上護衛任務", 90, 200, 200, 20, 20, "", ""],
  [6, "防空射击演习", "防空射撃演習", 40, 0, 0, 0, 80, "家具箱（小）x1", ""],
  [7, "观舰式排演", "観艦式予行", 60, 0, 0, 50, 30, "高速建造材x1", ""],
  [8, "观舰式", "観艦式", 180, 50, 100, 50, 50, "高速建造材x2", "开发资材x1"],
  [9, "油轮护卫任务", "タンカー護衛任務", 240, 350, 0, 0, 0, "家具箱（小）x1", "高速修复材x2"],
  [10, "强行侦察任务", "強行偵察任務", 90, 0, 50, 0, 40, "高速修复材x1", "高速建造材x1"],
  [11, "铝土运送任务", "ボーキサイト輸送任務", 300, 0, 0, 0, 250, "家具箱（小）x1", "高速修复材x1"],
  [12, "资源运送任务", "資源輸送任務", 480, 50, 250, 200, 50, "家具箱（中）x1", "开发资材x1"],
  [13, "鼠输送作战", "鼠輸送作戦", 240, 240, 300, 0, 0, "高速修复材x2", "家具箱（小）x1"],
  [14, "围困陆战队撤退运送任务", "包囲陸戦隊撤収作戦", 360, 0, 280, 200, 30, "高速修复材x1", "开发资材x1"],
  [15, "诱饵机动部队支援作战", "囮機動部隊支援作戦", 720, 0, 0, 300, 400, "家具箱（大）x1", "开发资材x1"],
  [16, "舰队决战护卫作战", "艦隊決戦援護作戦", 900, 500, 500, 200, 200, "高速建造材x2", "开发资材x2"],
  [17, "敌基地侦察作战", "敵地偵察作戦", 45, 70, 90, 50, 0, "", ""],
  [18, "舰载机运送作战", "航空機輸送作戦", 300, 0, 0, 300, 150, "高速修复材x1", ""],
  [19, "北号作战", "北号作戦", 360, 400, 50, 50, 30, "家具箱（小）x1", "开发资材x1"],
  [20, "潜水艇戒备任务", "潜水艦哨戒任務", 120, 0, 0, 150, 0, "开发资材x1", "家具箱（中）x1"],
  [21, "北方鼠输送作战", "北方鼠輸送作戦", 140, 320, 270, 0, 0, "家具箱（小）x1", ""],
  [22, "舰队演习", "艦隊演習", 180, 0, 10, 0, 0, "", ""],
  [23, "航空战舰运用演习", "航空戦艦運用演習", 240, 0, 50, 0, 130, "家具箱（中）x1", ""],
  [24, "北方航路海上护卫", "北方航路海上護衛", 500, 500, 0, 0, 150, "开发资材x2", "高速修复材x1"],
  [25, "通商破坏作战", "通商破壊作戦", 2400, 900, 0, 500, 0, "家具箱（中）x1", ""],
  [26, "敌母港空袭作战", "敵母港空襲作戦", 4800, 0, 0, 0, 900, "高速修复材x3", "家具箱（大）x1"],
  [27, "潜水艇通商破坏作战", "潜水艦通商破壊作戦", 1200, 0, 0, 800, 0, "开发资材x2", "家具箱（小）x2"],
  [28, "西方海域封锁作战", "西方海域封鎖作戦", 1500, 0, 0, 900, 350, "开发资材x3", "家具箱（中）x2"],
  [29, "潜水艇派遣演习", "潜水艦派遣演習", 1440, 0, 50, 0, 100, "开发资材x1", "家具箱（小）x1"],
  [30, "潜水艇派遣作战", "潜水艦派遣作戦", 2880, 0, 50, 0, 100, "开发资材x3", "家具箱（大）x1"],
  [31, "和海外舰的接触", "海外艦との接触", 120, 0, 30, 0, 0, "家具箱（小）x1", ""],
  [32, "远洋练习航海", "遠洋練習航海", 1440, 50, 50, 50, 50, "家具箱（大）x1", "开发资材x3"],
  [33, "前线部队支援任务", "前衛支援任務", 15, 0, 0, 0, 0, "", ""],
  [34, "舰队决战支援任务", "艦隊決戦支援任務", 30, 0, 0, 0, 0, "", ""],
  [35, "MO作战", "MO作戦", 420, 0, 0, 240, 280, "家具箱（小）x2", "开发资材x1"],
  [36, "水上飞机基地建设", "水上機基地建設", 540, 480, 0, 200, 200, "家具箱（中）x2", "高速修复材x1"],
  [37, "东京急行", "東京急行", 165, 0, 380, 270, 0, "家具箱（小）x1", ""],
  [38, "东京急行(二)", "東京急行(弐)", 175, 420, 0, 200, 0, "家具箱（小）x1", ""],
  [39, "远洋潜水艇作战", "遠洋潜水艦作戦", 1800, 0, 0, 300, 0, "高速修复材x2", "家具箱（中）x1"],
  [40, "水上机前线运输", "水上機前線輸送", 410, 300, 300, 0, 100, "家具箱（小）x3", "高速修复材x1"],
  [41, "文莱泊地海湾警戒", "ブルネイ泊地沖哨戒", 60, 100, 0, 0, 20, "开发资材x1", "高速修复材x1"],
  [45, "铝土船团护卫", "ボーキサイト船団護衛", 200, 40, 0, 0, 220, "家具箱（中）x1", ""],
]

const FIELDS = ['id', 'name', 'nameJa', 'minutes', 'fuel', 'ammo', 'steel', 'bauxite', 'reward', 'rewardGreat']

/**
 * Reward columns have no fixed per-run amount: "高速修复材x1" in the chance
 * column drops *by chance*, the same label in the great-success column drops on
 * a great success.  Both are modelled as expected buckets per run:
 *   chance column        -> BUCKET_CHANCE      expected drops
 *   great-success column -> BUCKET_GREAT_SUCCESS expected drops
 */
const BUCKET_CHANCE = 0.5
const BUCKET_GREAT_SUCCESS = 0.6
const BUCKET_NAME = /高速修复材|高速修復材/
const OTHER_ITEM = /家具箱|开发资材|開発資材|高速建造材|改修资材/

function itemCount(text, pattern) {
  if (!text || !pattern.test(text)) return 0
  const match = /x\s*(\d+)/i.exec(text)
  return match ? Number(match[1]) || 0 : 1
}

/** Expected buckets per run from the reward columns. */
function expectedBuckets(item) {
  if (!item) return 0
  return (
    itemCount(item.reward, BUCKET_NAME) * BUCKET_CHANCE +
    itemCount(item.rewardGreat, BUCKET_NAME) * BUCKET_GREAT_SUCCESS
  )
}

/** Expected non-bucket items per run (furniture boxes, devmats, ...). */
function expectedOtherItems(item) {
  if (!item) return 0
  return (
    itemCount(item.reward, OTHER_ITEM) * BUCKET_CHANCE +
    itemCount(item.rewardGreat, OTHER_ITEM) * BUCKET_GREAT_SUCCESS
  )
}

/** Catalogue as objects, sorted by expedition id. */
function list() {
  return EXPEDITIONS.map(row => {
    const item = {}
    FIELDS.forEach((field, index) => {
      item[field] = row[index]
    })
    item.buckets = expectedBuckets(item)
    item.otherItems = expectedOtherItems(item)
    return item
  })
}

const byId = new Map(list().map(item => [item.id, item]))

function get(id) {
  return byId.get(Number(id)) || null
}

/** Total base resources of one run. */
function total(item) {
  if (!item) return 0
  return item.fuel + item.ammo + item.steel + item.bauxite
}

/** Base resources per hour, computed from the catalogue. */
function perHour(item) {
  if (!item || !item.minutes) {
    return { fuel: 0, ammo: 0, steel: 0, bauxite: 0, bucket: 0 }
  }
  const factor = 60 / item.minutes
  return {
    fuel: item.fuel * factor,
    ammo: item.ammo * factor,
    steel: item.steel * factor,
    bauxite: item.bauxite * factor,
    bucket: (item.buckets || 0) * factor,
  }
}

module.exports = {
  list,
  get,
  total,
  perHour,
  expectedBuckets,
  BUCKET_CHANCE,
  BUCKET_GREAT_SUCCESS,
  FIELDS,
  EXPEDITIONS,
}

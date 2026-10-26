'use strict'

/**
 * Ships that can mount 大発動艇 / 特大発動艇 in an expedition.
 *
 * The game's client-side data does not say which ships can carry landing craft
 * (`api_equip_type` is per ship *type* and reports 0 for every DD/CL), and the
 * rule lives on the server, so this table is transcribed from kcwiki:
 * https://zh.kcwiki.cn/wiki/大发动艇收益#搭载一览表
 *
 * Two capabilities are tracked:
 *   DAIHATSU_SHIPS  上陸用舟艇 (装备类型 24) — 大発動艇 / 特大発動艇 / 装甲艇
 *   SPECIAL_BOAT_SHIPS  特型内火艇 (装备类型 46) — 特二式内火艇 等，远征加成很低
 *
 * Names are matched exactly against the ship master's `api_name`; a remodel is a
 * different name, which is why e.g. 球磨改二丁 is listed but 球磨改 is not.
 */

const DAIHATSU_SHIPS = new Set([
  "Верный", "三日月改", "三隈改二特", "云鹰改", "云鹰改改二", "凤翔改二战", "初雪改二", "初霜改二", "千代田", "千代田改", "千代田甲",
  "千岁", "千岁改", "千岁甲", "哥特兰andra", "塔斯特司令官改", "夕张改二特", "夕暮改", "多摩改二", "大和改二重", "大潮改二", "天津风改二",
  "天雾改二丁", "如月改二", "宗谷(所有形态)", "山风改二丁", "巻云改二", "文月改二", "日进", "日进改", "日进改甲", "早潮改", "早潮改二", "早霜改二",
  "春雨改二", "最上改二特", "有明改", "朝潮改二丁", "村雨改二", "梅改", "江风改二", "浦波改二", "海风改二", "深雪改二", "清霜改二丁", "満潮改二",
  "熊野丸", "熊野丸改", "玉波改", "球磨改二丁", "瑞穗", "甘比尔湾Mk.II", "由良改二", "白雪改二", "皋月改二", "睦月改二", "矶波改二", "神威改",
  "神威改母", "神州丸", "秋津丸", "秋津丸改", "秋津洲改", "荒潮改二", "谷风丁改", "速吸改", "长门改二", "阿武隈改二", "霞改二", "霞改二乙",
  "霰改二", "鬼怒改二", "龙田改二",
])

const SPECIAL_BOAT_SHIPS = new Set([
  "Верный", "三隈改二特", "亲潮改二", "冲波改二", "凤翔改二战", "千代田", "千代田改", "千代田甲", "千岁", "千岁改", "千岁甲", "塔斯特司令官改",
  "夕张改二特", "多摩改二", "大和改二重", "大潮改二", "天雾改二丁", "山城改二", "山风改二", "山风改二丁", "扶桑改二", "文月改二", "日进改",
  "日进改甲", "早潮改二", "时雨改三", "最上改二特", "朝潮改二丁", "朝霜改二", "榛名改二丙", "浦波改二", "浦风丁改", "海风改二", "清霜改二丁",
  "満潮改二", "熊野丸改", "球磨改二丁", "瑞穗", "由良改二", "白露改二", "皋月改二", "矢矧改二", "矶波改二", "神威改", "神威改母", "神州丸",
  "秋津丸", "秋津丸改", "秋津洲改", "第百一号输送舰", "能代改二", "荒潮改二", "藤波改二", "速吸改", "长门改二", "阿武隈改二", "陆奥改二", "除丸优外所有",
  "雪风改二", "霞改二", "霞改二乙", "霰改二", "风云改二", "鬼怒改二", "黒潮改二", "龙田改二",
])

/** Can this ship mount a landing craft (大発動艇 / 特大発動艇)? */
function canCarry(name) {
  return DAIHATSU_SHIPS.has(String(name || ''))
}

/** Can this ship mount a 特型内火艇? */
function canCarrySpecialBoat(name) {
  return SPECIAL_BOAT_SHIPS.has(String(name || ''))
}

module.exports = {
  DAIHATSU_SHIPS,
  SPECIAL_BOAT_SHIPS,
  canCarry,
  canCarrySpecialBoat,
}

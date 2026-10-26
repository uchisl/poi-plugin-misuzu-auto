'use strict'

/**
 * 舰名 → 拼音首字母（小写）。
 *
 * 舰名是日文汉字，中文玩家习惯用拼音首字母检索（吹雪 → cx），所以这份映射
 * 在构建期由 pinyin-pro 对游戏母港数据里的全部舰名（api_id <= 1500）生成，
 * 运行时只是一个普通对象，不依赖任何拼音库。
 *
 * 生成方式见 tools/gen_ship_pinyin.js（不入库）。
 * 共 691 条。
 */

const INITIALS = {
  "Aquila": "aquila", "Aquila改": "aquilag", "Ark Royal": "arkroyal", "Ark Royal改": "arkroyalg",
  "Atlanta": "atlanta", "Atlanta改": "atlantag", "Bismarck": "bismarck", "Bismarck drei": "bismarckdrei",
  "Bismarck zwei": "bismarckzwei", "Bismarck改": "bismarckg", "Colorado": "colorado", "Colorado改": "coloradog",
  "Commandant Teste": "commandantteste", "Commandant Teste改": "commandanttesteg", "Conte di Cavour": "contedicavour",
  "Conte di Cavour nuovo": "contedicavournuovo", "Conte di Cavour改": "contedicavourg", "De Ruyter": "deruyter",
  "De Ruyter改": "deruyterg", "Fletcher": "fletcher", "Fletcher Mk.II": "fletchermk.ii", "Fletcher改": "fletcherg",
  "Fletcher改 Mod.2": "fletchergmod.2", "G.Garibaldi": "g.garibaldi", "G.Garibaldi改": "g.garibaldig",
  "Gambier Bay": "gambierbay", "Gambier Bay Mk.II": "gambierbaymk.ii", "Gambier Bay改": "gambierbayg",
  "Gotland": "gotland", "Gotland andra": "gotlandandra", "Gotland改": "gotlandg", "Graf Zeppelin": "grafzeppelin",
  "Graf Zeppelin改": "grafzeppeling", "Grecale": "grecale", "Grecale改": "grecaleg", "Helena": "helena",
  "Helena改": "helenag", "Honolulu": "honolulu", "Honolulu改": "honolulug", "Hornet": "hornet", "Hornet改": "hornetg",
  "Houston": "houston", "Houston改": "houstong", "Intrepid": "intrepid", "Intrepid改": "intrepidg",
  "Iowa": "iowa", "Iowa改": "iowag", "Italia": "italia", "Janus": "janus", "Janus改": "janusg", "Jervis": "jervis",
  "Jervis改": "jervisg", "Johnston": "johnston", "Johnston改": "johnstong", "L.d.S.D.d.Abruzzi": "l.d.s.d.d.abruzzi",
  "L.d.S.D.d.Abruzzi改": "l.d.s.d.d.abruzzig", "Libeccio": "libeccio", "Libeccio改": "libecciog",
  "Littorio": "littorio", "Luigi Torelli": "luigitorelli", "Luigi Torelli改": "luigitorellig", "Maestrale": "maestrale",
  "Maestrale改": "maestraleg", "Nelson": "nelson", "Nelson改": "nelsong", "Northampton": "northampton",
  "Northampton改": "northamptong", "Perth": "perth", "Perth改": "perthg", "Pola": "pola", "Pola改": "polag",
  "Prinz Eugen": "prinzeugen", "Prinz Eugen改": "prinzeugeng", "Richelieu": "richelieu", "Richelieu改": "richelieug",
  "Roma": "roma", "Roma改": "romag", "Samuel B.Roberts": "samuelb.roberts", "Samuel B.Roberts改": "samuelb.robertsg",
  "Saratoga": "saratoga", "Saratoga Mk.II": "saratogamk.ii", "Saratoga Mk.II Mod.2": "saratogamk.iimod.2",
  "Saratoga改": "saratogag", "Scamp": "scamp", "Scamp改": "scampg", "Scirocco": "scirocco", "Scirocco改": "sciroccog",
  "Sheffield": "sheffield", "Sheffield改": "sheffieldg", "South Dakota": "southdakota", "South Dakota改": "southdakotag",
  "U-511": "u-511", "U-511改": "u-511g", "UIT-25": "uit-25", "Victorious": "victorious", "Victorious改": "victoriousg",
  "Warspite": "warspite", "Warspite改": "warspiteg", "Washington": "washington", "Washington改": "washingtong",
  "Z1": "z1", "Z1 zwei": "z1zwei", "Z1改": "z1g", "Z3": "z3", "Z3 zwei": "z3zwei", "Z3改": "z3g",
  "Zara": "zara", "Zara due": "zaradue", "Zara改": "zarag", "Верный": "верный", "Гангут": "гангут",
  "Гангут два": "гангутдва", "Октябрьская революция": "октябрьскаяреволюция", "Ташкент": "ташкент",
  "Ташкент改": "ташкентg", "あきつ丸": "あきつw", "あきつ丸改": "あきつwg", "まるゆ": "まるゆ", "まるゆ改": "まるゆg", "三日月": "sry",
  "三日月改": "sryg", "三隈": "sw", "三隈改": "swg", "不知火": "bzh", "不知火改": "bzhg", "不知火改二": "bzhge", "丹陽": "dy",
  "五十鈴": "wsl", "五十鈴改": "wslg", "五十鈴改二": "wslge", "五月雨": "wyy", "五月雨改": "wyyg", "伊13": "y13", "伊13改": "y13g",
  "伊14": "y14", "伊14改": "y14g", "伊168": "y168", "伊168改": "y168g", "伊19": "y19", "伊19改": "y19g",
  "伊203": "y203", "伊203改": "y203g", "伊26": "y26", "伊26改": "y26g", "伊400": "y400", "伊400改": "y400g",
  "伊401": "y401", "伊401改": "y401g", "伊47": "y47", "伊47改": "y47g", "伊504": "y504", "伊58": "y58",
  "伊58改": "y58g", "伊8": "y8", "伊8改": "y8g", "伊勢": "ys", "伊勢改": "ysg", "伊勢改二": "ysge", "佐渡": "zd",
  "佐渡改": "zdg", "八丈": "bz", "八丈改": "bzg", "八幡丸": "bfw", "冬月": "dy", "冬月改": "dyg", "初春": "cc", "初春改": "ccg",
  "初春改二": "ccge", "初月": "cy", "初月改": "cyg", "初雪": "cx", "初雪改": "cxg", "初霜": "cs", "初霜改": "csg",
  "初霜改二": "csge", "初風": "cf", "初風改": "cfg", "利根": "lg", "利根改": "lgg", "利根改二": "lgge", "加古": "jg",
  "加古改": "jgg", "加古改二": "jgge", "加賀": "jh", "加賀改": "jhg", "加賀改二": "jhge", "加賀改二戊": "jhgew", "加賀改二護": "jhgeh",
  "北上": "bs", "北上改": "bsg", "北上改二": "bsge", "千代田": "qdt", "千代田改": "qdtg", "千代田甲": "qdtj", "千代田航": "qdth",
  "千代田航改": "qdthg", "千代田航改二": "qdthge", "千歳": "qs", "千歳改": "qsg", "千歳甲": "qsj", "千歳航": "qsh", "千歳航改": "qshg",
  "千歳航改二": "qshge", "占守": "zs", "占守改": "zsg", "卯月": "my", "卯月改": "myg", "叢雲": "cy", "叢雲改": "cyg",
  "叢雲改二": "cyge", "古鷹": "gy", "古鷹改": "gyg", "古鷹改二": "gyge", "名取": "mq", "名取改": "mqg", "吹雪": "cx",
  "吹雪改": "cxg", "吹雪改二": "cxge", "呂500": "l500", "国後": "gh", "国後改": "ghg", "夕張": "xz", "夕張改": "xzg",
  "夕張改二": "xzge", "夕張改二丁": "xzged", "夕張改二特": "xzget", "夕立": "xl", "夕立改": "xlg", "夕立改二": "xlge",
  "夕雲": "xy", "夕雲改": "xyg", "夕雲改二": "xyge", "多摩": "dm", "多摩改": "dmg", "多摩改二": "dmge", "大井": "dj",
  "大井改": "djg", "大井改二": "djge", "大和": "dh", "大和改": "dhg", "大東": "dd", "大東改": "ddg", "大淀": "dd",
  "大淀改": "ddg", "大潮": "dc", "大潮改": "dcg", "大潮改二": "dcge", "大鯨": "dj", "大鳳": "df", "大鳳改": "dfg",
  "大鷹": "dy", "大鷹改": "dyg", "大鷹改二": "dyge", "天城": "tc", "天城改": "tcg", "天津風": "tjf", "天津風改": "tjfg",
  "天霧": "tw", "天霧改": "twg", "天霧改二": "twge", "天霧改二丁": "twged", "天龍": "tl", "天龍改": "tlg", "天龍改二": "tlge",
  "如月": "ry", "如月改": "ryg", "如月改二": "ryge", "妙高": "mg", "妙高改": "mgg", "妙高改二": "mgge", "子日": "zr",
  "子日改": "zrg", "宗谷": "zg", "対馬": "dm", "対馬改": "dmg", "屋代": "wd", "屋代改": "wdg", "山城": "sc", "山城改": "scg",
  "山城改二": "scge", "山汐丸": "sxw", "山汐丸改": "sxwg", "山雲": "sy", "山雲改": "syg", "山風": "sf", "山風改": "sfg",
  "山風改二": "sfge", "山風改二丁": "sfged", "岸波": "ab", "岸波改": "abg", "峯雲": "fy", "峯雲改": "fyg", "島風": "df",
  "島風改": "dfg", "嵐": "l", "嵐改": "lg", "川内": "cn", "川内改": "cng", "川内改二": "cnge", "巻波": "jb", "巻波改": "jbg",
  "巻雲": "jy", "巻雲改": "jyg", "巻雲改二": "jyge", "平戸": "ph", "平戸改": "phg", "弥生": "ms", "弥生改": "msg",
  "御蔵": "yz", "御蔵改": "yzg", "愛宕": "ad", "愛宕改": "adg", "扶桑": "fs", "扶桑改": "fsg", "扶桑改二": "fsge",
  "択捉": "zz", "択捉改": "zzg", "摩耶": "my", "摩耶改": "myg", "摩耶改二": "myge", "敷波": "fb", "敷波改": "fbg",
  "敷波改二": "fbge", "文月": "wy", "文月改": "wyg", "文月改二": "wyge", "旗風": "qf", "旗風改": "qfg", "日向": "rx",
  "日向改": "rxg", "日向改二": "rxge", "日振": "rz", "日振改": "rzg", "日進": "rj", "日進改": "rjg", "日進甲": "rjj",
  "早波": "zb", "早波改": "zbg", "早霜": "zs", "早霜改": "zsg", "明石": "ms", "明石改": "msg", "春日丸": "crw", "春雨": "cy",
  "春雨改": "cyg", "春風": "cf", "春風改": "cfg", "昭南": "zn", "昭南改": "zng", "時津風": "sjf", "時津風改": "sjfg",
  "時雨": "sy", "時雨改": "syg", "時雨改二": "syge", "暁": "x", "暁改": "xg", "暁改二": "xge", "曙": "s", "曙改": "sg",
  "曙改二": "sge", "最上": "zs", "最上改": "zsg", "最上改二": "zsge", "最上改二特": "zsget", "有明": "ym", "有明改": "ymg",
  "望月": "wy", "望月改": "wyg", "朝潮": "cc", "朝潮改": "ccg", "朝潮改二": "ccge", "朝潮改二丁": "ccged", "朝雲": "cy",
  "朝雲改": "cyg", "朝霜": "cs", "朝霜改": "csg", "朝霜改二": "csge", "朝風": "cf", "朝風改": "cfg", "朧": "l", "朧改": "lg",
  "木曾": "mc", "木曾改": "mcg", "木曾改二": "mcge", "村雨": "cy", "村雨改": "cyg", "村雨改二": "cyge", "松": "s",
  "松改": "sg", "松輪": "sl", "松輪改": "slg", "松風": "sf", "松風改": "sfg", "桃": "t", "桃改": "tg", "梅": "m",
  "梅改": "mg", "榛名": "zm", "榛名改": "zmg", "榛名改二": "zmge", "武蔵": "wz", "武蔵改": "wzg", "武蔵改二": "wzge",
  "比叡": "br", "比叡改": "brg", "比叡改二": "brge", "比叡改二丙": "brgeb", "水無月": "swy", "水無月改": "swyg", "江風": "jf",
  "江風改": "jfg", "江風改二": "jfge", "沖波": "cb", "沖波改": "cbg", "沖波改二": "cbge", "浜波": "bb", "浜波改": "bbg",
  "浜風": "bf", "浜風乙改": "bfyg", "浜風改": "bfg", "浦波": "pb", "浦波改": "pbg", "浦風": "pf", "浦風丁改": "pfdg",
  "浦風改": "pfg", "海風": "hf", "海風改": "hfg", "海風改二": "hfge", "涼月": "ly", "涼月改": "lyg", "涼波": "lb",
  "涼波改": "lbg", "涼風": "lf", "涼風改": "lfg", "深雪": "sx", "深雪改": "sxg", "清霜": "qs", "清霜改": "qsg", "満潮": "mc",
  "満潮改": "mcg", "満潮改二": "mcge", "漣": "l", "漣改": "lg", "潮": "c", "潮改": "cg", "潮改二": "cge", "照月": "zy",
  "照月改": "zyg", "熊野": "xy", "熊野改": "xyg", "熊野改二": "xyge", "熊野航改二": "xyhge", "狭霧": "xw", "狭霧改": "xwg",
  "玉波": "yb", "玉波改": "ybg", "球磨": "qm", "球磨改": "qmg", "球磨改二": "qmge", "球磨改二丁": "qmged", "瑞穂": "rs",
  "瑞穂改": "rsg", "瑞鳳": "rf", "瑞鳳改": "rfg", "瑞鳳改二": "rfge", "瑞鳳改二乙": "rfgey", "瑞鶴": "rh", "瑞鶴改": "rhg",
  "瑞鶴改二": "rhge", "瑞鶴改二甲": "rhgej", "由良": "yl", "由良改": "ylg", "由良改二": "ylge", "白雪": "bx", "白雪改": "bxg",
  "白露": "bl", "白露改": "blg", "白露改二": "blge", "皐月": "gy", "皐月改": "gyg", "皐月改二": "gyge", "睦月": "my",
  "睦月改": "myg", "睦月改二": "myge", "矢矧": "ss", "矢矧改": "ssg", "矢矧改二": "ssge", "矢矧改二乙": "ssgey", "石垣": "sy",
  "石垣改": "syg", "磯波": "jb", "磯波改": "jbg", "磯風": "jf", "磯風乙改": "jfyg", "磯風改": "jfg", "神威": "sw",
  "神威改": "swg", "神威改母": "swgm", "神州丸": "szw", "神州丸改": "szwg", "神通": "st", "神通改": "stg", "神通改二": "stge",
  "神風": "sf", "神風改": "sfg", "神鷹": "sy", "神鷹改": "syg", "神鷹改二": "syge", "祥鳳": "xf", "祥鳳改": "xfg",
  "福江": "fj", "福江改": "fjg", "秋月": "qy", "秋月改": "qyg", "秋津洲": "qjz", "秋津洲改": "qjzg", "秋雲": "qy",
  "秋雲改": "qyg", "秋雲改二": "qyge", "秋霜": "qs", "秋霜改": "qsg", "竹": "z", "竹改": "zg", "第三〇号海防艦": "dslhhfj",
  "第三〇号海防艦改": "dslhhfjg", "第四号海防艦": "dshhfj", "第四号海防艦改": "dshhfjg", "筑摩": "zm", "筑摩改": "zmg", "筑摩改二": "zmge",
  "綾波": "lb", "綾波改": "lbg", "綾波改二": "lbge", "羽黒": "yh", "羽黒改": "yhg", "羽黒改二": "yhge", "翔鶴": "xh",
  "翔鶴改": "xhg", "翔鶴改二": "xhge", "翔鶴改二甲": "xhgej", "能代": "nd", "能代改": "ndg", "能代改二": "ndge", "舞風": "wf",
  "舞風改": "wfg", "若葉": "ry", "若葉改": "ryg", "荒潮": "hc", "荒潮改": "hcg", "荒潮改二": "hcge", "菊月": "jy",
  "菊月改": "jyg", "萩風": "qf", "萩風改": "qfg", "葛城": "gc", "葛城改": "gcg", "蒼龍": "cl", "蒼龍改": "clg", "蒼龍改二": "clge",
  "薄雲": "by", "薄雲改": "byg", "藤波": "tb", "藤波改": "tbg", "衣笠": "yl", "衣笠改": "ylg", "衣笠改二": "ylge",
  "親潮": "qc", "親潮改": "qcg", "親潮改二": "qcge", "谷風": "gf", "谷風丁改": "gfdg", "谷風改": "gfg", "赤城": "cc",
  "赤城改": "ccg", "赤城改二": "ccge", "赤城改二戊": "ccgew", "足柄": "zb", "足柄改": "zbg", "足柄改二": "zbge", "迅鯨": "xj",
  "迅鯨改": "xjg", "速吸": "sx", "速吸改": "sxg", "那智": "nz", "那智改": "nzg", "那智改二": "nzge", "那珂": "nk",
  "那珂改": "nkg", "那珂改二": "nkge", "酒匂": "jx", "酒匂改": "jxg", "野分": "yf", "野分改": "yfg", "金剛": "jg",
  "金剛改": "jgg", "金剛改二": "jgge", "金剛改二丙": "jggeb", "鈴谷": "lg", "鈴谷改": "lgg", "鈴谷改二": "lgge", "鈴谷航改二": "lghge",
  "長月": "cy", "長月改": "cyg", "長波": "cb", "長波改": "cbg", "長波改二": "cbge", "長良": "cl", "長良改": "clg",
  "長門": "cm", "長門改": "cmg", "長門改二": "cmge", "長鯨": "cj", "長鯨改": "cjg", "阿武隈": "aww", "阿武隈改": "awwg",
  "阿武隈改二": "awwge", "阿賀野": "ahy", "阿賀野改": "ahyg", "陸奥": "la", "陸奥改": "lag", "陸奥改二": "lage", "陽炎": "yy",
  "陽炎改": "yyg", "陽炎改二": "yyge", "隼鷹": "sy", "隼鷹改": "syg", "隼鷹改二": "syge", "雪風": "xf", "雪風改": "xfg",
  "雪風改二": "xfge", "雲鷹": "yy", "雲鷹改": "yyg", "雲鷹改二": "yyge", "雲龍": "yl", "雲龍改": "ylg", "雷": "l",
  "雷改": "lg", "電": "d", "電改": "dg", "霞": "x", "霞改": "xg", "霞改二": "xge", "霞改二乙": "xgey", "霧島": "wd",
  "霧島改": "wdg", "霧島改二": "wdge", "霰": "x", "霰改": "xg", "霰改二": "xge", "青葉": "qy", "青葉改": "qyg", "響": "x",
  "響改": "xg", "風雲": "fy", "風雲改": "fyg", "風雲改二": "fyge", "飛鷹": "fy", "飛鷹改": "fyg", "飛龍": "fl", "飛龍改": "flg",
  "飛龍改二": "flge", "香取": "xq", "香取改": "xqg", "高波": "gb", "高波改": "gbg", "高波改二": "gbge", "高雄": "gx",
  "高雄改": "gxg", "鬼怒": "gn", "鬼怒改": "gng", "鬼怒改二": "gnge", "鳥海": "nh", "鳥海改": "nhg", "鳥海改二": "nhge",
  "鳳翔": "fx", "鳳翔改": "fxg", "鹿島": "ld", "鹿島改": "ldg", "黒潮": "hc", "黒潮改": "hcg", "黒潮改二": "hcge",
  "龍田": "lt", "龍田改": "ltg", "龍田改二": "ltge", "龍驤": "lx", "龍驤改": "lxg", "龍驤改二": "lxge", "龍鳳": "lf",
  "龍鳳改": "lfg", "龍鳳改二": "lfge", "龍鳳改二戊": "lfgew",
}

/** 取舰名的拼音首字母，未知返回空串。 */
function initialsOf(name) {
  return INITIALS[String(name || '')] || ''
}

/** 供搜索用：命中前缀或包含都算匹配。 */
function matchesInitials(name, query) {
  const q = String(query || '').toLowerCase().replace(/\s+/g, '')
  if (!q) return true
  const initials = initialsOf(name)
  if (!initials) return false
  return initials.startsWith(q) || initials.includes(q)
}

module.exports = { INITIALS, initialsOf, matchesInitials }

'use strict'

const { deepMerge, Emitter } = require('./util')
const { log } = require('./log')
const planStore = require('./plan-store')

/**
 * Settings that were removed and must not be resurrected from an old config.
 *
 * Dotted paths are allowed, so a field that was dropped from a nested settings group can
 * be named precisely.  Without this, an old value keeps overriding the new default
 * forever: the merge is "defaults, then whatever was stored", and a stored field always
 * wins.  `safety.clickJitter` is the case that made this necessary — it was replaced by
 * `safety.clickRadius`, and its stale value kept pulling the pacing back to the old
 * behaviour on every start.
 */
const OBSOLETE_KEYS = [
  'safety.minDelay', 'safety.maxDelay', 'expedition.autoResupply',
  'coords.testX', 'coords.testY',
  'dryRun',
  'safety.clickJitter',
  'safety.jitter',
  // record-and-replay was retired; drop its settings from old configs so they do not linger
  'macros',
  'expedition.sparkle.macro',
  'expedition.sparkle.restoreMacro',
  'expedition.macros',
  'expedition.recallMacro',
  'expedition.resupplyMacro',
  'expedition.dispatchMacro',
  'expedition.useAnchors',
  'repair.dockMacro',
  'repair.resupplyMacro',
  'quest.macro',
  'sortie.macro',
  'sortie.retreatMacro',
  'build.macro',
]

/** Deep copy of plain data (objects/arrays/primitives); no cycles expected. */
function clone(value) {
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map(clone)
  const out = {}
  for (const key of Object.keys(value)) out[key] = clone(value[key])
  return out
}

/**
 * Remove the obsolete settings from an object, in place, and return it.
 *
 * Paths may be dotted (`safety.clickJitter`), so a dropped field inside a settings group
 * is removed precisely instead of by name, which would also hit an unrelated top-level
 * field that happens to share it.
 */
function dropObsolete(target) {
  if (!target || typeof target !== 'object') return target
  for (const path of OBSOLETE_KEYS) {
    const parts = path.split('.')
    let node = target
    for (let i = 0; i < parts.length - 1; i += 1) {
      node = node[parts[i]]
      if (!node || typeof node !== 'object') {
        node = null
        break
      }
    }
    if (node) delete node[parts[parts.length - 1]]
  }
  return target
}

/**
 * Every setting lives under `plugin.kanauto.*` in poi's config file so it is
 * persisted next to the game settings and survives plugin reloads.
 */
const CONFIG_ROOT = 'plugin.kanauto'

/**
 * Data keys that live in their own file rather than in poi's config.cson.
 * The quest plan cache is large and would otherwise be rewritten with every config save.
 */
const PLAN_DATA_PREFIX = 'questPlans_'

/**
 * Writes to config.cson are coalesced over this window (ms).  poi rewrites the whole file on
 * every `config.set`, so a burst of small updates (engine ticks, learned stats, quest progress)
 * is merged into one write.  Set to 0 to write immediately.
 */
const FLUSH_MS_DEFAULT = 1200
function flushInterval() {
  const raw = Number(process.env.KAN_AUTO_FLUSH_MS)
  return Number.isFinite(raw) && raw >= 0 ? raw : FLUSH_MS_DEFAULT
}

const DEFAULTS = {
  /** Master switch. Nothing clicks while this is off. */
  master: false,
  /** Global cooldown after an unexpected game state, in ms. */
  schedule: {
    enabled: false,
    from: '00:00',
    to: '23:59',
    /** 0 = Sunday ... 6 = Saturday */
    days: [0, 1, 2, 3, 4, 5, 6],
  },
  safety: {
    /**
     * Half-width, in game pixels, of the square a click is aimed inside.  The offset is
     * centre-biased, so most clicks land near the middle of the control and a few stray
     * towards its edge — a 10×10 box at the default.  Set to 0 to aim at the exact pixel.
     */
    clickRadius: 5,
    /** fraction by which the waits between steps vary around their tuned value */
    intervalSpread: 0.5,
    errorBackoff: 60000,
    stopAfterErrors: 3,
    /** move the cursor along a path instead of teleporting to the target */
    humanMove: true,
    /** stop advancing as soon as any ship is 大破 — the only guard against sinking */
    guardTaiha: true,
  },
  coords: {
    offsetX: 0,
    offsetY: 0,
    scale: 1,
  },
  expedition: {
    enabled: false,
    /** deck ids (2..4) that the plugin may use */
    fleets: [2, 3, 4],
    autoRecall: true,
    autoRedispatch: true,
    /** comma separated expedition ids the player has unlocked; empty = all */
    allowed: '',
    /** refuse to dispatch when the deck does not satisfy the expedition rules */
    checkComposition: true,
    /** when the deck fails the rules, propose a composition automatically */
    autoCompose: false,
    /** deck id -> whether that fleet should chase the great-success bonus */
    gsAssign: {},
    /**
     * 刷闪: fly 1-1 to raise morale when a great success needs sparkled ships.
     *
     * The run is driven by `sparkle-flow`, which sorts out and plays 1-1 with `sortie-flow` — the
     * same code path as a normal sortie, 大破 guard included.  No recording is needed.
     */
    sparkle: {
      enabled: false,
      /** deck used as the 1-1 sparkle fleet */
      deckId: 1,
      /** how many runs one session may take before giving up (0 = derive from morale) */
      maxRuns: 0,
      /** how many sparkled ships an expedition needs before it can go; 0 = whole fleet */
      needed: 4,
    },
    /** expedition ships must be at least this level (30 by default) */
    minLevel: 30,
    /** trip length lower bound in minutes, keeps short junk runs out of the ranking */
    minMinutes: 15,
  },
  repair: {
    enabled: false,
    /** dock | bucket */
    mode: 'dock',
    hpThreshold: 50,
    resupplyFirst: true,
  },
  practice: {
    enabled: false,
    mode: 'quest',
    questNo: 303,
    traineeIds: [],
    fixedShips: [],
    nightBattle: false,
  },
  questChain: {
    enabled: false, order: 'Bw10, Bm1, Bm2', limit: 12,
    index: 0, attempts: 0, status: '', session: 0, progress: {}, notices: [],
  },
  quest: {
    enabled: false,
    idleSortie: false,
    idleMaps: require('./quest-routes').defaults,
    idleFleets: { Bd4: 'SS/SSV=6', Bw2: 'SS/SSV=6' },
    idleTrainees: [],
    idleLimit: 60,
    /**
     * How many quests one tick may accept.
     *
     * One by default: each accept is followed by an API call that has to be verified, and
     * doing them one at a time keeps a single mis-press from cascading through the list.
     */
    maxAccept: 1,
    /**
     * Quest numbers to leave alone, separated by commas or spaces.
     *
     * Some quests cannot be finished by anything this plugin does.  The clearest case is an
     * expedition quest that demands one specific mission — 410 (Dw2) needs a 東京急行 run, so
     * accepting it while the expeditions are configured for 2/5/6 fills a slot with a quest that
     * expires unfulfilled.
     *
     * The requirement is not machine-readable: the client only sends counters, and the shipped quest
     * tables carry the condition as prose in `desc`/`memo`.  Rather than parse that text, the player
     * names the quests to skip by code or number, e.g. `Bd7, 410, 411`.
     */
    skipQuests: '',
    /**
     * Per-quest completion conditions, one per line: `410: 远征110`.
     *
     * A quest is only worth one of the six slots if this setup will actually finish it.  410 needs a
     * 東京急行 expedition, so while the fleets are running 2/5/6 it would sit in a slot until it
     * expired.  Write the requirement here and the plugin accepts the quest only when the requirement
     * holds — so it picks the quest up on the week the expeditions are switched over, instead of never.
     *
     * Condition kinds:
     *   远征N        some fleet must be assigned expedition N right now
     *   出击W-M      the sortie must target that world and map (出击1-5)
     *   补给 / 入渠   always true — the plugin resupplies and docks before every sortie
     *   演习 / 工厂 / 建造 / 开发 / 改修  — always false, not automated
     *   任意         no requirement
     *
     * Several conditions can be combined with commas; all must hold: `433: 远征110, 出击1-5`.
     * A quest with no line here has no condition, so leaving this blank keeps the old behaviour.
     */
    conditions: '',
  },
  sortie: {
    enabled: false,
    lbas: {},
    mapId: '1-1',
    /**
     * Which world (海域) the map belongs to: 1-7.
     *
     * The 海域選択 screen has a row of seven world tabs, and the map cards below show whichever world
     * is selected.  Without this the flow picked a card in whatever world happened to be showing, which
     * could be any of them depending on the previous sortie.
     */
    world: 1,
    /**
     * 0-based position of the map inside its world, so 0 is x-1.
     *
     * The list has two layouts — a 2×2 grid on the first page, a single column afterwards —
     * so an index is clearer than a page and row, and `sortie-ui` maps it to a point.
     */
    mapIndex: 0,
    /**
     * Ship names to farm.  When one of them drops, the run retreats and stops.
     *
     * Matched as a substring against the dropped ship's name, so `初霜` also catches 初霜改 and
     * 初霜改二.  Empty means "never stop for a drop".
     */
    dropTargets: '',
    /**
     * Repair a ship before sortieing when its HP is below this percentage.
     *
     * A percentage rather than a fraction because that is how the player thinks about it and how the
     * game shows it.  0 disables the pre-sortie repair entirely.
     *
     * Deliberately separate from `repair.hpThreshold`: that one belongs to the standalone 修理 task,
     * which tidies the whole roster on its own schedule.  This one is about the fleet that is about to
     * sail, and wanting them different is normal — a high bar for a farming fleet, a low one for a
     * throwaway.
     */
    repairBelow: 50,
    /**
     * Per-ship repair thresholds, keyed by ship id, in percent.
     *
     * Overrides `repairBelow` for individual ships; a ship not listed here uses the fleet value.
     * A value of 0 means "never repair this ship before a sortie".  Used when rotation is off;
     * when rotation is on, each entry carries its own `repairPerShip` instead.
     */
    repairPerShip: {},
    /**
     * Use 高速修復材 (instant repair) for the pre-sortie repairs.
     *
     * On: the repair finishes immediately and the sortie starts.
     * Off: the ship is put in the dock and the run *waits* for the timer, which can be hours.  That is
     * a real choice — the buckets are a finite resource — so it is the player's call, not a hard-coded
     * convenience.  When off, the flow also stops calling it a failure: waiting is the plan.
     */
    useBucket: true,
    /**
     * Repair-time threshold in minutes, on top of `useBucket`.
     *
     * When greater than 0, the choice of bucket vs. natural repair is made per ship by its repair
     * time: a ship whose repair takes at least this many minutes is finished instantly with a
     * bucket, while a quicker repair is left to run on the game timer and the run waits for it.
     * This is the "省桶" lever — short repairs finish on their own, buckets are saved for the long
     * ones. 0 disables the split and restores the all-or-nothing `useBucket` behaviour.
     */
    bucketRepairMinutes: 0,
    /**
     * Refuse to sortie when fewer than this many ship slots are free.  0 disables the check.
     *
     * A drop that arrives with a full roster is simply lost, and a run farming a particular ship then
     * reports success having gained nothing. Five is a safe default; 0 is for players who would rather
     * keep going and clean up later.
     */
    minFreeSlots: 5,
    fleet: 1,
    /**
     * Fleet rotation order.
     *
     * When more than one fleet is listed, a fleet that cannot sail — morale too low, or a ship still
     * under repair — hands the run to the next one in this order.  Empty means "only `fleet`", which is
     * exactly the old behaviour.
     */
    fleets: [],
    /**
     * Ordered rotation entries, the shape the 添加式 UI writes.
     *
     * Each entry is `{ deckId, preset }`; `preset` is a saved 编成方案 name, empty means
     * "sail as this fleet currently is".  The same fleet may appear more than once with
     * different presets, so a damaged heavy composition can fall back to a light one.
     * `fleets` / `fleetPresets` above remain for compatibility and are folded into this
     * list when this one is empty.
     */
    rotation: [],
    /**
     * Which saved 编成方案 to rebuild each rotated fleet from, keyed by fleet id.
     *
     * A preset is a composition, not a tab: the name is loaded and applied to whatever fleet it is
     * attached to here.  A fleet without an entry sails as it is.
     */
    fleetPresets: {},
    /** 1 単縦 / 2 複縦 / 3 輪形 / 4 梯形 / 5 単横 */
    formation: 1,
    runs: 10,
    moraleMin: 49,
    /**
     * Per-node plan, one entry per battle node, in visit order.
     *
     * Each node carries its own formation, night-battle switch and 拉烟 switch, because the right
     * answer changes as a run goes on: the first node is worth leaving cheaply, the boss node is
     * worth a night battle and the best formation for it.  Six entries covers ordinary maps —
     * measured assumption, not a rule: almost nothing runs past six fights.
     *
     * `night` and `smoke` are deliberately not defaulted to `true` anywhere.  Whether to take a
     * night battle or burn smoke depends on the map and on what the run is for, and a wrong guess
     * either wastes ammunition or skips a kill, so it is the player's call every time.
     */
    nodes: [
      { formation: 1, night: false, smoke: false },
      { formation: 1, night: false, smoke: false },
      { formation: 1, night: false, smoke: false },
      { formation: 1, night: false, smoke: false },
      { formation: 1, night: false, smoke: false },
      { formation: 1, night: false, smoke: false },
    ],
    /** how many of the six entries are actually used before the run stops */
    nodeBudget: 6,
    /**
     * Resupply before leaving port.
     *
     * On by default: a ship that is a percent short sails a percent short, and over a session that
     * drift turns into an unexplained retreat.  Turning it off is for the case where the player is
     * managing fuel by hand.
     */
    autoResupply: true,
    /**
     * 能動分岐（能動分岐）: the branch points where the player picks a direction.
     *
     * The game decides when one appears — it is a property of the map cell, announced in
     * `api_req_map/next` as `api_cell_data.api_event_id` — so "have we arrived at one?" is read
     * from the API rather than guessed from the screen.  *Which* direction to take is not in any
     * packet: it is the player's decision, and it is made by pressing a button on the map.
     *
     * So each entry is "at this cell, press here".  `cell` is the cell the client reported, and
     * `x`/`y` are game coordinates (1200x720) of the direction button to press.  Matching on the
     * cell rather than "the first branch point seen" means a map with two of them can be steered
     * differently at each, and a map whose cells shift cannot silently press the wrong way.
     *
     * Continuous quests do not need this block: the brainoff plan already names the route it was
     * simulated along (`routeChoices`), and the sortie flow presses the target node's coordinate
     * from `branch-coords` automatically.  These manual points are the fallback for sorties with
     * no planned route (or when the plan's direction cannot be applied at the live branch).
     */
    branch: {
      enabled: false,
      /** one entry per branch point: { cell, x, y } */
      points: [],
    },
    /**
     * Retreat after this many battles (0 = never).
     *
     * The player's rule: some runs are worth exactly N fights and no more — a drop hunt that is
     * only worth the first node, or a map whose later nodes cost more than they return.  Retreating
     * is the ordinary 撤退 press, so it costs nothing and returns the fleet to port cleanly.
     *
     * `node` counts the fights already finished in this run, so 1 means "fight once, then home".
     */
    retreatAfterNode: 0,
    /**
     * Stop the sortie task after the boss has been reached or graded.
     *
     * `rank` is one of `off` (no check), `arrive` (the final fight of the map, any grade), `B`, `A`
     * or `S`.  `count` is how many qualifying boss fights end the automation, so `S` + `2` means
     * "keep sortieing until two boss S ranks have been scored, then switch the task off".
     *
     * Only a cell the client marks as the boss (`api_event_id === 5` on a map packet) counts —
     * neither the final fight of a run nor a 道中 retreat is a substitute.  The grade comes from the
     * client's `battleresult` packet, not from the screen.
     */
    bossStop: { rank: 'off', count: 1 },
  },
  /**
   * 偷资源（刷喷火）
   *
   * One 2-1 sortie, one fight, then 進撃 — and when the compass appears the page is reloaded instead of
   * the dial being turned.  The player's measurement: the resource node's reward has already been
   * credited by then, so the loot stays and the second battle never happens.  The cost is a fresh login
   * every cycle, which the flow does itself.
   *
   * Off by default and behind its own switch: it reloads the whole game page, which is a heavier action
   * than anything else in the plugin, and it is only worth doing on purpose.
   */
  farm: {
    enabled: false,
    /** how many cycles to run; 0 means keep going until stopped */
    maxCycles: 0,
  },
  /**
   * 開發 / 建造 / 解体的日常链（Fd1–Fd5）。
   *
   * One switch: the chain runs Fd1→Fd5 in order and turns itself off when the last step
   * completes.
   */
  dailyCraft: {
    enabled: false,
  },
  /**
   * 刷资材（特殊出击）
   *
   * The same compass-reload trick as 刷喷火, but on the fixed 2-4 map: turn the first dial after the
   * first fight, let the resource node settle, and reload when the second dial appears.  Kept as a
   * separate switch and counter so the two special sorties can be configured independently.
   */
  farmMaterials: {
    enabled: false,
    maxCycles: 0,
  },
  /**
   * Standalone 刷闪: grind 1-1 to sparkle a fleet that is not going on an expedition — a map
   * fleet, say.  The expedition side has its own switch under `expedition.sparkle`, because the
   * two have different targets: this one sparkles a chosen deck completely, that one sparkles
   * just enough ships for a great success.
   */
  sparkle: {
    enabled: false,
    /** deck to sparkle */
    fleet: 1,
    /** hard cap on 1-1 runs per session (0 = no cap) */
    runs: 0,
    /** stop once this many ships are sparkled (0 = the whole fleet) */
    needed: 0,
    /**
     * Morale to grind each ship to.
     *
     * 50 is the 闪 threshold.  Grinding past it is worth it for a long expedition: 闪 lasts
     * longer the higher it started, so 85 survives a run that would wear off from 50.  The
     * flow never predicts how many runs that takes — it re-reads morale after each run.
     */
    moraleTarget: 50,
  },
  build: {
    enabled: false,
    shipFuel: 30,
    shipAmmo: 30,
    shipSteel: 30,
    shipBauxite: 30,
    devFuel: 10,
    devAmmo: 10,
    devSteel: 10,
    devBauxite: 10,
  },
  modernize: {
    enabled: false,
    /** all | firepower | torpedo | antiAir | armor */
    category: 'all',
    /** queue | fleets | all */
    scope: 'queue',
    targetIds: [],
    lockedTargetsOnly: true,
    maxFodderLevel: 1,
    protectSingleCopy: true,
    excludeMaruyu: true,
    minBatchSize: 1,
    onlyCategoryFodder: false,
  },
}

class Settings {
  constructor() {
    this.emitter = new Emitter()
    this.cache = null
    /** same-session overlay for `readData`/`writeData` */
    this.dataOverlay = {}
    /** pending `config.set` calls, coalesced by `flush()` */
    this.pending = new Map()
    this.timer = null
    /** quest plans from older configs are moved out of config.cson once */
    this.legacyPlansChecked = false
  }

  get config() {
    // `window.config` is poi's own configuration wrapper (electron-config)
    return (typeof window !== 'undefined' && window.config) || null
  }

  /**
   * Queue a config write; it is flushed after FLUSH_MS, or immediately by flush().
   * Values are cloned at call time so a later mutation of the caller's object cannot leak in.
   */
  scheduleSet(path, value) {
    if (!this.config) return
    this.pending.set(path, clone(value))
    const wait = flushInterval()
    if (wait <= 0) {
      this.flush()
      return
    }
    if (this.timer) return
    const schedule = typeof window !== 'undefined' && typeof window.setTimeout === 'function'
      ? window.setTimeout.bind(window)
      : setTimeout
    this.timer = schedule(() => {
      this.timer = null
      this.flush()
    }, wait)
    if (this.timer && typeof this.timer.unref === 'function') this.timer.unref()
  }

  /** Write all pending values to poi's config now.  Safe to call when nothing is pending. */
  flush() {
    if (this.timer) {
      const cancel = typeof window !== 'undefined' && typeof window.clearTimeout === 'function'
        ? window.clearTimeout.bind(window)
        : clearTimeout
      cancel(this.timer)
      this.timer = null
    }
    const cfg = this.config
    if (!cfg || !this.pending.size) return false
    const entries = Array.from(this.pending.entries())
    this.pending.clear()
    let ok = true
    for (const [path, value] of entries) {
      try {
        cfg.set(path, value)
      } catch (err) {
        ok = false
        log.error(`保存配置失败（${path}）：${err && err.message}`)
      }
    }
    return ok
  }

  read() {
    this.flush()
    const cfg = this.config
    let stored = {}
    if (cfg) {
      try {
        stored = cfg.get(`${CONFIG_ROOT}.settings`, {}) || {}
      } catch (err) {
        log.warn(`读取配置失败：${err && err.message}`)
        stored = {}
      }
    }
    // The stored object comes through @electron/remote and is read-only, so work on a
    // copy.  Obsolete keys are dropped rather than merged back, otherwise a field that
    // was removed lives on in the saved config and keeps shadowing its replacement.
    const storedCopy = dropObsolete(clone(stored && typeof stored === 'object' ? stored : {}))
    if (cfg && storedCopy.quest && storedCopy.quest.idleSortie === undefined) {
      try {
        const root = window.APPDATA_PATH || (process.env.APPDATA && require('path').join(process.env.APPDATA, 'poi'))
        require('./quest-routes').importProfile(storedCopy.quest, root)
      } catch (err) {
        log.warn('未能导入空闲出击设置：' + err.message)
      }
    }
    this.cache = dropObsolete(deepMerge(DEFAULTS, storedCopy))
    // Write the cleaned result back, so the obsolete fields are gone from the file too
    // and not just from this process.  Best effort: reading settings must never fail
    // because the config could not be written.
    if (cfg && stored && typeof stored === 'object' && JSON.stringify(stored) !== JSON.stringify(this.cache)) {
      try {
        this.scheduleSet(`${CONFIG_ROOT}.settings`, this.cache)
      } catch (err) {
        log.warn(`写回清理后的配置失败：${err && err.message}`)
      }
    }
    return this.cache
  }

  get() {
    if (!this.cache) this.read()
    return this.cache
  }

  /** Replace the whole settings object (used by the panel on every edit). */
  save(next) {
    // The panel hands back whatever it was given at mount, so a screen that was opened
    // before an upgrade would otherwise write the old field layout straight back in.
    this.cache = dropObsolete(deepMerge(DEFAULTS, next))
    const cfg = this.config
    if (cfg) {
      try {
        this.scheduleSet(`${CONFIG_ROOT}.settings`, this.cache)
      } catch (err) {
        log.error(`保存配置失败：${err && err.message}`)
      }
    }
    this.emitter.emit(this.cache)
    return this.cache
  }

  /**
   * Update helper: `update(s => ({...s, master: true}))`.
   *
   * The callback receives a *copy* of the current settings and must return the
   * complete next object (spread the input).  It is intentionally NOT merged back
   * into the current object: merging would make deletions impossible, e.g.
   * unchecking a per-deck flag deletes its key, and a key-by-key merge would
   * simply restore it.
   */
  update(fn) {
    const current = this.get()
    const produced = fn(deepMerge({}, current))
    return this.save(produced && typeof produced === 'object' ? produced : current)
  }

  /**
   * Move any `questPlans_*` entries left in config.cson into the plan file once.
   * They are large, so leaving them in the config would keep every rewrite expensive.
   */
  migrateLegacyPlans() {
    if (this.legacyPlansChecked) return
    this.legacyPlansChecked = true
    const cfg = this.config
    if (!cfg) return
    try {
      const root = cfg.get(CONFIG_ROOT) || {}
      for (const key of Object.keys(root)) {
        if (!key.startsWith(PLAN_DATA_PREFIX)) continue
        const short = key.slice(PLAN_DATA_PREFIX.length)
        if (!planStore.has(short)) {
          try {
            planStore.write(short, root[key])
          } catch (err) {
            log.warn(`迁移方案缓存失败（${short}）：${err && err.message}`)
            continue
          }
        }
        try {
          if (typeof cfg.delete === 'function') cfg.delete(`${CONFIG_ROOT}.${key}`)
        } catch (err) {
          log.warn(`清理旧方案缓存失败（${short}）：${err && err.message}`)
        }
      }
    } catch (err) {
      log.warn(`检查旧方案缓存失败：${err && err.message}`)
    }
  }

  /**
   * Persist arbitrary data outside the settings tree (learned stats, presets).
   *
   * poi's config object lives in the main process behind `@electron/remote`, and
   * a `get()` issued right after `set()` can still observe the previous value.
   * The overlay below keeps same-session reads consistent; the config file is
   * the source of truth on the next start.
   */
  readData(key, fallback = null) {
    if (key in this.dataOverlay) return this.dataOverlay[key]
    if (key.startsWith(PLAN_DATA_PREFIX)) {
      this.migrateLegacyPlans()
      try {
        const value = planStore.read(key.slice(PLAN_DATA_PREFIX.length), fallback)
        this.dataOverlay[key] = value
        return value
      } catch (err) {
        log.warn(`读取方案缓存失败：${err && err.message}`)
        return fallback
      }
    }
    const cfg = this.config
    if (!cfg) return fallback
    try {
      const value = cfg.get(`${CONFIG_ROOT}.${key}`, fallback)
      // Values come back through @electron/remote, which hands over a read-only
      // facade of the object living in the main process.  Callers mutate what they
      // read (learned stats, preset maps), so hand out a plain deep copy.
      const copy = clone(value)
      this.dataOverlay[key] = copy
      return copy
    } catch (_) {
      return fallback
    }
  }

  writeData(key, value) {
    this.dataOverlay[key] = value
    if (key.startsWith(PLAN_DATA_PREFIX)) {
      this.migrateLegacyPlans()
      try {
        planStore.write(key.slice(PLAN_DATA_PREFIX.length), value)
      } catch (err) {
        log.error(`保存方案缓存失败：${err && err.message}`)
      }
      return
    }
    const cfg = this.config
    if (!cfg) return
    try {
      this.scheduleSet(`${CONFIG_ROOT}.${key}`, value)
    } catch (err) {
      log.error(`保存 ${key} 失败：${err && err.message}`)
    }
  }

  subscribe(fn) {
    return this.emitter.subscribe(fn)
  }
}

module.exports = { settings: new Settings(), Settings, DEFAULTS, CONFIG_ROOT }

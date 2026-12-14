'use strict'

/**
 * The sortie decision rules, with no clicking in them.
 *
 * A sortie is a loop of "fight, then decide", and the decision is where the danger is: the
 * only way to lose a ship is to advance while something is 大破.  Keeping that decision
 * pure means it can be tested exhaustively — the cases below cover every combination the
 * client can report, and the answer for a 大破 fleet is always "retreat", with no setting
 * able to override it.
 *
 * The vocabulary follows 非提助手: `advance` / `retreat` / `night` / `day` / `finished`.
 */

const guard = require('./guard')

/**
 * Most maps do not run past six battle nodes, so this is the ceiling a run is given unless the
 * caller says otherwise.  It is a stop, not a prediction.
 */
const MAX_BATTLE_NODES = 6

const BATTLE = {
  /** no battle has been reported yet on this sortie */
  none: 'none',
  /** a battle result arrived and the fleet is still at sea */
  fought: 'fought',
}

/**
 * What to do after a battle.
 *
 * @param {object} input
 *   `ships` — the fleet `[{name, hp, maxHp}]`
 *   `fought` — whether a battle result has been seen since the last advance
 *   `runsLeft` — how many more node fights are wanted (Infinity for "until retreat")
 *   `guardTaiha` — settings.safety.guardTaiha; only `false` disables the retreat rule
 *   `damagedOnly` — treat any ship below full HP as a reason to turn back
 * @returns {{action: string, reason: string, taiha?: Array}}
 */
function decideAfterBattle(input = {}) {
  const ships = input.ships || []
  const taihaOn = input.guardTaiha !== false

  // The guard comes first and overrides everything else.  `guardTaiha === false` is
  // honoured because it is a deliberate setting, but it is the only thing that can turn
  // this off.
  if (taihaOn) {
    const check = guard.findTaiha(ships)
    if (!check.ok) {
      return {
        action: 'retreat',
        reason: `大破：${guard.describe(check.taiha)}`,
        taiha: check.taiha,
      }
    }
  }

  if (input.damagedOnly) {
    const hurt = ships.filter(ship => Number(ship.hp) < Number(ship.maxHp))
    if (hurt.length) {
      return { action: 'retreat', reason: `有小破以上舰娘 ${hurt.length} 艘` }
    }
  }

  const runsLeft = input.runsLeft === undefined ? Infinity : Number(input.runsLeft)
  if (runsLeft <= 0) return { action: 'retreat', reason: '已达到目标节点数' }

  if (!input.fought) return { action: 'advance', reason: '还没打，先打一场' }
  return { action: 'advance', reason: '舰队状态良好，继续进击' }
}

/**
 * Night battle policy.
 *
 * Where a night battle is worth taking depends on what the run is for, and the two cases differ
 * enough to be named rather than expressed as a boolean:
 *
 *   `sparkle` — always take it.  The goal is morale, and a night battle is a second fight: a
 *               second S rank and a second shot at MVP, which is worth more than the −2 the night
 *               costs.  Still refused on 大破, because that is how ships sink.
 *   `nodes`   — take it from the second battle node onward.  The first node of a map is the one
 *               the fleet is most likely to walk away from cheaply; the later ones are where the
 *               drop and the boss live, so a night battle there adds a real chance at a kill.
 *   `never`   — never.
 *
 * A policy is read as `{ mode, fromNode }`; `fromNode` defaults to 2 for `nodes`.
 */
const NIGHT_POLICY = {
  sparkle: { mode: 'sparkle' },
  nodes: { mode: 'nodes', fromNode: 2 },
  never: { mode: 'never' },
}

/**
 * Should the night battle be fought at this node?
 *
 * Note what `taiha` does *not* do here.  A 大破 fleet may take the night battle — the night is part of
 * the engagement already under way, not a new one.  The absolute rule about 大破 is that it must never
 * *advance*, and that lives in `decideAfterBattle`.  Confusing the two made sparkling decline the
 * night battle whenever anything was 大破, which threw away the second S rank and MVP chance the
 * sparkling policy exists for.
 *
 * @param {{policy?: object|string, node?: number, taiha?: boolean, wantsNight?: boolean}} options
 *   `policy` — one of `NIGHT_POLICY`, or a setting name; defaults to `nodes`
 *   `node` — which battle node this is, counting from 1
 *   `taiha` — recorded for the caller's log; it does not change the answer (see above)
 *   `wantsNight` — legacy boolean, `false` means never
 * @returns {{action: 'night'|'noNight', reason: string}}
 */
function decideNightFight(options = {}) {
  // A 大破 does *not* rule out the night battle, and this is worth stating plainly because it is the
  // opposite of what the same rule means one step later.
  //
  // The night battle happens inside the same engagement as the day battle, so the fleet is already
  // committed: taking the night does not risk a sinking that declining would avoid.  What sinks a ship
  // is *advancing* while 大破 — committing the same fleet to a fresh engagement.  So 大破 forbids
  // 進撃 (see `decideAfterBattle`, where the guard is absolute) and does not forbid 夜戦; the decision
  // here is left to the player's per-node setting.
  //
  // The one thing this function still has to honour is an explicit "no night" from the caller.
  if (options.wantsNight === false) return { action: 'noNight', reason: '设置不夜战' }

  // No policy means no night battle.  This is deliberately *not* defaulted: whether a night
  // battle is worth taking depends on the map and on why the run is happening, and guessing
  // wrong either wastes ammunition on 1-1 or skips the boss kill on a real map.  The player picks
  // it on the sortie screen; until they do, the safe answer is to decline.
  const policy =
    typeof options.policy === 'string'
      ? NIGHT_POLICY[options.policy] || { mode: options.policy }
      : options.policy
  if (!policy || !policy.mode) {
    return { action: 'noNight', reason: '未设置夜战策略，默认不进夜战' }
  }

  if (policy.mode === 'bossOnly') {
    return options.boss ? { action: 'night', reason: '任务 Boss 夜战' } : { action: 'noNight', reason: '任务道中不夜战' }
  }
  if (policy.mode === 'never') return { action: 'noNight', reason: '策略：不夜战' }
  if (policy.mode === 'sparkle') return { action: 'night', reason: '刷闪策略：进夜战（多一次 S 胜/MVP）' }

  const node = Number(options.node) || 1

  // Per-node plan: the player ticks 夜战 for the particular nodes they want it on.  Reading the
  // entry directly keeps the decision auditable - "node 3 was ticked" is easier to check than a
  // rule about ranges.
  if (policy.mode === 'perNode') {
    const plan = policy.nodes || options.nodes || []
    const entry = plan[node - 1]
    if (!entry) {
      return { action: 'noNight', reason: `策略：没有第 ${node} 点的设置，不进夜战` }
    }
    if (entry.night === true) return { action: 'night', reason: `策略：第 ${node} 点已勾选夜战` }
    return { action: 'noNight', reason: `策略：第 ${node} 点未勾选夜战` }
  }

  const fromNode = Number(policy.fromNode) || 2
  if (node < fromNode) {
    return { action: 'noNight', reason: `策略：第 ${node} 点不进夜战（从第 ${fromNode} 点起）` }
  }
  return { action: 'night', reason: `策略：第 ${node} 点进夜战` }
}

/**
 * The formation to use at a node, from the per-node plan.
 *
 * Falls back to the single `formation` setting so an older configuration keeps working.
 * A caller may force one formation for the whole run — the two resource runs do this so a saved
 * ordinary plan cannot make 2-1 or 2-4 sail with anything but 単縦陣.
 *
 * @param {{nodes?: Array, formation?: number, forceFormation?: boolean}} options
 * @param {number} node 1-based battle node
 * @returns {number} formation id 1-5
 */
function formationForNode(options = {}, node) {
  if (options.forceFormation === true) return Number(options.formation) || 1
  const plan = options.nodes || []
  const entry = plan[Number(node) - 1]
  if (entry && Number(entry.formation) >= 1) return Number(entry.formation)
  return Number(options.formation) || 1
}

/**
 * Should 拉烟 be pressed before the formation at this node?
 *
 * Normal sorties use the per-node tick (`sortie.nodes[n-1].smoke`).  A caller can force it on
 * (2-4 刷资材 always smokes) or force it off (2-1 刷喷火 keeps its old no-smoke behaviour) with an
 * explicit `options.smoke`; that override wins over the saved plan.
 *
 * @param {{nodes?: Array, smoke?: boolean}} options
 * @param {number} node 1-based battle node
 * @returns {boolean}
 */
function smokeForNode(options = {}, node) {
  if (options.smoke === true) return true
  if (options.smoke === false) return false
  const entry = (options.nodes || [])[Number(node) - 1]
  return !!(entry && entry.smoke === true)
}
/**
 * Should the sortie be started at all?
 *
 * Checked before the first click, so a fleet that is already 大破 never leaves port.
 *
 * @param {object} input `ships`, `minCond`, `supplyRatio`, `runsDone`, `runsWanted`
 */
function decideBeforeSortie(input = {}) {
  const ships = input.ships || []
  if (!ships.length) return { action: 'skip', reason: '舰队是空的' }

  const check = guard.findTaiha(ships)
  if (!check.ok) return { action: 'skip', reason: `出击前已是大破：${guard.describe(check.taiha)}` }

  // Morale: the fleet's *lowest* ship against the floor the player set.
  //
  // `minCond` is a reading — the worst morale currently in the fleet — and `condFloor` is the setting.
  // Comparing the reading against its own default made the check always fail: 45 < 49, so a fleet at
  // 45 was refused even though the player had set the limit at 40.  The default belongs on the setting
  // side only.
  const minCond = Number(input.minCond)
  const floor = Number(input.condFloor) || 0
  if (Number.isFinite(minCond) && floor > 0 && minCond < floor) {
    return { action: 'skip', reason: `士气不足（最低 ${minCond}，下限 ${floor}）` }
  }

  if (Number(input.runsWanted) > 0 && Number(input.runsDone) >= Number(input.runsWanted)) {
    return { action: 'done', reason: '已达到出击次数' }
  }

  return { action: 'sortie', reason: '条件满足，出击' }
}

/**
 * Ships of a deck that are sitting in a dock right now.
 *
 * A docked ship cannot sail whatever its HP says: the client refuses the whole sortie, and a flow that
 * presses 出撃 anyway waits for a 舰队选择 screen that never appears.  That is a different question from
 * 大破 — which is why it is not part of `decideBeforeSortie`, whose input already has the docked ships
 * filtered out.
 *
 * Pure: `ships` are the fleet's ships (`{id, name}`), `docks` are poi's dock records (`{id, shipId}`).
 *
 * @param {Array<{id: number, name?: string}>} ships
 * @param {Array<{id: number, shipId: number}>} docks
 * @returns {Array<object>} the docked ships, each carrying the `slot` it occupies
 */
function dockedInFleet(ships, docks) {
  const slotOf = new Map()
  for (const dock of docks || []) {
    const shipId = Number(dock && dock.shipId)
    if (shipId) slotOf.set(shipId, Number(dock.id) || 0)
  }
  return (ships || [])
    .filter(ship => slotOf.has(Number(ship.id)))
    .map(ship => ({ ...ship, slot: slotOf.get(Number(ship.id)) }))
}

module.exports = { BATTLE, MAX_BATTLE_NODES, NIGHT_POLICY, decideAfterBattle, decideNightFight, decideBeforeSortie, dockedInFleet, formationForNode, smokeForNode }

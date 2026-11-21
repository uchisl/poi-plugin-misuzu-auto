'use strict'

/**
 * 刷闪 by actually flying 1-1, one ship at a time.
 *
 * The loop a player runs by hand: put the ship to be sparkled in the flagship slot, fill the
 * rest with throwaway destroyers, fly 1-1 twice, come home, check morale, repeat.  Only the
 * flagship gains morale — the escorts lose it — so a fleet is never ground together, and a ship
 * below 40 morale is left to recover instead of being sent out to get more tired.
 *
 * Everything it needs already exists: `sortie-flow` flies the map and its 大破 guard owns every
 * advance; `formation-flow` applies the composition.  This module is the bookkeeping between
 * them.
 */

const poi = require('./poi')
const domain = require('./domain')
const guard = require('./guard')
const sortieFlow = require('./sortie-flow')
const sparkleRun = require('./sparkle-run')
const { log } = require('./log')
const { sleep } = require('./util')

let busy = false

/** Is a sparkle run in progress? */
function isBusy() {
  return busy
}

/**
 * The fleet's ships with the morale the planning needs.
 *
 * Morale comes from poi's store rather than a battle packet: it is only ever consulted *between*
 * runs, which is when that snapshot is current.  (During a battle it is stale — the same reason
 * HP is read from the battle response — but sparkling never needs it then.)
 *
 * @param {number} deckId
 */
function fleetShips(deckId) {
  const pool = domain.candidateShips()
  const yomiOf = new Map(pool.map(ship => [Number(ship.id), ship.yomi || '']))
  return domain.getDeckShips(deckId).map(ship => ({
    id: Number(ship.api_id),
    name: ship.name || `#${ship.api_id}`,
    // the hull reading, so escort selection can avoid putting the same ship in twice
    yomi: yomiOf.get(Number(ship.api_id)) || '',
    cond: Number(ship.api_cond) || 0,
    hp: Number(ship.api_nowhp) || 0,
    maxHp: Number(ship.api_maxhp) || 0,
    api_lv: Number(ship.api_lv) || 0,
    api_stype: Number(ship.api_stype) || 0,
  }))
}

/** One ship's current state, by roster id. */
function shipById(id) {
  const target = Number(id)
  const roster = poi.getShips() || {}
  const ship = roster[target] || roster[String(target)]
  if (!ship) return null
  const list = domain.candidateShips().find(item => Number(item.id) === target)
  return {
    id: target,
    name: (list && list.name) || ship.api_name || `#${target}`,
    yomi: (list && list.yomi) || '',
    cond: Number(ship.api_cond) || 0,
    hp: Number(ship.api_nowhp) || 0,
    maxHp: Number(ship.api_maxhp) || 0,
    api_lv: Number(ship.api_lv) || 0,
    api_stype: (list && list.api_stype) || 0,
  }
}

/**
 * Sparkle a list of ships, one at a time, by flying 1-1 with each as flagship.
 *
 * @param {object} options
 *   `deckId`       the deck used as the 1-1 fleet (composition is applied here)
 *   `shipIds`      ships to sparkle, in the order to work through them
 *   `needed`       stop once this many *additional* ships are sparkled (0 = finish the list)
 *   `runs`         hard cap on total sorties (0 = derived from morale)
 *   `maxEscortLevel`  cap on escort levels, so cheap ships soak the damage
 *   `manual`       pass through the master switch
 *   `onRun`        called after each sortie
 * @returns {Promise<object>}
 */
async function run(options = {}) {
  if (busy) return { ok: false, reason: '刷闪已在执行' }
  if (sortieFlow.isBusy()) return { ok: false, reason: '出击流程正在执行' }

  const deckId = Number(options.deckId) || 1
  const maxRuns = Math.max(0, Number(options.runs) || 0)
  const needed = Math.max(0, Number(options.needed) || 0)
  // Morale to reach. 50 is 闪; a caller can ask for more, because 闪 lasts longer the higher
  // it started and a long expedition is worth grinding past the threshold.
  const goal = Number(options.moraleTarget) || sparkleRun.SPARKLE_COND

  // Which ships to work on.  When the caller names them, use that order; otherwise take the
  // fleet's own unsparkled ships, worst off first.
  let queue = Array.isArray(options.shipIds) && options.shipIds.length
    ? options.shipIds.map(shipById).filter(Boolean)
    : sparkleRun.targets(fleetShips(deckId), { target: goal })

  busy = true
  const trail = []
  let runs = 0
  // held outside the try so the finally can put the deck back even on a throw
  let deckBackup = null
  try {
    // Drop anything already sparkled or too tired, before spending a single click.
    const skippedTired = queue.filter(ship => !sparkleRun.canGrind(ship, goal) && !sparkleRun.isSparkled(ship, goal))
    queue = queue.filter(ship => sparkleRun.canGrind(ship, goal))
    if (skippedTired.length) {
      log.info(`刷闪跳过 ${skippedTired.length} 艘（士气低于 ${sparkleRun.GRINDABLE_COND}，需自然回复）：${skippedTired.map(ship => `${ship.name} ${ship.cond}`).join('、')}`)
    }
    if (!queue.length) {
      return {
        ok: true,
        action: 'done',
        runs: 0,
        reason: skippedTired.length
          ? `没有可刷闪的舰娘；${skippedTired.length} 艘士气不足，需等待自然回复`
          : '没有需要刷闪的舰娘',
        waiting: skippedTired,
        trail,
      }
    }

    // Sparkling overwrites the deck, so the deck as it stands is recorded first and put back when
    // the session ends - including when it ends badly.  Without this a six-ship fleet came out of a
    // session as one ship.
    deckBackup = require('./sparkle-backup').snapshot(deckId)
    if (deckBackup) {
      require('./apply-fleet').saveBackup(deckId, deckBackup)
      log.info(`已记录第 ${deckId} 舰队原编队：${deckBackup.ships.filter(Boolean).length} 艘，刷完后恢复`)
    }

    for (const target of queue) {
      if (needed > 0 && trail.filter(step => step.done).length >= needed) break
      if (maxRuns > 0 && runs >= maxRuns) {
        return { ok: true, action: 'limit', runs, reason: `达到次数上限 ${maxRuns}`, trail }
      }

      // Re-read the target each pass: the loop may have run for a while and morale decays.
      let current = shipById(target.id)
      if (!current) continue
      if (sparkleRun.isSparkled(current, goal)) {
        trail.push({ id: current.id, name: current.name, done: true, runs: 0, cond: current.cond })
        continue
      }
      if (!sparkleRun.canGrind(current, goal)) {
        log.info(`刷闪跳过 ${current.name}：士气 ${current.cond} 低于 ${sparkleRun.GRINDABLE_COND}`)
        trail.push({ id: current.id, name: current.name, done: false, runs: 0, cond: current.cond, reason: 'tired' })
        continue
      }

      // Put the target in the flagship slot with throwaway escorts behind it.
      // Fly until this ship is where it needs to be — decided by re-reading its morale after
      // every run, not by a predicted count.
      //
      // A count would be a guess about the result: an A rank instead of S, a lost MVP or a
      // retreat all change what a run is worth, and the estimate is only ever right for a clean
      // S-rank MVP run.  Morale is authoritative and free to read, so the loop just asks.
      //
      // `guardRuns` is not a predicted count: it is a hard stop, so a target that somehow stops
      // gaining morale cannot be ground forever.
      let spent = 0
      const guardRuns = Number(options.maxRunsPerShip) || 12
      while (!sparkleRun.isSparkled(current, goal) && spent < guardRuns) {
        if (maxRuns > 0 && runs >= maxRuns) break

        const composition = buildComposition(current.id, deckId, options)
        const formation = require('./formation-flow')
        // One call, one visit to the 编成 screen: clear it down to the flagship and fill in the
        // target and its escort.  Splitting the two re-enters the screen, and the client resets the
        // deck on the way back — a two-ship composition once came out as one ship that way.
        const applied = await formation.applyDeck(deckId, composition, {
          manual: Boolean(options.manual),
          clearFirst: true,
        })
        if (!applied.ok) {
          // If the flagship (slot 1) was placed but the escort failed, drop the escort and
          // fly solo.  A 1-1 run with a single ship is safe — the flagship takes both nodes
          // alone, and the morale gain is the same (flagship bonus + MVP + S rank per node).
          // The previous behaviour was to abort and restore the original fleet, which wasted
          // the composition work already done and stopped the sparkle session entirely.
          const targetPlaced = Array.isArray(applied.placed) && applied.placed.includes(Number(current.id))
          if (targetPlaced) {
            log.warn(`刷闪编成失败（${applied.reason || '未知原因'}），僚舰未放入，改为单舰出击`)
            const solo = [Number(current.id), 0, 0, 0, 0, 0]
            const retried = await formation.applyDeck(deckId, solo, {
              manual: Boolean(options.manual),
              clearFirst: true,
            })
            if (!retried.ok) {
              log.warn(`刷闪单舰编成也失败：${retried.reason || '未知原因'}`)
              return { ok: false, action: 'compose-failed', reason: retried.reason, runs, trail }
            }
            if (retried.home && retried.home.ok === false) {
              log.warn(`刷闪中止：单舰编成后没能回到母港（${retried.home.reason || retried.home.via || '未知原因'}）`)
              return { ok: false, action: 'not-home', reason: `编成后没能回到母港：${retried.home.reason || retried.home.via || '未知原因'}`, runs, trail }
            }
            log.info(`刷闪单舰编成完成：${current.name}（无僚舰）`)
          } else {
            log.warn(`刷闪编成失败：${applied.reason || '未知原因'}`)
            return { ok: false, action: 'compose-failed', reason: applied.reason, runs, trail }
          }
        } else {
          // Stop if the client did not actually end up at the port.  The next thing this loop does is
          // sortie, which begins by pressing 補給 and 出撃 — both port buttons.  Pressed on the 編成
          // screen they do nothing, the supply produces no charge, and the run dies with a message
          // about the supply while the real fault was navigation.
          if (applied.home && applied.home.ok === false) {
            log.warn(`刷闪中止：编成后没能回到母港（${applied.home.reason || applied.home.via || '未知原因'}）`)
            return { ok: false, action: 'not-home', reason: `编成后没能回到母港：${applied.home.reason || applied.home.via || '未知原因'}`, runs, trail }
          }
          log.info(`刷闪编成完成：${current.name} + ${Math.max(0, applied.placed.length - 1)} 僚舰`)
        }

        const before = shipById(current.id)
        // Sparkle always flies 1-1 — world and map are fixed, never read from the player's
        // sortie settings.  Passing them explicitly stops `runSortie` from falling back to
        // `live.sortie.world` / `live.sortie.mapIndex`, which would send the fleet wherever
        // the player last configured for ordinary sorties.
        const result = await sortieFlow.runSortie({
          fleetId: deckId,
          world: sparkleRun.SPARKLE_MAP.world,
          mapIndex: sparkleRun.SPARKLE_MAP.mapIndex,
          formationId: 1,
          runsWanted: 0,
          runsDone: 0,
          manual: Boolean(options.manual),
          nodeBudget: sparkleRun.SPARKLE_NODES + 2,
          // Sparkling takes the night battle at every node: a second fight is a second S rank and
          // a second shot at MVP, worth more than the −2 morale the night costs.  Without this the
          // night prompt had no policy to act on and the run stalled on it.
          policy: 'sparkle',
        })
        runs += 1
        spent += 1

        const after = shipById(current.id)
        const measured = sparkleRun.measureRun(before, after)
        const entry = {
          id: current.id,
          name: current.name,
          run: runs,
          ok: Boolean(result.ok),
          outcome: result.action || result.outcome || 'unknown',
          nodes: result.nodes || 0,
          from: before ? before.cond : null,
          to: after ? after.cond : null,
          delta: measured.delta,
          looksLike: measured.looksLike,
          goal,
          done: sparkleRun.isSparkled(after, goal),
        }
        trail.push(entry)
        if (typeof options.onRun === 'function') {
          try {
            options.onRun({ entry, current: after, result })
          } catch (err) {
            log.warn(`刷闪回调失败：${err && err.message}`)
          }
        }

        if (!result.ok) {
          log.warn(`刷闪第 ${runs} 次失败：${result.reason || '未知原因'}`)
          return { ok: false, action: 'failed', runs, reason: result.reason, trail }
        }

        current = after || current
        if (!sparkleRun.isSparkled(current, goal)) await sleep(1200)
      }

      if (sparkleRun.isSparkled(current, goal)) {
        log.info(`${current.name} 已刷到 ${goal}（士气 ${current.cond}），用了 ${spent} 次`)
      } else {
        log.warn(`${current.name} 刷了 ${spent} 次仍未到闪（士气 ${current.cond}）`)
      }
    }

    const finalShips = queue.map(ship => shipById(ship.id)).filter(Boolean)
    const sparkled = finalShips.filter(ship => sparkleRun.isSparkled(ship, goal))
    return {
      ok: true,
      action: 'done',
      runs,
      sparkled: sparkled.length,
      total: finalShips.length,
      trail,
      ships: finalShips,
    }
  } finally {
    // Put the deck back before releasing the busy flag, so nothing else starts composing while it
    // is still in the throwaway shape.  A restore failure is reported but does not mask whatever
    // ended the session.
    if (deckBackup) {
      try {
        const restored = await require('./sparkle-backup').restore(deckBackup, { manual: Boolean(options.manual) })
        if (restored.ok) {
          log.info(`已恢复第 ${deckId} 舰队原编队`)
          require('./apply-fleet').takeBackup(deckId)
        } else {
          log.warn(`恢复第 ${deckId} 舰队失败：${restored.reason || '未知原因'}（备份已保留，可手动恢复）`)
        }
      } catch (err) {
        log.warn(`恢复第 ${deckId} 舰队出错：${err && err.message}（备份已保留）`)
      }
    }
    busy = false
  }
}

/**
 * The composition to fly: the target in slot 1, one throwaway destroyer in slot 2, rest empty.
 *
 * Only two slots are written, deliberately.  The picker's roster is rebuilt every time a slot is
 * filled — a ship already placed is no longer a candidate — so every extra slot is another chance
 * for a row number computed earlier to point at the wrong ship.  Measured: writing five escorts
 * failed on the third slot with「列表顺序与假设差别过大」, because the two ships already moved into
 * the fleet had shifted the roster by two rows.
 *
 * The one escort is still worth having: it takes the incoming fire that would otherwise chip the
 * flagship, and a level-1 destroyer costs nothing to wear out.
 *
 * @param {number} targetId
 * @param {number} deckId
 * @param {object} options
 * @returns {number[]}
 */
function buildComposition(targetId, deckId, options = {}) {
  const deckSize = 6
  const inUse = domain.fleetRosterIds()
  // the target may already be sitting in this deck, so it cannot be its own "in use" reason
  inUse.delete(Number(targetId))

  // Exclude the target's whole hull, not just its roster id.  The client will not accept the same
  // ship twice in one fleet, and "the same ship" includes its refits: 初霜 and 初霜改 and 初霜改二 are
  // one ship.  Picking an escort that shares the target's hull does not fail loudly — the picker
  // simply refuses to place it and the composition stalls with a slot it cannot fill.
  const target = shipById(targetId)
  const targetHull = target ? sparkleRun.hullKey(target) : null
  const excludeHulls = new Set()
  if (targetHull) excludeHulls.add(targetHull)

  const escorts = sparkleRun.pickEscorts(domain.candidateShips(), {
    exclude: new Set([...inUse, Number(targetId)]),
    excludeHulls,
    count: 1,
    maxLevel: options.maxEscortLevel,
  })
  // A hull filter that leaves nobody is worse than no escort at all: an empty slot is a fleet the
  // game accepts, while a bad escort is a composition that cannot be applied.
  const ships = [Number(targetId), ...escorts.map(ship => Number(ship.id))]
  while (ships.length < deckSize) ships.push(0)
  return ships.slice(0, deckSize)
}

/**
 * Sparkle just enough ships for an expedition.
 *
 * @param {{deckId?: number, needed?: number, shipIds?: number[], manual?: boolean}} options
 */
async function ensureSparkled(options = {}) {
  const deckId = Number(options.deckId) || 1
  const needed = Math.max(1, Number(options.needed) || 1)
  const ships = (options.shipIds && options.shipIds.length)
    ? options.shipIds.map(shipById).filter(Boolean)
    : fleetShips(deckId)
  const sparkled = ships.filter(sparkleRun.isSparkled)
  if (sparkled.length >= needed) {
    return { ok: true, action: 'already', sparkled: sparkled.length, needed, ships }
  }
  const missing = ships.filter(ship => !sparkleRun.isSparkled(ship))
  const grindable = missing.filter(sparkleRun.canGrind)
  const tired = missing.filter(ship => !sparkleRun.canGrind(ship))
  if (!grindable.length) {
    return {
      ok: true,
      action: 'wait',
      sparkled: sparkled.length,
      needed,
      waiting: tired,
      reason: `${tired.length} 艘士气低于 ${sparkleRun.GRINDABLE_COND}，需等待自然回复`,
      ships,
    }
  }
  log.info(`远征前刷闪：${sparkled.length}/${needed} 有闪，需刷 ${Math.min(grindable.length, needed - sparkled.length)} 艘`)
  return run({
    ...options,
    deckId,
    shipIds: grindable.slice(0, Math.max(0, needed - sparkled.length)).map(ship => ship.id),
    needed: Math.max(0, needed - sparkled.length),
  })
}

module.exports = { isBusy, fleetShips, shipById, run, ensureSparkled, buildComposition }

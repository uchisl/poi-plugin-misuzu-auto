'use strict'

// Executed inside the same game frame as game-filter. Read the existing scene
// only. The client handles all input and owns all network requests.
function inspect(stage) {
  const stack = [stage]
  const point = x => {
    if (!x?.parent || x.worldVisible === false || x.visible === false || x._destroyed) return null
    const r = x.getBounds()
    const gx = Math.round(r.x + r.width / 2)
    const gy = Math.round(r.y + r.height / 2)
    return gx > 0 && gx < 1200 && gy > 0 && gy < 720 ? { gx, gy } : null
  }
  let grid
  for (let n = 0; stack.length && n < 5000; n++) {
    const d = stack.pop()
    if (!d || d._destroyed || d.worldVisible === false) continue
    if (Array.isArray(d.children)) stack.push(...d.children)
    if (d._selected_map && d._onDeckChange && d._btn?._airunit) {
      const button = d._btn._btn
      return { mapId: d._selected_map._o?.api_id, deck: d._deck_id,
        start: button?.interactive && point(button) }
    }
    if (d._airUnitBtn && d._onSelectAirUnit && point(d._airUnitBtn)) {
      grid = { grid: point(d._airUnitBtn), area: d._selected_area_id }
    }
    if (d._onPreSupply && d._panel?._models && d._panel.parent) {
      const p = d._panel
      const l = d._list?.parent ? d._list : null
      const c = d._confirm?.parent ? d._confirm : null
      const out = {
        area: d._area_id, rid: p.selected_airunit_id, tag: p._tag.state,
        action: p._tag.enabled && point(p._tag), supply: point(p._supply_btn),
        slots: p._items.map(s => s._mst_id),
        bases: p._models.map(m => ({ rid: m.id, action: m.airUnitState, distance: m.distance,
          planes: m._squadrons.map(s => s._o?.api_slotid || 0) })),
        ready: !l && !c && !d._supply?.parent && p._tabs.getBounds().x > 850,
      }
      if (l) {
        const page = l._pager._page_now
        const rows = l._list._items
        out.picker = {
          rid: l._airunit_id, slot: l._squadron_index, category: l._selected_category,
          tabs: l._tabs.children.map(point), page, size: rows.length,
          pages: l._pager._pages.map(x => ({ page: Number(x._text.text), at: point(x) })),
          next: point(l._pager._next),
          items: l._items.map((x, i) => {
            const row = rows[i - (page - 1) * rows.length]
            const owner = l._deployments.find(y => y.mem_id === x.memID)
            return { uid: x.memID, id: x.mstID, lv: x.level, alv: x.skillLevel,
              used: !!owner, exchange: owner?.isSlotExchangeAble, owner: owner?.airunit_id,
              at: row && row._name.text === x.name ? point(row) : null }
          }),
        }
      }
      if (c) out.confirm = { uid: d._item?.memID, id: d._item?.mstID,
        slot: d._selected_squadron_index, rid: d._selected_airunit_id,
        at: c._btn.enabled && point(c._btn) }
      return out
    }
  }
  return grid || null
}

function targeting(stage) {
  const stack = [stage]
  let title, layer
  for (let n = 0; stack.length && n < 5000; n++) {
    const d = stack.pop()
    if (!d || d._destroyed || d.worldVisible === false) continue
    if (Array.isArray(d.children)) stack.push(...d.children)
    if (d._airunit_id && d._airunit_count && d.parent?._panel?._selected_airunit_id === d._airunit_id) title = d
    if (d._onDoubleClick && d._points && Array.isArray(d._selected_spot_no)) layer = d
  }
  if (!title || !layer) return null
  const r = title.getBounds()
  const panel = title.parent._panel.getBounds()
  if (r.x < 0 || r.x + r.width > 1200 || r.y < 0 || r.y > 180) return null
  return {
    rid: title._airunit_id, selected: layer._selected_spot_no.slice(),
    launch: title._complete && title.interactive && {
      gx: Math.round(r.x + r.width / 2), gy: Math.round(r.y + r.height / 2),
    },
    points: Object.values(layer._points).filter(p => p._clickCircle?.interactive).map(p => {
      const gx = Math.round(p.worldTransform.tx)
      const gy = Math.round(p.worldTransform.ty)
      return { no: p._no, gx, gy, covered: gx >= panel.x && gx <= panel.x + panel.width &&
        gy >= panel.y && gy <= panel.y + panel.height }
    }),
  }
}

// Both BrainOff and Misuzu can own the outer renderer wrapper.
function stageOfGame() {
  const pixi = window.PIXI
  for (let fn of [pixi?.Container?.prototype?.addChild, pixi?.WebGLRenderer?.prototype?.render, pixi?.Renderer?.prototype?.render]) {
    for (let n = 0; fn && n < 8; n++) {
      const state = fn.__kanauto_state
      if (state?.stage && !state.disposed) return state.stage
      fn = fn.__cb_orig || fn.__kanauto_orig
    }
  }
  return null
}

async function read(reader = inspect) {
  const wc = require('./bridge').getGameWebContents()
  const frame = wc?.mainFrame?.framesInSubtree?.find(f => /\/kcs2\//.test(f.url))
  if (!frame) throw new Error('无法读取陆航游戏画面')
  let timer
  try {
    return await Promise.race([
      frame.executeJavaScript('(' + reader.toString() + ')((' + stageOfGame.toString() + ')())'),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('陆航界面读取超时')), 4000) }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

module.exports = { inspect, targeting, read }

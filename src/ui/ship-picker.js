'use strict'

/**
 * Ship picker for the fleet editor.
 *
 * A plain `<select>` cannot search, so this is a small combobox: a text input
 * that filters a list, plus click-to-select rows.  Filtering understands:
 *
 *   - 中文/日文舰名子串       `吹雪`
 *   - 拼音首字母              `cx`（吹雪）— data generated at build time
 *   - 舰种缩写                `DD` / `CL` / `CA` …
 *   - 等级下限                `Lv80+`
 *   - 舰娘 ID                 `#137`
 *
 * The roster comes from poi (`info.ships` + `const.$ships`), so it is always in
 * sync with the game.
 */

const React = require('react')
const { h } = require('../util')
const { C } = require('./kit')
const shipTypes = require('../data/ship-types')
const pinyin = require('../data/ship-pinyin')

/** Build the searchable text of one ship. */
function haystack(ship) {
  const parts = [
    ship.name,
    shipTypes.abbr(ship.api_stype),
    shipTypes.name(ship.api_stype),
    pinyin.initialsOf(ship.name),
    `#${ship.id}`,
  ]
  return parts.join(' ').toLowerCase()
}

/**
 * Filter the roster.
 * @param {Array} ships `domain.candidateShips()` result
 * @param {string} query
 */
function filterShips(ships, query) {
  const raw = String(query || '').trim()
  if (!raw) return ships

  // `Lv80+` style level filter
  const levelMatch = /^lv\s*(\d+)\s*\+?$/i.exec(raw)
  if (levelMatch) {
    const min = Number(levelMatch[1]) || 0
    return ships.filter(ship => ship.api_lv >= min)
  }

  const needle = raw.toLowerCase().replace(/\s+/g, '')
  const isAscii = /^[a-z0-9#]+$/i.test(needle)
  return ships.filter(ship => {
    if (isAscii) {
      // short ascii queries are meant as pinyin initials / ship type / id
      const initials = pinyin.initialsOf(ship.name)
      if (initials && initials.startsWith(needle)) return true
      const abbr = shipTypes.abbr(ship.api_stype).toLowerCase()
      if (abbr === needle) return true
      if (needle.startsWith('#') && String(ship.id) === needle.slice(1)) return true
      return haystack(ship).includes(needle)
    }
    return haystack(ship).includes(needle)
  })
}

/**
 * One fleet slot.
 *
 * `picked` is the slot value: `null` means the slot is explicitly empty (the
 * plan says "nobody here"), which must render as empty — falling back to the
 * ship currently in the game would make a cleared slot look occupied.
 * `gameShip` is only a reference hint.
 */
function SlotPicker({ slot, gameShip, picked, ships, onPick }) {
  const [open, setOpen] = React.useState(false)
  const [query, setQuery] = React.useState('')
  const list = filterShips(ships, query).slice(0, 60)
  const current = picked || null
  const hint = !current && gameShip ? `　（游戏内 ${gameShip.name}）` : ''

  return h(
    'div',
    { style: { position: 'relative', marginBottom: 6 } },
    h(
      'div',
      { style: { display: 'flex', alignItems: 'center', gap: 6 } },
      h('span', { style: { width: 26, color: C.dim, fontSize: 11 } }, `${slot + 1}.`),
      h(
        'button',
        {
          type: 'button',
          onClick: () => {
            setOpen(!open)
            setQuery('')
          },
          style: {
            flex: 1,
            textAlign: 'left',
            background: C.panel,
            color: current ? C.text : C.dim,
            border: `1px solid ${open ? C.accent : C.border}`,
            borderRadius: 3,
            padding: '4px 8px',
            fontSize: 12,
            cursor: 'pointer',
          },
        },
        current
          ? `${current.name}　Lv${current.api_lv}　${shipTypes.label(current.api_stype)}`
          : `（空）${hint}`,
      ),
      current
        ? h(
            'button',
            {
              type: 'button',
              title: '清空此位置',
              onClick: () => {
                onPick(null)
                setOpen(false)
              },
              style: {
                background: 'transparent',
                border: `1px solid ${C.border}`,
                color: C.muted,
                borderRadius: 3,
                cursor: 'pointer',
                padding: '2px 6px',
                fontSize: 11,
              },
            },
            '×',
          )
        : null,
    ),

    open
      ? h(
          'div',
          {
            style: {
              position: 'absolute',
              zIndex: 50,
              left: 32,
              right: 0,
              // The dropdown is sized by its slot.  In a flex row an empty slot collapses to
              // 「（空）」, which left the search box a few pixels wide; keep a usable minimum.
              minWidth: 220,
              top: '100%',
              marginTop: 2,
              background: '#1b2530',
              border: `1px solid ${C.borderStrong}`,
              borderRadius: 4,
              boxShadow: '0 6px 18px rgba(0,0,0,0.45)',
              padding: 6,
            },
          },
          h('input', {
            autoFocus: true,
            value: query,
            placeholder: '搜索：舰名 / 拼音首字母(cx) / DD / Lv80+ / #137',
            onChange: event => setQuery(event.target.value),
            onKeyDown: event => {
              if (event.key === 'Escape') setOpen(false)
              if (event.key === 'Enter' && list[0]) {
                onPick(list[0])
                setOpen(false)
              }
            },
            style: {
              width: '100%',
              boxSizing: 'border-box',
              background: 'rgba(0,0,0,0.35)',
              color: C.text,
              border: `1px solid ${C.border}`,
              borderRadius: 3,
              padding: '4px 6px',
              fontSize: 12,
              marginBottom: 4,
            },
          }),
          h(
            'div',
            { style: { maxHeight: 220, overflow: 'auto' } },
            list.length
              ? list.map(ship =>
                  h(
                    'div',
                    {
                      key: ship.id,
                      onClick: () => {
                        onPick(ship)
                        setOpen(false)
                      },
                      style: {
                        padding: '3px 6px',
                        cursor: 'pointer',
                        fontSize: 12,
                        display: 'flex',
                        gap: 8,
                        alignItems: 'center',
                        borderBottom: '1px solid rgba(255,255,255,0.04)',
                      },
                      onMouseEnter: event => {
                        event.currentTarget.style.background = 'rgba(45,114,210,0.25)'
                      },
                      onMouseLeave: event => {
                        event.currentTarget.style.background = 'transparent'
                      },
                    },
                    h('span', { style: { flex: 1 } }, ship.name),
                    h('span', { style: { color: C.muted, fontSize: 11 } }, `Lv${ship.api_lv}`),
                    h('span', { style: { color: C.dim, fontSize: 11 } }, shipTypes.abbr(ship.api_stype)),
                    h('span', { style: { color: C.dim, fontSize: 10 } }, pinyin.initialsOf(ship.name)),
                  ),
                )
              : h('div', { style: { padding: 6, color: C.dim, fontSize: 11 } }, '没有匹配的舰娘'),
          ),
        )
      : null,
  )
}

module.exports = { SlotPicker, filterShips }

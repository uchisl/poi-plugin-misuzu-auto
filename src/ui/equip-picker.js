'use strict'

/**
 * Equipment picker for the fleet editor.
 *
 * Lists what the player actually owns, grouped by master id (the same item owned
 * three times is one row with a count), and filters by name, by equipment type
 * (「電探」「ソナー」…) or by the type id.
 *
 * Mountability is deliberately *not* enforced here: the client-side
 * `api_equip_type` table is per ship type and is wrong for the special cases
 * (it reports "cannot" for every destroyer, including the ones that can carry
 * landing craft).  The picker shows the type of each item instead, so the player
 * can see what they are picking; the game itself rejects invalid setups.
 */

const React = require('react')
const { h } = require('../util')
const { C } = require('./kit')

/** Distinct equipment masters with an owned count. */
function listOwned(inventory) {
  const map = new Map()
  for (const item of inventory) {
    const key = Number(item.masterId)
    const entry = map.get(key)
    if (entry) {
      entry.count += 1
      entry.level = Math.max(entry.level, Number(item.level) || 0)
      if (item.available) entry.available += 1
      continue
    }
    map.set(key, {
      masterId: key,
      name: item.name,
      equipType: item.equipType,
      count: 1,
      level: Number(item.level) || 0,
      available: item.available ? 1 : 0,
    })
  }
  return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name, 'ja'))
}

/** Filter owned equipment. */
function filterEquipment(owned, query, typeNames) {
  const raw = String(query || '').trim()
  if (!raw) return owned
  const needle = raw.toLowerCase()
  return owned.filter(item => {
    if (item.name.toLowerCase().includes(needle)) return true
    const typeName = (typeNames && typeNames[item.equipType]) || ''
    if (typeName && typeName.toLowerCase().includes(needle)) return true
    if (String(item.equipType) === needle) return true
    return false
  })
}

/**
 * One equipment slot of one ship.
 *
 * @param {object} props `{ index, owned, typeNames, value, gameName, onPick }`
 */
function EquipPicker({ index, owned, typeNames, value, gameName, onPick }) {
  const [open, setOpen] = React.useState(false)
  const [query, setQuery] = React.useState('')
  const list = filterEquipment(owned, query, typeNames).slice(0, 60)
  const picked = value ? owned.find(item => item.masterId === value) : null

  return h(
    'div',
    { style: { position: 'relative', display: 'flex', alignItems: 'center', gap: 4, marginTop: 3 } },
    h('span', { style: { width: 22, color: C.dim, fontSize: 10, textAlign: 'right' } }, index === 6 ? '增设' : `${index + 1}`),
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
          background: 'rgba(255,255,255,0.04)',
          color: picked ? C.text : C.dim,
          border: `1px solid ${open ? C.accent : 'rgba(255,255,255,0.08)'}`,
          borderRadius: 3,
          padding: '2px 6px',
          fontSize: 11,
          cursor: 'pointer',
        },
      },
      picked
        ? `${picked.name}${picked.count > 1 ? ` ×${picked.count}` : ''}`
        : gameName
          ? `${gameName}（游戏内）`
          : index === 6 ? '（保留现状）' : '（空）',
    ),
    picked
      ? h(
          'button',
          {
            type: 'button',
            title: index === 6 ? '保留现有增设' : '清空',
            onClick: () => {
              onPick(null)
              setOpen(false)
            },
            style: {
              background: 'transparent',
              border: 'none',
              color: C.muted,
              cursor: 'pointer',
              fontSize: 11,
              padding: '0 2px',
            },
          },
          '×',
        )
      : null,

    open
      ? h(
          'div',
          {
            style: {
              position: 'absolute',
              zIndex: 60,
              left: 26,
              right: 0,
              top: '100%',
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
            placeholder: '搜索装备名 / 种类（電探、ソナー）',
            onChange: event => setQuery(event.target.value),
            onKeyDown: event => {
              if (event.key === 'Escape') setOpen(false)
              if (event.key === 'Enter' && list[0]) {
                onPick(list[0].masterId)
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
              padding: '3px 6px',
              fontSize: 11,
              marginBottom: 4,
            },
          }),
          h(
            'div',
            { style: { maxHeight: 200, overflow: 'auto' } },
            list.length
              ? list.map(item =>
                  h(
                    'div',
                    {
                      key: item.masterId,
                      onClick: () => {
                        onPick(item.masterId)
                        setOpen(false)
                      },
                      style: {
                        padding: '2px 6px',
                        cursor: 'pointer',
                        fontSize: 11,
                        display: 'flex',
                        gap: 8,
                        alignItems: 'center',
                      },
                      onMouseEnter: event => {
                        event.currentTarget.style.background = 'rgba(45,114,210,0.25)'
                      },
                      onMouseLeave: event => {
                        event.currentTarget.style.background = 'transparent'
                      },
                    },
                    h('span', { style: { flex: 1 } }, item.name),
                    h(
                      'span',
                      { style: { color: C.dim, fontSize: 10 } },
                      (typeNames && typeNames[item.equipType]) || '',
                    ),
                    h('span', { style: { color: C.muted, fontSize: 10 } }, `×${item.count}`),
                  ),
                )
              : h('div', { style: { padding: 6, color: C.dim, fontSize: 11 } }, '没有匹配的装备'),
          ),
        )
      : null,
  )
}

module.exports = { EquipPicker, listOwned, filterEquipment }

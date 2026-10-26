'use strict'

const { h } = require('../util')

/**
 * Tiny UI kit.  poi plugins render inside poi's own React tree and its
 * Blueprint theme; using plain elements keeps the plugin working across poi
 * versions without depending on a specific component API.
 */

const C = {
  border: 'rgba(255,255,255,0.12)',
  borderStrong: 'rgba(255,255,255,0.22)',
  muted: '#a7b6c2',
  dim: '#738694',
  panel: 'rgba(255,255,255,0.03)',
  panel2: 'rgba(255,255,255,0.06)',
  accent: '#2d72d2',
  green: '#3dcc91',
  red: '#ff7373',
  yellow: '#ffb366',
  text: 'inherit',
}

const baseFont = { fontSize: 12, lineHeight: 1.5 }

function Button({ onClick, children, intent, disabled, title, small, active, style }) {
  const bg =
    intent === 'primary' ? C.accent : intent === 'danger' ? 'rgba(255,115,115,0.18)' : active ? C.panel2 : C.panel
  const color = intent === 'primary' ? '#fff' : intent === 'danger' ? C.red : C.text
  return h(
    'button',
    {
      type: 'button',
      title,
      disabled,
      onClick,
      style: {
        ...baseFont,
        background: bg,
        color,
        border: `1px solid ${intent === 'primary' ? 'transparent' : C.border}`,
        borderRadius: 3,
        padding: small ? '2px 6px' : '4px 10px',
        cursor: disabled ? 'not-allowed' : 'pointer',
        opacity: disabled ? 0.5 : 1,
        ...style,
      },
    },
    children,
  )
}

function Switch({ checked, onChange, label, disabled }) {
  return h(
    'label',
    {
      style: {
        ...baseFont,
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        cursor: disabled ? 'not-allowed' : 'pointer',
        opacity: disabled ? 0.5 : 1,
        userSelect: 'none',
      },
    },
    h('input', {
      type: 'checkbox',
      checked: Boolean(checked),
      disabled,
      onChange: event => onChange && onChange(event.target.checked),
    }),
    label ? h('span', null, label) : null,
  )
}

function NumberField({ value, onChange, min, max, step, width = 72, suffix }) {
  return h(
    'span',
    { style: { display: 'inline-flex', alignItems: 'center', gap: 4 } },
    h('input', {
      type: 'number',
      value: value === undefined || value === null ? '' : value,
      min,
      max,
      step: step || 1,
      onChange: event => {
        const raw = event.target.value
        if (raw === '') return onChange('')
        const num = Number(raw)
        onChange(Number.isFinite(num) ? num : raw)
      },
      style: {
        ...baseFont,
        width,
        background: C.panel,
        color: C.text,
        border: `1px solid ${C.border}`,
        borderRadius: 3,
        padding: '3px 6px',
      },
    }),
    suffix ? h('span', { style: { color: C.muted, fontSize: 11 } }, suffix) : null,
  )
}

function TextField({ value, onChange, placeholder, width = 200, mono }) {
  return h('input', {
    type: 'text',
    value: value === undefined || value === null ? '' : value,
    placeholder,
    onChange: event => onChange && onChange(event.target.value),
    style: {
      ...baseFont,
      width,
      background: C.panel,
      color: C.text,
      border: `1px solid ${C.border}`,
      borderRadius: 3,
      padding: '3px 6px',
      fontFamily: mono ? 'monospace' : 'inherit',
    },
  })
}

function Select({ value, onChange, options, width }) {
  return h(
    'select',
    {
      value: value === undefined || value === null ? '' : String(value),
      onChange: event => onChange && onChange(event.target.value),
      style: {
        ...baseFont,
        width,
        background: C.panel,
        color: C.text,
        border: `1px solid ${C.border}`,
        borderRadius: 3,
        padding: '3px 6px',
      },
    },
    options.map(option =>
      h('option', { key: String(option.value), value: String(option.value) }, option.label),
    ),
  )
}

function Badge({ children, color = C.muted, solid }) {
  return h(
    'span',
    {
      style: {
        fontSize: 11,
        lineHeight: '16px',
        padding: '0 6px',
        borderRadius: 8,
        color: solid ? '#111' : color,
        background: solid ? color : 'transparent',
        border: `1px solid ${color}`,
        whiteSpace: 'nowrap',
      },
    },
    children,
  )
}

function Section({ title, right, children, style }) {
  return h(
    'div',
    { style: { marginBottom: 14, ...style } },
    title || right
      ? h(
          'div',
          {
            style: {
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              marginBottom: 6,
            },
          },
          h('div', { style: { ...baseFont, fontWeight: 600, letterSpacing: 0.3 } }, title),
          right || null,
        )
      : null,
    children,
  )
}

function Row({ label, children, hint, align = 'center' }) {
  return h(
    'div',
    { style: { display: 'flex', alignItems: align, gap: 8, marginBottom: 6, minHeight: 24 } },
    h('div', { style: { ...baseFont, color: C.muted, width: 120, flex: '0 0 120px' } }, label),
    h('div', { style: { flex: 1, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } }, children),
    hint ? h('div', { style: { fontSize: 11, color: C.dim, flex: '0 0 auto' } }, hint) : null,
  )
}

function Hint({ children }) {
  return h('div', { style: { fontSize: 11, color: C.dim, marginTop: 4, lineHeight: 1.5 } }, children)
}

function Card({ children, style }) {
  return h(
    'div',
    {
      style: {
        border: `1px solid ${C.border}`,
        borderRadius: 4,
        padding: 10,
        marginBottom: 10,
        background: C.panel,
        ...style,
      },
    },
    children,
  )
}

function Table({ columns, rows, empty = '暂无数据', rowKey, onRowClick, isSelected }) {
  if (!rows || !rows.length) {
    return h('div', { style: { ...baseFont, color: C.dim, padding: '6px 0' } }, empty)
  }
  return h(
    'table',
    { style: { width: '100%', borderCollapse: 'collapse', ...baseFont } },
    h(
      'thead',
      null,
      h(
        'tr',
        null,
        columns.map(col =>
          h(
            'th',
            {
              key: col.key,
              style: {
                textAlign: col.align || 'left',
                color: C.muted,
                fontWeight: 500,
                padding: '4px 6px',
                borderBottom: `1px solid ${C.border}`,
                whiteSpace: 'nowrap',
              },
            },
            col.title,
          ),
        ),
      ),
    ),
    h(
      'tbody',
      null,
      rows.map((row, index) => {
        const selected = Boolean(isSelected && isSelected(row, index))
        return h(
          'tr',
          {
            key: rowKey ? rowKey(row, index) : index,
            onClick: onRowClick ? () => onRowClick(row, index) : undefined,
            style: {
              cursor: onRowClick ? 'pointer' : 'default',
              background: selected ? 'rgba(45,114,210,0.22)' : 'transparent',
            },
          },
          columns.map(col =>
            h(
              'td',
              {
                key: col.key,
                style: {
                  textAlign: col.align || 'left',
                  padding: '4px 6px',
                  borderBottom: `1px solid rgba(255,255,255,0.05)`,
                  verticalAlign: 'middle',
                },
              },
              col.render ? col.render(row) : row[col.key],
            ),
          ),
        )
      }),
    ),
  )
}

function Tabs({ tabs, value, onChange }) {
  return h(
    'div',
    {
      style: {
        display: 'flex',
        gap: 2,
        borderBottom: `1px solid ${C.border}`,
        marginBottom: 10,
        flexWrap: 'wrap',
      },
    },
    tabs.map(tab =>
      h(
        'button',
        {
          key: tab.id,
          type: 'button',
          onClick: () => onChange(tab.id),
          style: {
            ...baseFont,
            background: 'transparent',
            border: 'none',
            borderBottom: `2px solid ${value === tab.id ? C.accent : 'transparent'}`,
            color: value === tab.id ? C.text : C.muted,
            padding: '6px 10px',
            cursor: 'pointer',
          },
        },
        tab.label,
      ),
    ),
  )
}

function Progress({ value, color = C.accent, width = 90 }) {
  const pct = Math.max(0, Math.min(1, Number(value) || 0)) * 100
  return h(
    'div',
    {
      style: {
        width,
        height: 6,
        borderRadius: 3,
        background: 'rgba(255,255,255,0.1)',
        overflow: 'hidden',
      },
    },
    h('div', { style: { width: `${pct}%`, height: '100%', background: color } }),
  )
}

function JsonEditor({ value, onChange, rows = 6 }) {
  return h('textarea', {
    value: typeof value === 'string' ? value : JSON.stringify(value, null, 2),
    rows,
    onChange: event => onChange && onChange(event.target.value),
    spellCheck: false,
    style: {
      ...baseFont,
      width: '100%',
      boxSizing: 'border-box',
      background: 'rgba(0,0,0,0.25)',
      color: C.text,
      border: `1px solid ${C.border}`,
      borderRadius: 3,
      padding: 6,
      fontFamily: 'Consolas, monospace',
      fontSize: 11,
      resize: 'vertical',
    },
  })
}

module.exports = { C, Button, Switch, NumberField, TextField, Select, Badge, Section, Row, Hint, Card, Table, Tabs, Progress, JsonEditor }

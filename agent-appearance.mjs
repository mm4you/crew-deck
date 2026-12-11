export const ACCENT_PALETTE = [
  { id: 'codex', hex: '#38b89d', light: '#47ceb1', mid: '#32a189', dark: '#247866' },
  { id: 'antigravity', hex: '#4d8ee6', light: '#65a2f2', mid: '#3d76c4', dark: '#2c5591' },
  { id: 'claude-code', hex: '#d47a52', light: '#e5926c', mid: '#ba643f', dark: '#8c482b' },
  { id: 'opencode', hex: '#cfa046', light: '#e0b660', mid: '#b28633', dark: '#856222' },
  { id: 'hermes', hex: '#9b73cf', light: '#b38ee2', mid: '#8059b4', dark: '#5e3f87' },
  { id: 'sage', hex: '#64a874', light: '#7dc08d', mid: '#4e8c5d', dark: '#386743' },
  { id: 'slate', hex: '#549cb8', light: '#6fb3ce', mid: '#3f7f98', dark: '#2d5c6f' },
  { id: 'rosewood', hex: '#c76b82', light: '#dc859b', mid: '#a75167', dark: '#7c394b' },
]

export const SKIN_PALETTE = [
  { id: 'fair', hex: '#efc5a5', lip: '#b47462' },
  { id: 'warm', hex: '#eab38c', lip: '#9e6250' },
  { id: 'medium', hex: '#d49872', lip: '#8a5241' },
  { id: 'tan', hex: '#b67a54', lip: '#724133' },
  { id: 'deep', hex: '#8a5a3a', lip: '#5d3024' },
]

export const HAIR_PALETTE = [
  { id: 'black', hex: '#1e1b18', dark: '#110f0d' },
  { id: 'espresso', hex: '#3a271c', dark: '#241811' },
  { id: 'chestnut', hex: '#5b3c25', dark: '#3e2718' },
  { id: 'auburn', hex: '#6f3826', dark: '#4c2418' },
  { id: 'ash', hex: '#4b4e54', dark: '#303338' },
  { id: 'sandy', hex: '#846542', dark: '#5c442c' },
]

export const PANTS_PALETTE = [
  { id: 'charcoal', hex: '#2f3439' },
  { id: 'khaki', hex: '#9f8b67' },
  { id: 'navy', hex: '#28364d' },
  { id: 'olive', hex: '#4b5548' },
]

export const ACCESSORIES = ['glasses', 'headphones', 'watch', 'neck_headphones']

const PROVIDER_ACCENTS = new Map(
  ACCENT_PALETTE.slice(0, 5).map(item => [item.id, item]),
)

function hashString(text) {
  let h = 2166136261
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

export function resolveAgentAppearance(agent, usedAccents = null) {
  const seedKey = String(agent?.id || `${agent?.provider || 'custom'}:${agent?.name || 'agent'}`)
  const h = hashString(seedKey)
  const h2 = Math.imul(h ^ 0x9e3779b9, 2246822519) >>> 0
  const h3 = Math.imul(h ^ 0x85ebca6b, 3266489917) >>> 0

  const skin = SKIN_PALETTE[h % SKIN_PALETTE.length]
  const hair = HAIR_PALETTE[((h >>> 5) + h2) % HAIR_PALETTE.length]
  const pants = PANTS_PALETTE[((h >>> 11) + h3) % PANTS_PALETTE.length]
  const accessory = ACCESSORIES[((h2 >>> 7) + (h3 >>> 13)) % ACCESSORIES.length]

  const preferred = PROVIDER_ACCENTS.get(agent?.provider)
  let accent = null
  if (preferred && !usedAccents?.has(preferred.id)) {
    accent = preferred
  } else {
    const start = h % ACCENT_PALETTE.length
    for (let offset = 0; offset < ACCENT_PALETTE.length; offset++) {
      const candidate = ACCENT_PALETTE[(start + offset) % ACCENT_PALETTE.length]
      if (!usedAccents?.has(candidate.id)) {
        accent = candidate
        break
      }
    }
    accent ??= ACCENT_PALETTE[start]
  }
  usedAccents?.add(accent.id)

  return {
    key: [accent.id, skin.id, hair.id, pants.id, accessory].join('|'),
    accent,
    skin,
    hair,
    pants,
    accessory,
  }
}

export function resolveAgentAppearances(agentList = []) {
  const usedAccents = new Set()
  const out = new Map()
  for (const agent of agentList) {
    if (!agent?.id) continue
    out.set(agent.id, resolveAgentAppearance(agent, usedAccents))
  }
  return out
}

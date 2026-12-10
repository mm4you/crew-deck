import { CODEX_DEFAULT_ROOT, describeCodex, listCodexSessions, readCodexState, testCodexConnection } from './codex.mjs'
import { ANTIGRAVITY_DEFAULT_ROOTS, describeAntigravity, listAntigravitySessions, readAntigravityState, testAntigravityConnection } from './antigravity.mjs'
import { CLAUDE_DEFAULT_ROOT, describeClaudeCode, listClaudeSessions, readClaudeState, testClaudeConnection } from './claude-code.mjs'

export const PROVIDERS = {
  codex: {
    id: 'codex',
    defaultRoot: CODEX_DEFAULT_ROOT,
    describe: describeCodex,
    listSessions: listCodexSessions,
    testConnection: testCodexConnection,
    readState: readCodexState,
  },
  antigravity: {
    id: 'antigravity',
    defaultRoot: ANTIGRAVITY_DEFAULT_ROOTS[0],
    defaultRoots: ANTIGRAVITY_DEFAULT_ROOTS,
    describe: describeAntigravity,
    listSessions: listAntigravitySessions,
    testConnection: testAntigravityConnection,
    readState: readAntigravityState,
  },
  'claude-code': {
    id: 'claude-code',
    defaultRoot: CLAUDE_DEFAULT_ROOT,
    describe: describeClaudeCode,
    listSessions: listClaudeSessions,
    testConnection: testClaudeConnection,
    readState: readClaudeState,
  },
}

export function getProviderCatalog() {
  return Object.values(PROVIDERS).map(p => ({
    ...p.describe(),
    defaultRoot: p.defaultRoot,
    defaultRoots: p.defaultRoots,
  }))
}

export function getProvider(id) {
  return PROVIDERS[id] || null
}

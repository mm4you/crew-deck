import { CODEX_DEFAULT_ROOT, describeCodex, listCodexSessions, readCodexState, testCodexConnection } from './codex.mjs'
import { ANTIGRAVITY_DEFAULT_ROOTS, describeAntigravity, listAntigravitySessions, readAntigravityState, testAntigravityConnection } from './antigravity.mjs'
import { CLAUDE_DEFAULT_ROOT, describeClaudeCode, listClaudeSessions, readClaudeState, testClaudeConnection } from './claude-code.mjs'
import { OPENCODE_DEFAULT_ROOT, describeOpenCode, listOpenCodeSessions, readOpenCodeState, testOpenCodeConnection } from './opencode.mjs'
import { join } from 'node:path'

export const PROVIDERS = {
  codex: {
    id: 'codex',
    defaultRoot: CODEX_DEFAULT_ROOT,
    describe: describeCodex,
    listSessions: listCodexSessions,
    testConnection: testCodexConnection,
    readState: readCodexState,
    watchSources: root => [{ path: root || CODEX_DEFAULT_ROOT, match: /(?:^|\/)rollout-[^/]+\.jsonl$/ }],
  },
  antigravity: {
    id: 'antigravity',
    defaultRoot: ANTIGRAVITY_DEFAULT_ROOTS[0],
    defaultRoots: ANTIGRAVITY_DEFAULT_ROOTS,
    describe: describeAntigravity,
    listSessions: listAntigravitySessions,
    testConnection: testAntigravityConnection,
    readState: readAntigravityState,
    watchSources: root => (root ? [root] : ANTIGRAVITY_DEFAULT_ROOTS).map(path => ({ path, match: /(?:^|\/)transcript\.jsonl$/ })),
  },
  'claude-code': {
    id: 'claude-code',
    defaultRoot: CLAUDE_DEFAULT_ROOT,
    describe: describeClaudeCode,
    listSessions: listClaudeSessions,
    testConnection: testClaudeConnection,
    readState: readClaudeState,
    watchSources: root => [
      { path: join(root || CLAUDE_DEFAULT_ROOT, 'sessions'), match: /\.json$/ },
      { path: join(root || CLAUDE_DEFAULT_ROOT, 'projects'), match: /\.jsonl$/ },
    ],
  },
  opencode: {
    id: 'opencode',
    defaultRoot: OPENCODE_DEFAULT_ROOT,
    describe: describeOpenCode,
    listSessions: listOpenCodeSessions,
    testConnection: testOpenCodeConnection,
    readState: readOpenCodeState,
    watchSources: root => [{ path: root || OPENCODE_DEFAULT_ROOT, match: /opencode\.db(?:-wal)?$/ }],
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

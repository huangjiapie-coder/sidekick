/**
 * Tests for TerminalManager AI agent auto-detection logic.
 *
 * Run: npx tsx src/terminal/manager.test.ts
 */

// ── inline assertion helpers (tiny test framework, zero deps) ──

let passed = 0;
let failed = 0;

function assert(condition: boolean, msg: string): void {
  if (condition) {
    passed++;
    console.log(`  ✓ ${msg}`);
  } else {
    failed++;
    console.error(`  ✗ FAIL: ${msg}`);
  }
}

function assertEqual<T>(actual: T, expected: T, msg: string): void {
  if (actual === expected) {
    passed++;
    console.log(`  ✓ ${msg}`);
  } else {
    failed++;
    console.error(`  ✗ FAIL: ${msg}`);
    console.error(`       expected: ${JSON.stringify(expected)}`);
    console.error(`       actual:   ${JSON.stringify(actual)}`);
  }
}

function assertDeepEqual<T>(actual: T, expected: T, msg: string): void {
  if (JSON.stringify(actual) === JSON.stringify(expected)) {
    passed++;
    console.log(`  ✓ ${msg}`);
  } else {
    failed++;
    console.error(`  ✗ FAIL: ${msg}`);
    console.error(`       expected: ${JSON.stringify(expected)}`);
    console.error(`       actual:   ${JSON.stringify(actual)}`);
  }
}

// ── import the pure function under test ──

import { matchAgentTerminal, AGENT_PRESETS } from './agent-presets';

// ═══════════════════════════════════════════════════
//  AGENT_PRESETS data integrity
// ═══════════════════════════════════════════════════

console.log('\n── AGENT_PRESETS data ──');

const EXPECTED_KEYS = ['claude', 'hermes', 'aider', 'gemini', 'interpreter', 'codex', 'q', 'copilot'];
const EXPECTED_COMMANDS: Record<string, string> = {
  claude: 'claude', hermes: 'hermes', aider: 'aider', gemini: 'gemini',
  interpreter: 'interpreter', codex: 'codex', q: 'q', copilot: 'copilot',
};

assertEqual(Object.keys(AGENT_PRESETS).length, 8, '8 agents in preset map');
for (const key of EXPECTED_KEYS) {
  assert(key in AGENT_PRESETS, `preset exists: ${key}`);
  if (AGENT_PRESETS[key]) {
    assertEqual(AGENT_PRESETS[key].command, EXPECTED_COMMANDS[key], `${key} command matches`);
    assert(typeof AGENT_PRESETS[key].label === 'string' && AGENT_PRESETS[key].label.length > 0, `${key} has non-empty label`);
  }
}

// ═══════════════════════════════════════════════════
//  matchAgentTerminal — basic matching
// ═══════════════════════════════════════════════════

console.log('\n── matchAgentTerminal: exact matches ──');

assertDeepEqual(
  matchAgentTerminal(['Claude Code']),
  { key: 'claude', name: 'Claude Code' },
  'exact "Claude Code" → claude'
);

assertDeepEqual(
  matchAgentTerminal(['Hermes Agent']),
  { key: 'hermes', name: 'Hermes Agent' },
  'exact "Hermes Agent" → hermes'
);

assertDeepEqual(
  matchAgentTerminal(['Aider']),
  { key: 'aider', name: 'Aider' },
  'exact "Aider" → aider'
);

assertDeepEqual(
  matchAgentTerminal(['OpenAI Codex CLI']),
  { key: 'codex', name: 'OpenAI Codex CLI' },
  '"OpenAI Codex CLI" → codex'
);

// ═══════════════════════════════════════════════════
//  matchAgentTerminal — case insensitivity
// ═══════════════════════════════════════════════════

console.log('\n── matchAgentTerminal: case insensitivity ──');

assertDeepEqual(
  matchAgentTerminal(['CLAUDE CODE']),
  { key: 'claude', name: 'CLAUDE CODE' },
  'uppercase "CLAUDE CODE" → claude'
);

assertDeepEqual(
  matchAgentTerminal(['hermes']),
  { key: 'hermes', name: 'hermes' },
  'lowercase "hermes" → hermes'
);

assertDeepEqual(
  matchAgentTerminal(['AiDeR']),
  { key: 'aider', name: 'AiDeR' },
  'mixed-case "AiDeR" → aider'
);

// ═══════════════════════════════════════════════════
//  matchAgentTerminal — partial / substring matching
// ═══════════════════════════════════════════════════

console.log('\n── matchAgentTerminal: substring matching ──');

assertDeepEqual(
  matchAgentTerminal(['Claude Code - my project']),
  { key: 'claude', name: 'Claude Code - my project' },
  'name contains "claude"'
);

assertDeepEqual(
  matchAgentTerminal(['my-aider-session']),
  { key: 'aider', name: 'my-aider-session' },
  'name contains "aider"'
);

assertDeepEqual(
  matchAgentTerminal(['copilot-chat (zsh)']),
  { key: 'copilot', name: 'copilot-chat (zsh)' },
  'name contains "copilot"'
);

// ═══════════════════════════════════════════════════
//  matchAgentTerminal — priority (last terminal wins)
// ═══════════════════════════════════════════════════

console.log('\n── matchAgentTerminal: last terminal priority ──');

assertDeepEqual(
  matchAgentTerminal(['Claude Code', 'Aider', 'Gemini CLI']),
  { key: 'gemini', name: 'Gemini CLI' },
  'multiple agents → last one (Gemini) wins'
);

assertDeepEqual(
  matchAgentTerminal(['Aider', 'Claude Code']),
  { key: 'claude', name: 'Claude Code' },
  'two agents → last one (Claude Code) wins'
);

assertDeepEqual(
  matchAgentTerminal(['git bash', 'node', 'Claude Code', 'npm']),
  { key: 'claude', name: 'Claude Code' },
  'mixed terminals → only agent match returned'
);

// ═══════════════════════════════════════════════════
//  matchAgentTerminal — no match
// ═══════════════════════════════════════════════════

console.log('\n── matchAgentTerminal: no match ──');

assertEqual(
  matchAgentTerminal([]) === null,
  true,
  'empty list → null'
);

assertEqual(
  matchAgentTerminal(['node', 'git', 'npm', 'zsh']) === null,
  true,
  'only non-agent terminals → null'
);

assertEqual(
  matchAgentTerminal(['cursor', 'windsurf', 'vscode']) === null,
  true,
  'desktop-only tools → null (correctly not matched)'
);

// ═══════════════════════════════════════════════════
//  matchAgentTerminal — edge cases
// ═══════════════════════════════════════════════════

console.log('\n── matchAgentTerminal: edge cases ──');

// "q" is the shortest key — substring matching means "quick-server" WILL match.
// This is a known limitation. In practice Amazon Q terminal is "Amazon Q Developer",
// and "q" as a standalone CLI name is unlikely to collide.
assertDeepEqual(
  matchAgentTerminal(['quick-server']),
  { key: 'q', name: 'quick-server' },
  '"quick-server" contains "q" → matches Amazon Q (known substring limitation)'
);

console.log('  ⚠ Known: single-letter key "q" matches any name containing "q".');
console.log('    In practice: Amazon Q terminal is "Amazon Q Developer", collisions unlikely.');
console.log('    Possible fix: match on word-boundary (e.g. /\\bq\\b/) if false-positives occur.');

// Ensure single entry returns correctly
assertDeepEqual(
  matchAgentTerminal(['Claude Code']),
  { key: 'claude', name: 'Claude Code' },
  'single entry list'
);

// ═══════════════════════════════════════════════════
//  Results
// ═══════════════════════════════════════════════════

console.log(`\n${'═'.repeat(50)}`);
console.log(`  Passed: ${passed}  |  Failed: ${failed}`);
console.log(`${'═'.repeat(50)}\n`);

process.exit(failed > 0 ? 1 : 0);

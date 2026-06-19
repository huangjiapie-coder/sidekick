/** Pure data + logic for AI agent detection. No vscode dependency. */

export interface AgentPreset {
  label: string;
  command: string;
}

export const AGENT_PRESETS: Record<string, AgentPreset> = {
  claude:      { label: 'Claude Code',        command: 'claude' },
  hermes:      { label: 'Hermes Agent',       command: 'hermes' },
  aider:       { label: 'Aider',              command: 'aider' },
  gemini:      { label: 'Gemini CLI',         command: 'gemini' },
  interpreter: { label: 'Open Interpreter',   command: 'interpreter' },
  codex:       { label: 'OpenAI Codex CLI',   command: 'codex' },
  q:           { label: 'Amazon Q Developer', command: 'q' },
  copilot:     { label: 'GitHub Copilot CLI', command: 'copilot' },
};

export const SCAN_KEYS = Object.keys(AGENT_PRESETS);

/**
 * Pure function: match a list of terminal names against known AI agents.
 * Scans in reverse (last terminal first — most recently created).
 * Returns the matched agent key and terminal name, or null.
 */
export function matchAgentTerminal(terminalNames: string[]): { key: string; name: string } | null {
  for (let i = terminalNames.length - 1; i >= 0; i--) {
    const name = terminalNames[i].toLowerCase();
    for (const key of SCAN_KEYS) {
      if (name.includes(key)) {
        return { key, name: terminalNames[i] };
      }
    }
  }
  return null;
}

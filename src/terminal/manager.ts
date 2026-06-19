import * as vscode from 'vscode';
import { AGENT_PRESETS, SCAN_KEYS, matchAgentTerminal, AgentPreset } from './agent-presets';

export { AGENT_PRESETS, matchAgentTerminal };

export class TerminalManager implements vscode.Disposable {
  private activeTerminal: vscode.Terminal | null = null;
  private activeAgentKey: string | null = null;
  private workDir: string;

  constructor(workDir: string) {
    this.workDir = workDir;
  }

  /** Scan for an existing AI agent terminal. If promptUser is true and none found, show QuickPick. */
  async ensureAgentTerminal(promptUser = false): Promise<vscode.Terminal | null> {
    const existing = this.findExistingAgentTerminal();
    if (existing) {
      this.activeTerminal = existing.terminal;
      this.activeAgentKey = existing.key;
      return this.activeTerminal;
    }

    if (!promptUser) return null;

    const picked = await this.pickAgent();
    if (!picked) return null;

    this.activeAgentKey = picked.key;
    this.activeTerminal = this.createAgentTerminal(picked.key, picked.preset);
    return this.activeTerminal;
  }

  /** Send prompt text to the active agent terminal. Prompts user to pick an agent if needed. */
  async sendPrompt(text: string): Promise<void> {
    if (!this.activeTerminal) {
      const term = await this.ensureAgentTerminal(true);
      if (!term) return;
    }

    const escaped = text.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    this.activeTerminal!.show(true);
    this.activeTerminal!.sendText(escaped, true);
  }

  /** Convenience: quick-start Claude Code (legacy compatibility). */
  async startClaudeCode(): Promise<void> {
    const term = await this.ensureAgentTerminal();
    if (term) term.show(true);
  }

  // ── internal ──

  private findExistingAgentTerminal(): { terminal: vscode.Terminal; key: string } | null {
    const terminals = vscode.window.terminals;
    if (terminals.length === 0) return null;

    const match = matchAgentTerminal(terminals.map((t) => t.name));
    if (!match) return null;

    // Find the terminal object by matched name
    for (let i = terminals.length - 1; i >= 0; i--) {
      if (terminals[i].name === match.name) {
        return { terminal: terminals[i], key: match.key };
      }
    }
    return null;
  }

  private async pickAgent(): Promise<{ key: string; preset: AgentPreset } | null> {
    const items = SCAN_KEYS.map((key) => ({
      label: AGENT_PRESETS[key].label,
      description: `终端命令: ${AGENT_PRESETS[key].command}`,
      key,
    }));

    const picked = await vscode.window.showQuickPick(items, {
      placeHolder: '选择要使用的 AI Agent（将自动创建终端）',
    });

    if (!picked) return null;
    return { key: picked.key, preset: AGENT_PRESETS[picked.key] };
  }

  private createAgentTerminal(key: string, preset: AgentPreset): vscode.Terminal {
    return vscode.window.createTerminal({
      name: preset.label,
      shellPath: 'cmd.exe',
      shellArgs: ['/k', preset.command],
      cwd: this.workDir,
    });
  }

  dispose(): void {
    // Don't dispose the terminal — user may want to keep it
    this.activeTerminal = null;
    this.activeAgentKey = null;
  }
}

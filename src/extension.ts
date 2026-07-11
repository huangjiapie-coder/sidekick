import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { HttpServer } from './server/httpServer';
import { TerminalManager } from './terminal/manager';
import { WebviewProvider } from './webview/provider';
import { FileWatcher } from './watcher/fileWatcher';
import { CCTracker } from './watcher/ccTracker';
import { EditStateManager, EditEntry, AnnotationEntry, MoveEntry } from './edit/stateManager';
import { PromptBuilder } from './edit/promptBuilder';
import { HtmlExporter } from './export/htmlExport';

let httpServer: HttpServer | null = null;
let terminalManager: TerminalManager | null = null;
let webviewProvider: WebviewProvider | null = null;
let fileWatcher: FileWatcher | null = null;
let editStateManager: EditStateManager | null = null;
let ccTracker: CCTracker | null = null;
let lastSyncTime: number = 0;

export function activate(context: vscode.ExtensionContext): void {
  const openCmd = vscode.commands.registerCommand('aiLivePreview.open', async (uri?: vscode.Uri) => {
    if (!vscode.workspace.getConfiguration('aiLivePreview').get<boolean>('enabled', true)) {
      vscode.window.showWarningMessage('SideKick is disabled.');
      return;
    }

    let targetUri: vscode.Uri;
    if (uri) {
      targetUri = uri;
    } else {
      const editor = vscode.window.activeTextEditor;
      if (!editor) {
        vscode.window.showErrorMessage('No active file. Open an HTML file first.');
        return;
      }
      targetUri = editor.document.uri;
    }

    const filePath = targetUri.fsPath;
    const ext = path.extname(filePath).toLowerCase();
    if (ext !== '.html') {
      vscode.window.showErrorMessage('SideKick only supports HTML files.');
      return;
    }

    // If webview already exists, add as a new tab
    if (webviewProvider && !webviewProvider.isDisposed) {
      webviewProvider.addTab(filePath);
      return;
    }

    // Dispose previous instances
    if (webviewProvider) { webviewProvider.dispose(); webviewProvider = null; }
    if (httpServer) { httpServer.dispose(); httpServer = null; }
    if (terminalManager) { terminalManager.dispose(); terminalManager = null; }
    if (fileWatcher) { fileWatcher.dispose(); fileWatcher = null; }
    if (editStateManager) { editStateManager.dispose(); editStateManager = null; }
    if (ccTracker) { ccTracker.dispose(); ccTracker = null; }

    const workspaceRoot = path.dirname(filePath);
    const configPort = vscode.workspace.getConfiguration('aiLivePreview').get<number>('portNumber', 3000);

    // Create edit state manager
    editStateManager = new EditStateManager();

    // Start HTTP server (pass extensionPath for asset serving)
    const extensionPath = context.extensionUri.fsPath;
    httpServer = new HttpServer(workspaceRoot, configPort, extensionPath);
    const actualPort = await httpServer.start();
    const serverUrl = `http://localhost:${actualPort}`;

    // Create webview preview panel
    webviewProvider = new WebviewProvider(context.extensionUri, serverUrl, workspaceRoot, filePath, httpServer);

    // Start AI agent terminal if configured
    const autoStart = vscode.workspace.getConfiguration('aiLivePreview').get<boolean>('autoStartClaudeCode', true);
    if (autoStart) {
      terminalManager = new TerminalManager(workspaceRoot);
      await terminalManager.ensureAgentTerminal();
    }

    // Start file watcher for auto-refresh
    const autoRefresh = vscode.workspace.getConfiguration('aiLivePreview').get<boolean>('autoRefresh', true);
    if (autoRefresh) {
      const debounceMs = vscode.workspace.getConfiguration('aiLivePreview').get<number>('refreshDebounce', 300);
      fileWatcher = new FileWatcher((changedUri) => {
        if (webviewProvider && (Date.now() - lastSyncTime > 500)) {
          webviewProvider.refresh(changedUri.fsPath);
        }
      }, debounceMs, workspaceRoot);
    }

    // Poll HTTP server for visual edits from preview (postMessage broken in webview iframe)
    const editsPoll = setInterval(() => {
      if (!httpServer || !webviewProvider || !editStateManager) return;
      const payload = httpServer.consumeEdits();
      if (!payload || !payload.edits || payload.edits.length === 0) return;

      const fp = webviewProvider.filePath;
      if (!fp) return;

      try {
        const doc = vscode.workspace.textDocuments.find((d) => d.uri.fsPath === fp);
        const source = doc ? doc.getText() : fs.readFileSync(fp, 'utf-8');
        const modified = HtmlExporter.applyEdits(source, payload.edits);

        // Only update editor buffer — don't write to disk (Reload reverts to disk)
        if (doc) {
          const fullRange = new vscode.Range(0, 0, doc.lineCount, 0);
          const edit = new vscode.WorkspaceEdit();
          edit.replace(doc.uri, fullRange, modified);
          vscode.workspace.applyEdit(edit);
        }

        editStateManager.setEdits(payload.edits);
      } catch { /* ignore */ }
    }, 200);

    context.subscriptions.push({ dispose: () => clearInterval(editsPoll) });

    // Initialize CC tracker for output tracking
    ccTracker = new CCTracker(workspaceRoot);
    ccTracker.takeSnapshot();

    vscode.window.showInformationMessage(`SideKick started on port ${actualPort}`);
  });

  const handleEditsCmd = vscode.commands.registerCommand('aiLivePreview.handleEdits', async (message: { edits?: EditEntry[]; annotations?: AnnotationEntry[]; moves?: MoveEntry[]; count?: number }) => {
    if (!editStateManager) return;

    // Update state manager for Send-to-AI / Snapshot export
    if (message.edits && message.edits.length > 0) {
      editStateManager.setEdits(message.edits);
    }
    if (message.annotations && message.annotations.length > 0) {
      // Split mixed annotations/moves by type field
      const mixed = message.annotations as any[];
      const annotates = mixed.filter((a: any) => a.type === 'annotate') as AnnotationEntry[];
      const movesOnly = mixed.filter((a: any) => a.type === 'move') as MoveEntry[];
      if (annotates.length > 0) editStateManager.addAnnotations(annotates);
      if (movesOnly.length > 0) editStateManager.addMoves(movesOnly);
    }
  });

  const sendCmd = vscode.commands.registerCommand('aiLivePreview.sendToClaude', async (data?: unknown) => {
    if (!terminalManager) {
      vscode.window.showWarningMessage('No AI agent terminal. Open SideKick first.');
      return;
    }

    // If visual edits or annotations exist, build a structured prompt
    if (editStateManager && editStateManager.hasAnyContent()) {
      const builder = new PromptBuilder();
      const edits = editStateManager.getEdits();
      const annotations = editStateManager.getAnnotations();
      const moves = editStateManager.getMoves();
      const pageInfo = {
        url: data && typeof data === 'object' && 'url' in data ? String((data as Record<string, unknown>).url) : '',
        title: data && typeof data === 'object' && 'title' in data ? String((data as Record<string, unknown>).title) : ''
      };
      const prompt = builder.buildPrompt(edits, pageInfo, annotations, moves);
      await terminalManager.sendPrompt(prompt);
      editStateManager.clearAll();
    } else {
      const prompt = typeof data === 'string' ? data : data ? JSON.stringify(data) : '';
      if (!prompt) {
        // No content — just discover/open the agent terminal (prompt if needed)
        const term = await terminalManager.ensureAgentTerminal(true);
        if (term) {
          term.show(true);
          vscode.window.showInformationMessage('AI terminal focused — type your prompt');
        } else {
          vscode.window.showWarningMessage('No AI agent terminal selected.');
        }
        return;
      }
      // If data is a file path (e.g. from "Send to AI" button), read it and build a prompt
      if (fs.existsSync(prompt) && prompt.match(/\.html?$/i)) {
        const html = fs.readFileSync(prompt, 'utf-8');
        const filename = path.basename(prompt);
        const aiPrompt = `I'm working on this HTML file: ${filename}\n\nPlease review and help improve it. Here's the full content:\n\n\`\`\`html\n${html}\n\`\`\``;
        await terminalManager.sendPrompt(aiPrompt);
      } else {
        await terminalManager.sendPrompt(prompt);
      }
    }

    // CC Output tracking: take snapshot before CC processes
    if (ccTracker) {
      ccTracker.takeSnapshot();
      setTimeout(() => {
        if (!ccTracker) return;
        const changes = ccTracker.getChanges();
        if (changes.length > 0) {
          const modified = changes.filter((c) => c.type !== 'deleted');
          const msg = `Claude Code modified ${modified.length} file${modified.length !== 1 ? 's' : ''}`;
          vscode.window.showInformationMessage(msg, 'Show Diff').then((selection) => {
            if (selection === 'Show Diff') {
              modified.forEach((change) => {
                vscode.commands.executeCommand('vscode.diff', vscode.Uri.file(change.path), vscode.Uri.file(change.path));
              });
              if (modified.length === 0 && changes.length > 0) {
                vscode.window.showInformationMessage(`Claude Code deleted ${changes.length} file(s).`);
              }
            }
          });
          // Notify webview
          if (webviewProvider) {
            webviewProvider.showCCActivity(modified.map((c) => c.path));
          }
        }
      }, 2000);
    }
  });

  const clearEditsCmd = vscode.commands.registerCommand('aiLivePreview.clearEdits', () => {
    editStateManager?.clearAll();
  });

  const toggleCmd = vscode.commands.registerCommand('aiLivePreview.toggleAI', () => {
    const config = vscode.workspace.getConfiguration('aiLivePreview');
    const current = config.get<boolean>('enabled', true);
    config.update('enabled', !current, vscode.ConfigurationTarget.Global);
    vscode.window.showInformationMessage(`SideKick ${!current ? 'enabled' : 'disabled'}`);
  });

  const exportHtmlCmd = vscode.commands.registerCommand('aiLivePreview.exportHtml', async () => {
    if (!webviewProvider || webviewProvider.isDisposed) {
      vscode.window.showWarningMessage('No active preview. Open SideKick first.');
      return;
    }
    const edits = editStateManager ? editStateManager.getEdits() : [];
    const fp = webviewProvider.filePath;
    const root = path.dirname(fp);
    await HtmlExporter.exportSnapshot(fp, edits, root);
  });

  const exportPDFCmd = vscode.commands.registerCommand('aiLivePreview.exportPDF', () => {
    if (!webviewProvider || webviewProvider.isDisposed) {
      vscode.window.showWarningMessage('No active preview. Open SideKick first.');
      return;
    }
    webviewProvider.exportPDF();
  });

  const stopCmd = vscode.commands.registerCommand('aiLivePreview.stop', () => {
    if (httpServer) { httpServer.dispose(); httpServer = null; }
    if (terminalManager) { terminalManager.dispose(); terminalManager = null; }
    if (webviewProvider) { webviewProvider.dispose(); webviewProvider = null; }
    if (fileWatcher) { fileWatcher.dispose(); fileWatcher = null; }
    if (editStateManager) { editStateManager.dispose(); editStateManager = null; }
    if (ccTracker) { ccTracker.dispose(); ccTracker = null; }
    vscode.window.showInformationMessage('SideKick stopped.');
  });

  context.subscriptions.push(openCmd, handleEditsCmd, sendCmd, clearEditsCmd, toggleCmd, exportHtmlCmd, exportPDFCmd, stopCmd);
}

export function deactivate(): void {
  if (httpServer) { httpServer.dispose(); httpServer = null; }
  if (terminalManager) { terminalManager.dispose(); terminalManager = null; }
  if (webviewProvider) { webviewProvider.dispose(); webviewProvider = null; }
  if (fileWatcher) { fileWatcher.dispose(); fileWatcher = null; }
  if (editStateManager) { editStateManager.dispose(); editStateManager = null; }
  if (ccTracker) { ccTracker.dispose(); ccTracker = null; }
}

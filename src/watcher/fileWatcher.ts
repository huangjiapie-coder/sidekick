import * as vscode from 'vscode';

export class FileWatcher implements vscode.Disposable {
  private watcher: vscode.FileSystemWatcher;
  private debounceTimer: NodeJS.Timeout | null = null;
  private onChange: (uri: vscode.Uri) => void;
  private debounceMs: number;

  constructor(onChange: (uri: vscode.Uri) => void, debounceMs: number = 300, watchRoot: string) {
    this.onChange = onChange;
    this.debounceMs = debounceMs;

    // Use RelativePattern to watch a specific directory even without a workspace folder
    const pattern = new vscode.RelativePattern(watchRoot, '**/*.{html,css,js}');
    this.watcher = vscode.workspace.createFileSystemWatcher(pattern);

    this.watcher.onDidChange((uri) => this.debouncedChange(uri));
    this.watcher.onDidCreate((uri) => this.debouncedChange(uri));
  }

  private debouncedChange(uri: vscode.Uri): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = setTimeout(() => {
      this.onChange(uri);
    }, this.debounceMs);
  }

  dispose(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    this.watcher.dispose();
  }
}

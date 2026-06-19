import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';

export class CCTracker implements vscode.Disposable {
  private snapshot: Map<string, number> = new Map(); // filePath -> mtimeMs
  private workspaceRoot: string;

  constructor(workspaceRoot: string) {
    this.workspaceRoot = workspaceRoot;
  }

  takeSnapshot(): void {
    this.snapshot.clear();
    this.collectFiles(this.workspaceRoot);
  }

  private collectFiles(dir: string): void {
    try {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.name.startsWith('.') || entry.name === 'node_modules') {
          continue;
        }
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          this.collectFiles(fullPath);
        } else if (entry.isFile()) {
          try {
            const stat = fs.statSync(fullPath);
            this.snapshot.set(fullPath, stat.mtimeMs);
          } catch {
            // skip files we can't stat
          }
        }
      }
    } catch {
      // skip directories we can't read
    }
  }

  getChanges(): Array<{ path: string; type: 'modified' | 'created' | 'deleted' }> {
    const changes: Array<{ path: string; type: 'modified' | 'created' | 'deleted' }> = [];
    const currentFiles = new Set<string>();

    this.collectCurrentFiles(this.workspaceRoot, currentFiles);

    // Check modified and created
    for (const filePath of currentFiles) {
      const oldMtime = this.snapshot.get(filePath);
      try {
        const stat = fs.statSync(filePath);
        if (oldMtime === undefined) {
          changes.push({ path: filePath, type: 'created' });
        } else if (stat.mtimeMs > oldMtime + 500) {
          // 500ms tolerance for filesystem precision
          changes.push({ path: filePath, type: 'modified' });
        }
      } catch {
        // skip files we can't stat
      }
    }

    // Check deleted
    for (const filePath of this.snapshot.keys()) {
      if (!currentFiles.has(filePath)) {
        changes.push({ path: filePath, type: 'deleted' });
      }
    }

    return changes;
  }

  private collectCurrentFiles(dir: string, result: Set<string>): void {
    try {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.name.startsWith('.') || entry.name === 'node_modules') {
          continue;
        }
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          this.collectCurrentFiles(fullPath, result);
        } else if (entry.isFile()) {
          result.add(fullPath);
        }
      }
    } catch {
      // skip directories we can't read
    }
  }

  dispose(): void {
    this.snapshot.clear();
  }
}

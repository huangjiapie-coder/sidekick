import express from 'express';
import * as http from 'http';
import * as path from 'path';
import * as fs from 'fs';
import * as vscode from 'vscode';

export class HttpServer implements vscode.Disposable {
  private app: express.Application;
  private server: http.Server | null = null;
  private port: number;
  private workspaceRoot: string;
  private pendingCommand: string | null = null;
  private pendingEdits: any = null;

  constructor(workspaceRoot: string, port: number, extensionPath: string) {
    this.workspaceRoot = workspaceRoot;
    this.port = port;

    this.app = express();

    // Command endpoint — polled by iframe to receive extension commands
    this.app.get('/__ailp_cmd', (_req, res) => {
      const cmd = this.pendingCommand;
      this.pendingCommand = null;
      res.json({ command: cmd });
    });

    // Edits endpoint — receives visual edits from iframe via HTTP POST
    this.app.post('/__ailp_edits', express.json(), (req, res) => {
      this.pendingEdits = req.body;
      res.json({ ok: true });
    });

    // Edit-mode injection middleware — runs before static file serving
    this.app.use((req, res, next) => {
      const isEdit = req.query.ailp_edit === '1';
      const isPrint = req.query.print === '1';
      if (isEdit || isPrint) {
        const filePath = path.join(this.workspaceRoot, decodeURIComponent(req.path));
        const ext = path.extname(filePath).toLowerCase();
        if (ext === '.html' || ext === '.htm') {
          try {
            let html = fs.readFileSync(filePath, 'utf-8');
            if (isEdit) {
              html = this.injectEditScripts(html);
            } else if (isPrint) {
              html = this.injectPrintScript(html);
            }
            res.setHeader('Content-Type', 'text/html; charset=utf-8');
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
            res.send(html);
            return;
          } catch {
            // File not found — fall through to static middleware for 404
          }
        }
      }
      next();
    });

    // Serve inject assets — JS from compiled out/, CSS from source
    const outInjectDir = path.join(extensionPath, 'out', 'webview', 'inject');
    const srcInjectDir = path.join(extensionPath, 'src', 'webview', 'inject');

    if (fs.existsSync(outInjectDir)) {
      this.app.use('/__ailp_assets', express.static(outInjectDir));
    }
    if (fs.existsSync(srcInjectDir)) {
      this.app.use('/__ailp_assets', express.static(srcInjectDir));
    }

    this.app.use(express.static(this.workspaceRoot));
  }

  setCommand(command: string): void {
    this.pendingCommand = command;
  }

  consumeEdits(): any {
    const edits = this.pendingEdits;
    this.pendingEdits = null;
    return edits;
  }

  private injectEditScripts(html: string): string {
    const initScript = '<script>window.__AILP_EDIT_MODE__=true;</script>';
    const cssLink = '<link rel="stylesheet" href="/__ailp_assets/editor.css">';
    const jsScript = '<script src="/__ailp_assets/editor.js"></script>';
    const injection = `${initScript}\n${cssLink}\n${jsScript}`;

    // Inject before </head> if head exists, otherwise after <body>
    const headClose = /<\/head>/i;
    if (headClose.test(html)) {
      return html.replace(headClose, `${injection}\n</head>`);
    }

    const bodyOpen = /<body[^>]*>/i;
    if (bodyOpen.test(html)) {
      return html.replace(bodyOpen, (match) => `${match}\n${injection}`);
    }

    // Fallback: inject at the beginning
    return `${injection}\n${html}`;
  }

  private injectPrintScript(html: string): string {
    const printScript = '<script>window.onload=function(){window.print();}</script>';
    const injection = `${printScript}`;

    const headClose = /<\/head>/i;
    if (headClose.test(html)) {
      return html.replace(headClose, `${injection}\n</head>`);
    }

    const bodyOpen = /<body[^>]*>/i;
    if (bodyOpen.test(html)) {
      return html.replace(bodyOpen, (match) => `${match}\n${injection}`);
    }

    return `${injection}\n${html}`;
  }

  async start(): Promise<number> {
    return new Promise((resolve, reject) => {
      const tryListen = (attemptPort: number) => {
        this.server = this.app.listen(attemptPort, () => {
          this.port = attemptPort;
          resolve(attemptPort);
        });

        this.server.on('error', (err: NodeJS.ErrnoException) => {
          if (err.code === 'EADDRINUSE') {
            this.server!.close();
            tryListen(attemptPort + 1);
          } else {
            reject(err);
          }
        });
      };

      tryListen(this.port);
    });
  }

  stop(): void {
    if (this.server) {
      this.server.close();
      this.server = null;
    }
  }

  getPort(): number {
    return this.port;
  }

  dispose(): void {
    this.stop();
  }
}

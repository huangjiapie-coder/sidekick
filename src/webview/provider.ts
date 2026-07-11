import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import * as cp from 'child_process';

import { HttpServer } from '../server/httpServer';

export class WebviewProvider implements vscode.Disposable {
  private panel: vscode.WebviewPanel;
  private serverUrl: string;
  private workspaceRoot: string;
  private extensionUri: vscode.Uri;
  private tabs: Array<{ filePath: string; label: string }> = [];
  private activeTabIndex: number = 0;
  private _disposed: boolean = false;
  private httpServer: HttpServer;

  constructor(extensionUri: vscode.Uri, serverUrl: string, workspaceRoot: string, filePath: string, httpServer: HttpServer) {
    this.extensionUri = extensionUri;
    this.serverUrl = serverUrl;
    this.workspaceRoot = workspaceRoot;
    this.httpServer = httpServer;

    this.tabs = [{ filePath, label: path.basename(filePath) }];
    this.activeTabIndex = 0;

    this.panel = vscode.window.createWebviewPanel(
      'aiLivePreview',
      'SideKick',
      vscode.ViewColumn.Two,
      {
        enableScripts: true,
        retainContextWhenHidden: true
      }
    );

    // Mark as disposed when user closes the panel
    this.panel.onDidDispose(() => {
      this._disposed = true;
    });

    this.updateContent();

    this.panel.webview.onDidReceiveMessage((message) => {
      switch (message.type) {
        case 'ailp-edit':
          vscode.commands.executeCommand('aiLivePreview.handleEdits', message);
          break;
        case 'edit':
          vscode.commands.executeCommand('aiLivePreview.sendToClaude', message.data);
          break;
        case 'ailp-toolbar-command':
          this.sendCommandToIframe(message.command);
          break;
        case 'ailp-revert-editor':
          this.revertEditorToDisk();
          break;
        case 'ailp-switch-tab':
          this.switchTab(message.index);
          break;
        case 'ailp-close-tab':
          this.removeTab(message.index);
          break;
        case 'ailp-add-tab':
          vscode.commands.executeCommand('aiLivePreview.open');
          break;
        case 'ailp-request-file-pick':
          this.handleFilePick();
          break;
        case 'export-html':
          vscode.commands.executeCommand('aiLivePreview.exportHtml');
          break;
        case 'export-pdf':
          vscode.commands.executeCommand('aiLivePreview.exportPDF');
          break;
        case 'ailp-present-enter':
          this.enterPresentationLayout();
          break;
        case 'ailp-present-exit':
          this.exitPresentationLayout();
          break;
        case 'ailp-request-fonts':
          this.enumerateFonts();
          break;
      case 'send-to-ai':
        {
          const tab = this.tabs[this.activeTabIndex];
          vscode.commands.executeCommand('aiLivePreview.sendToClaude', tab?.filePath);
        }
        break;
        case 'open-in-browser':
          {
            const tab = this.tabs[this.activeTabIndex];
            if (tab) {
              vscode.env.openExternal(vscode.Uri.file(tab.filePath));
            }
          }
          break;
      }
    });
  }

  get isDisposed(): boolean {
    return this._disposed;
  }

  get filePath(): string {
    return this.tabs[this.activeTabIndex]?.filePath || '';
  }

  addTab(filePath: string): void {
    const label = path.basename(filePath);
    // Avoid duplicate tabs for the same file
    const existing = this.tabs.findIndex((t) => t.filePath === filePath);
    if (existing !== -1) {
      this.activeTabIndex = existing;
      this.switchTab(existing);
      return;
    }
    this.tabs.push({ filePath, label });
    this.activeTabIndex = this.tabs.length - 1;
    this.updateContent();
  }

  removeTab(index: number): void {
    if (this.tabs.length <= 1) return;
    this.tabs.splice(index, 1);
    if (this.activeTabIndex >= this.tabs.length) {
      this.activeTabIndex = this.tabs.length - 1;
    } else if (this.activeTabIndex > index) {
      this.activeTabIndex--;
    }
    this.updateContent();
  }

  switchTab(index: number): void {
    if (index < 0 || index >= this.tabs.length) return;
    this.activeTabIndex = index;
    this.panel.webview.postMessage({ type: 'ailp-update-tabs', tabs: this.tabs, activeIndex: index });
    this.navigateToActiveTab();
  }

  private navigateToActiveTab(): void {
    const tab = this.tabs[this.activeTabIndex];
    const relPath = path.relative(this.workspaceRoot, tab.filePath).replace(/\\/g, '/');
    const src = `${this.serverUrl}/${relPath}?ailp_edit=1&_=${Date.now()}`;
    this.panel.webview.postMessage({ type: 'ailp-navigate', src });
  }

  private updateContent(): void {
    const activeTab = this.tabs[this.activeTabIndex];
    const relPath = path.relative(this.workspaceRoot, activeTab.filePath).replace(/\\/g, '/');
    const src = `${this.serverUrl}/${relPath}?ailp_edit=1`;
    this.panel.webview.html = this.getHtml(src);
  }

  refresh(filePath: string): void {
    const idx = this.tabs.findIndex((t) => t.filePath === filePath);
    if (idx === -1) return;
    if (idx === this.activeTabIndex) {
      const relPath = path.relative(this.workspaceRoot, filePath).replace(/\\/g, '/');
      const src = `${this.serverUrl}/${relPath}?ailp_edit=1&_=${Date.now()}`;
      this.panel.webview.postMessage({ type: 'ailp-navigate', src });
    }
  }

  /** Revert VSCode editor buffer to match disk content (used by Reload). */
  private revertEditorToDisk(): void {
    const fp = this.tabs[this.activeTabIndex]?.filePath;
    if (!fp) return;
    try {
      const diskContent = fs.readFileSync(fp, 'utf-8');
      const doc = vscode.workspace.textDocuments.find((d) => d.uri.fsPath === fp);
      if (doc) {
        const fullRange = new vscode.Range(0, 0, doc.lineCount, 0);
        const edit = new vscode.WorkspaceEdit();
        edit.replace(doc.uri, fullRange, diskContent);
        vscode.workspace.applyEdit(edit);
      }
      // Also clear edit state so Ctrl+S saves clean version
      vscode.commands.executeCommand('aiLivePreview.clearEdits');
    } catch { /* file may not exist yet */ }
  }

  sendCommandToIframe(command: string, extra?: Record<string, unknown>): void {
    this.panel.webview.postMessage({
      type: 'ailp-command',
      command,
      ...(extra || {})
    });
  }

  async exportPDF(): Promise<void> {
    const tab = this.tabs[this.activeTabIndex];
    if (!tab) return;
    const relPath = path.relative(this.workspaceRoot, tab.filePath).replace(/\\/g, '/');
    const url = `${this.serverUrl}/${relPath}?print=1`;
    await vscode.env.openExternal(vscode.Uri.parse(url));
  }

  showCCActivity(files: string[]): void {
    const names = files.map((f) => path.basename(f)).join(', ');
    this.sendCommandToIframe('show-cc-toast', { message: `CC modified: ${names}` });
  }

  private async handleFilePick(): Promise<void> {
    const uris = await vscode.window.showOpenDialog({
      canSelectFiles: true,
      canSelectFolders: false,
      canSelectMany: false,
      filters: { 'Images': ['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'bmp', 'ico'] }
    });
    if (uris && uris.length > 0) {
      const pickedPath = uris[0].fsPath;
      // Read file as data URL so it works regardless of workspace location
      const buf = fs.readFileSync(pickedPath);
      const ext = path.extname(pickedPath).toLowerCase().replace('.', '');
      const mime = ext === 'svg' ? 'image/svg+xml' : ext === 'jpg' ? 'image/jpeg' : `image/${ext}`;
      const dataUrl = `data:${mime};base64,${buf.toString('base64')}`;
      this.panel.webview.postMessage({ type: 'ailp-file-picked', filePath: dataUrl });
    }
  }

  private getHtml(activeSrc: string): string {
    const tabBarHtml = this.buildTabBarHtml();
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>SideKick</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body { overflow: hidden; height: 100vh; background: var(--vscode-editor-background); display: flex; flex-direction: column; }
    #tab-bar {
      display: flex;
      align-items: center;
      height: 32px;
      background: var(--vscode-editor-background, #252526);
      border-bottom: 1px solid var(--vscode-panel-border, #3c3c3c);
      overflow-x: auto;
      flex-shrink: 0;
      scrollbar-width: none;
    }
    #tab-bar::-webkit-scrollbar { display: none; }
    .tab {
      display: flex;
      align-items: center;
      height: 100%;
      padding: 0 12px;
      cursor: pointer;
      color: var(--vscode-tab-inactiveForeground, #888);
      border-right: 1px solid var(--vscode-panel-border, #3c3c3c);
      font-size: 12px;
      white-space: nowrap;
      user-select: none;
      position: relative;
    }
    .tab:hover { color: var(--vscode-tab-activeForeground, #fff); background: rgba(255,255,255,0.04); }
    .tab.active {
      color: var(--vscode-tab-activeForeground, #fff);
      background: var(--vscode-tab-activeBackground, #1e1e1e);
    }
    .tab.active::after {
      content: '';
      position: absolute;
      bottom: 0;
      left: 0;
      right: 0;
      height: 2px;
      background: var(--vscode-tab-activeBorderTop, #007acc);
    }
    .tab-close {
      margin-left: 8px;
      font-size: 14px;
      line-height: 1;
      opacity: 0;
      border-radius: 3px;
      padding: 0 3px;
    }
    .tab:hover .tab-close { opacity: 0.6; }
    .tab-close:hover { opacity: 1; color: #f44747; background: rgba(244,71,71,0.2); }
    .tab-add {
      padding: 0 12px;
      font-size: 16px;
      color: var(--vscode-tab-inactiveForeground, #888);
      border: none;
      flex-shrink: 0;
    }
    .tab-add:hover { color: var(--vscode-tab-activeForeground, #fff); }
    .tab-browser-open {
      margin-left: auto;
      padding: 0 12px;
      font-size: 14px;
      color: var(--vscode-tab-inactiveForeground, #888);
      cursor: pointer;
      flex-shrink: 0;
      display: flex;
      align-items: center;
      height: 100%;
      user-select: none;
    }
    .tab-browser-open:hover { color: var(--vscode-tab-activeForeground, #fff); background: rgba(255,255,255,0.06); }
    #preview-container { flex: 1; position: relative; }
    #preview-frame { width: 100%; height: 100%; border: none; }
    #edit-toolbar {
      position: fixed;
      bottom: 16px;
      left: 50%;
      transform: translateX(-50%);
      background: var(--vscode-editor-background, #1e1e1e);
      border: 1px solid var(--vscode-panel-border, #3c3c3c);
      border-radius: 8px;
      padding: 8px 16px;
      display: flex;
      gap: 8px;
      z-index: 1000;
      box-shadow: 0 2px 8px rgba(0,0,0,0.3);
      transition: top 0.25s ease, bottom 0.25s ease, left 0.25s ease, right 0.25s ease, transform 0.25s ease;
      user-select: none;
    }
    #edit-toolbar.dragging {
      transition: none;
    }
    /* Two standard layouts — only these classes control flex direction & padding */
    #edit-toolbar.toolbar-horizontal {
      flex-direction: row;
      flex-wrap: nowrap;
      padding: 8px 16px;
    }
    #edit-toolbar.toolbar-vertical {
      flex-direction: column;
      flex-wrap: nowrap;
      padding: 12px 8px;
    }
    /* --- Snap zone glow indicators --- */
    .snap-zone {
      position: fixed;
      pointer-events: none;
      opacity: 0;
      transition: opacity 0.25s ease;
      z-index: 999;
    }
    .snap-zone.visible { opacity: 0.2; }
    .snap-zone.nearest { opacity: 0.55; }
    #snap-zone-top {
      top: 0; left: 0; right: 0; height: 56px;
      background: linear-gradient(to bottom, rgba(0,122,204,0.35), transparent);
    }
    #snap-zone-bottom {
      bottom: 0; left: 0; right: 0; height: 56px;
      background: linear-gradient(to top, rgba(0,122,204,0.35), transparent);
    }
    #snap-zone-left {
      top: 0; bottom: 0; left: 0; width: 56px;
      background: linear-gradient(to right, rgba(0,122,204,0.35), transparent);
    }
    #snap-zone-right {
      top: 0; bottom: 0; right: 0; width: 56px;
      background: linear-gradient(to left, rgba(0,122,204,0.35), transparent);
    }
    .toolbar-drag-handle {
      cursor: grab;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 2px 6px;
      color: var(--vscode-tab-inactiveForeground, #888);
      font-size: 12px;
      letter-spacing: 1px;
      user-select: none;
      border-radius: 3px;
      flex-shrink: 0;
    }
    .toolbar-drag-handle:hover {
      background: var(--vscode-button-secondaryHoverBackground, #3e3e3e);
    }
    .toolbar-drag-handle:active {
      cursor: grabbing;
    }
    .toolbar-btn {
      background: var(--vscode-button-secondaryBackground, #2d2d2d);
      color: var(--vscode-button-secondaryForeground, #cccccc);
      border: none;
      border-radius: 4px;
      padding: 6px 12px;
      cursor: pointer;
      font-size: 12px;
      font-family: inherit;
      white-space: nowrap;
    }
    .toolbar-btn:hover {
      background: var(--vscode-button-secondaryHoverBackground, #3e3e3e);
    }
    .toolbar-btn.export-btn {
      border: 1px solid #00c864;
      color: #00c864;
    }
    .toolbar-btn.export-btn:hover {
      background: rgba(0, 200, 100, 0.15);
    }
    .toolbar-ai-btn {
      border: 1px solid #007acc;
      color: #007acc;
    }
    .toolbar-ai-btn:hover {
      background: rgba(0, 122, 204, 0.15);
    }
    .toolbar-hint {
      color: #888;
      font-size: 10px;
      padding: 6px 0;
      display: flex;
      align-items: center;
    }
  </style>
</head>
<body>
  <div id="tab-bar">${tabBarHtml}<div class="tab-browser-open" onclick="openInBrowser()" title="Open in default browser">&#8599;</div></div>
  <div id="preview-container">
    <iframe id="preview-frame" src="${activeSrc}"></iframe>
  </div>
  <div id="edit-toolbar" class="toolbar-horizontal">
    <div class="toolbar-drag-handle" id="drag-handle" title="Drag to move toolbar">⋮⋮</div>
    <button class="toolbar-btn" onclick="sendCommand('select')" title="Re-enter element selection mode">Select</button>
    <button class="toolbar-btn" onclick="reloadFrame()" title="Reload preview page">Reload</button>
    <button class="toolbar-btn" onclick="sendCommand('annotate')" title="Mark editable elements (F13)" style="border-color:#0078d7;">Add note</button>
    <button class="toolbar-btn" onclick="sendCommand('move')" title="Move selected element (F14)" style="border-color:#f0a030;">Move</button>
    <button class="toolbar-btn export-btn" onclick="exportHtml()" title="Export HTML with edits baked into source">Snapshot</button>
    <button class="toolbar-btn export-btn" onclick="printPDF()" title="Print page to PDF (hides editor UI)">Print PDF</button>
    <button class="toolbar-btn" onclick="sendCommand('present')" title="Enter fullscreen presentation mode">Present</button>
    <button class="toolbar-btn toolbar-ai-btn" onclick="sendToAI()" title="Send prompt to AI">Send to AI</button>
  </div>
  <div id="snap-zone-top" class="snap-zone"></div>
  <div id="snap-zone-bottom" class="snap-zone"></div>
  <div id="snap-zone-left" class="snap-zone"></div>
  <div id="snap-zone-right" class="snap-zone"></div>
  <script>
    const vscode = acquireVsCodeApi();
    const frame = document.getElementById('preview-frame');

    function sendCommand(cmd) {
      frame.contentWindow.postMessage({ type: 'ailp-command', command: cmd }, '*');
      vscode.postMessage({ type: 'ailp-toolbar-command', command: cmd });
    }

    function switchTab(i) { vscode.postMessage({ type: 'ailp-switch-tab', index: i }); }
    function closeTab(i) { vscode.postMessage({ type: 'ailp-close-tab', index: i }); }
    function addTab() { vscode.postMessage({ type: 'ailp-add-tab' }); }
    function exportHtml() { vscode.postMessage({ type: 'export-html' }); }

    function printPDF() {
      vscode.postMessage({ type: 'export-pdf' });
    }

    function sendToAI() {
      vscode.postMessage({ type: 'send-to-ai' });
    }

    function openInBrowser() {
      vscode.postMessage({ type: 'open-in-browser' });
    }

    function reloadFrame() {
      // Reload iframe with cache bust to pick up latest injected scripts
      var currentSrc = frame.src;
      var sep = currentSrc.indexOf('?') === -1 ? '?' : '&';
      frame.src = currentSrc.replace(/[?&]_=\d+/, '') + sep + '_=' + Date.now();
      vscode.postMessage({ type: 'ailp-revert-editor' });
    }

    function updateTabBar(tabs, activeIndex) {
      var bar = document.getElementById('tab-bar');
      var html = '';
      for (var i = 0; i < tabs.length; i++) {
        html += '<div class="tab' + (i === activeIndex ? ' active' : '') + '" onclick="switchTab(' + i + ')">';
        html += '<span class="tab-label">' + escHtml(tabs[i].label) + '</span>';
        html += '<span class="tab-close" onclick="event.stopPropagation();closeTab(' + i + ')">&times;</span>';
        html += '</div>';
      }
      html += '<div class="tab tab-add" onclick="addTab()">+</div>';
      bar.innerHTML = html;
    }

    function escHtml(s) {
      return s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
    }

    // Relay messages from iframe to extension
    window.addEventListener('message', function(e) {
      if (!e.data) return;
      if (e.data.type === 'ailp-edit') {
        vscode.postMessage(e.data);
      } else if (e.data.type === 'ailp-request-file-pick') {
        vscode.postMessage(e.data);
      } else if (e.data.type === 'ailp-present-enter' || e.data.type === 'ailp-present-exit') {
        vscode.postMessage(e.data);
      } else if (e.data.type === 'ailp-request-fonts') {
        vscode.postMessage(e.data);
      } else if (e.data.type === 'ailp-command') {
        frame.contentWindow.postMessage(e.data, '*');
      }
    });

    // Handle messages from extension
    window.addEventListener('message', function(e) {
      if (!e.data) return;
      if (e.data.type === 'ailp-navigate') {
        frame.src = e.data.src;
      } else if (e.data.type === 'ailp-update-tabs') {
        updateTabBar(e.data.tabs, e.data.activeIndex);
      } else if (e.data.type === 'ailp-file-picked') {
        frame.contentWindow.postMessage({ type: 'ailp-file-picked', filePath: e.data.filePath }, '*');
      } else if (e.data.type === 'ailp-font-list') {
        frame.contentWindow.postMessage({ type: 'ailp-font-list', fonts: e.data.fonts }, '*');
      } else if (e.data.type === 'ailp-command') {
        frame.contentWindow.postMessage(e.data, '*');
      } else if (e.data.type === 'ailp-present-layout-enter') {
        document.getElementById('tab-bar').style.display = 'none';
        document.getElementById('edit-toolbar').style.display = 'none';
        document.getElementById('preview-container').style.position = 'fixed';
        document.getElementById('preview-container').style.inset = '0';
        document.getElementById('preview-container').style.zIndex = '9999';
      } else if (e.data.type === 'ailp-present-layout-exit') {
        document.getElementById('tab-bar').style.display = 'flex';
        document.getElementById('edit-toolbar').style.display = 'flex';
        document.getElementById('preview-container').style.position = '';
        document.getElementById('preview-container').style.inset = '';
        document.getElementById('preview-container').style.zIndex = '';
      }
    });

    // ========== Draggable toolbar with edge snapping ==========
    (function() {
      var toolbar = document.getElementById('edit-toolbar');
      var handle = document.getElementById('drag-handle');
      var zones = {
        top:    document.getElementById('snap-zone-top'),
        bottom: document.getElementById('snap-zone-bottom'),
        left:   document.getElementById('snap-zone-left'),
        right:  document.getElementById('snap-zone-right')
      };
      if (!toolbar || !handle) return;

      var dragging = false;
      var startX = 0, startY = 0;
      var origLeft = 0, origTop = 0;
      var SNAP_PADDING = 12;
      var nearestEdge = 'bottom';

      function applyLayout(edge) {
        toolbar.classList.remove('toolbar-horizontal', 'toolbar-vertical');
        if (edge === 'top' || edge === 'bottom') {
          toolbar.classList.add('toolbar-horizontal');
        } else {
          toolbar.classList.add('toolbar-vertical');
        }
      }

      function snapToEdge() {
        toolbar.classList.remove('toolbar-horizontal', 'toolbar-vertical');

        if (nearestEdge === 'top') {
          toolbar.style.top = SNAP_PADDING + 'px';
          toolbar.style.bottom = 'auto';
          toolbar.style.left = '50%';
          toolbar.style.right = 'auto';
          toolbar.style.transform = 'translateX(-50%)';
        } else if (nearestEdge === 'bottom') {
          toolbar.style.top = 'auto';
          toolbar.style.bottom = SNAP_PADDING + 'px';
          toolbar.style.left = '50%';
          toolbar.style.right = 'auto';
          toolbar.style.transform = 'translateX(-50%)';
        } else if (nearestEdge === 'left') {
          toolbar.style.top = '50%';
          toolbar.style.bottom = 'auto';
          toolbar.style.left = SNAP_PADDING + 'px';
          toolbar.style.right = 'auto';
          toolbar.style.transform = 'translateY(-50%)';
        } else {
          toolbar.style.top = '50%';
          toolbar.style.bottom = 'auto';
          toolbar.style.left = 'auto';
          toolbar.style.right = SNAP_PADDING + 'px';
          toolbar.style.transform = 'translateY(-50%)';
        }

        applyLayout(nearestEdge);
      }

      function calcNearestEdge() {
        var rect = toolbar.getBoundingClientRect();
        var cx = rect.left + rect.width / 2;
        var cy = rect.top + rect.height / 2;
        var vw = window.innerWidth;
        var vh = window.innerHeight;

        var dists = {
          top:    cy,
          bottom: vh - cy,
          left:   cx,
          right:  vw - cx
        };

        var minD = Infinity;
        var edge = 'bottom';
        for (var k in dists) {
          if (dists[k] < minD) { minD = dists[k]; edge = k; }
        }
        return edge;
      }

      function updateZoneHighlights(edge) {
        for (var k in zones) {
          if (!zones[k]) continue;
          zones[k].classList.add('visible');
          zones[k].classList.toggle('nearest', k === edge);
        }
      }

      function hideAllZones() {
        for (var k in zones) {
          if (!zones[k]) continue;
          zones[k].classList.remove('visible', 'nearest');
        }
      }

      handle.addEventListener('pointerdown', function(e) {
        dragging = true;
        toolbar.classList.add('dragging');

        // Switch from centered positioning to absolute, but KEEP the current layout class
        var rect = toolbar.getBoundingClientRect();
        toolbar.style.top = rect.top + 'px';
        toolbar.style.left = rect.left + 'px';
        toolbar.style.bottom = 'auto';
        toolbar.style.right = 'auto';
        toolbar.style.transform = 'none';

        startX = e.clientX;
        startY = e.clientY;
        origLeft = rect.left;
        origTop = rect.top;

        updateZoneHighlights(calcNearestEdge());
        handle.setPointerCapture(e.pointerId);
        e.preventDefault();
        e.stopPropagation();
      });

      window.addEventListener('pointermove', function(e) {
        if (!dragging) return;
        toolbar.style.top = (origTop + e.clientY - startY) + 'px';
        toolbar.style.left = (origLeft + e.clientX - startX) + 'px';
        updateZoneHighlights(calcNearestEdge());
      });

      window.addEventListener('pointerup', function(e) {
        if (!dragging) return;
        dragging = false;
        toolbar.classList.remove('dragging');
        hideAllZones();
        nearestEdge = calcNearestEdge();
        try { handle.releasePointerCapture(e.pointerId); } catch (_) {}
        snapToEdge();
      });

      window.addEventListener('pointercancel', function() {
        if (!dragging) return;
        dragging = false;
        toolbar.classList.remove('dragging');
        hideAllZones();
        nearestEdge = calcNearestEdge();
        snapToEdge();
      });

      // Initial state: bottom edge, horizontal layout
      nearestEdge = 'bottom';
      snapToEdge();
    })();
  </script>
</body>
</html>`;
  }

  private buildTabBarHtml(): string {
    return this.tabs
      .map((tab, i) => {
        const active = i === this.activeTabIndex ? ' active' : '';
        const label = this.escHtml(tab.label);
        return `<div class="tab${active}" onclick="switchTab(${i})"><span class="tab-label">${label}</span><span class="tab-close" onclick="event.stopPropagation();closeTab(${i})">&times;</span></div>`;
      })
      .join('') + '<div class="tab tab-add" onclick="addTab()">+</div>';
  }

  private escHtml(s: string): string {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  private enterPresentationLayout(): void {
    this.panel.webview.postMessage({ type: 'ailp-present-layout-enter' });
  }

  private exitPresentationLayout(): void {
    this.panel.webview.postMessage({ type: 'ailp-present-layout-exit' });
  }

  private enumerateFonts(): void {
    // PowerShell script to enumerate installed fonts via .NET
    // Outputs as JSON to properly handle Unicode (Chinese font names)
    const psScript = [
      'try {',
      '  $OutputEncoding = [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new()',
      '  Add-Type -AssemblyName System.Drawing -ErrorAction Stop',
      '  $fc = New-Object System.Drawing.Text.InstalledFontCollection',
      '  $names = $fc.Families | ForEach-Object { $_.Name }',
      '  ConvertTo-Json -InputObject $names -Compress',
      '} catch {',
      '  $reg = Get-ItemProperty "HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts"',
      '  $names = $reg.PSObject.Properties | Where-Object { $_.Name -notmatch "^(PS|Runspace)" } | ForEach-Object {',
      '    $_.Name -replace " \\(TrueType\\)$","" -replace " \\(OpenType\\)$",""',
      '  }',
      '  ConvertTo-Json -InputObject $names -Compress',
      '}'
    ].join('\n');

    cp.execFile('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `& { ${psScript} }`
    ], { timeout: 15000 }, (error, stdout) => {
      try {
        // Try to parse JSON output with proper Unicode handling
        const parsed = JSON.parse(stdout.trim());
        if (Array.isArray(parsed) && parsed.length > 0) {
          const fonts = parsed
            .filter((f: string) => f && f.trim().length > 0)
            .filter((f: string, i: number, arr: string[]) => {
              const lower = f.toLowerCase();
              return arr.findIndex((x: string) => x.toLowerCase() === lower) === i;
            })
            .sort((a: string, b: string) => a.toLowerCase().localeCompare(b.toLowerCase()));

          this.panel.webview.postMessage({ type: 'ailp-font-list', fonts });
          return;
        }
      } catch (_e) { /* JSON parse failed, fall through to fallback */ }

      // Fallback: send a curated common font list
      const fallback = [
        'Arial', 'Verdana', 'Tahoma', 'Trebuchet MS', 'Georgia',
        'Times New Roman', 'Courier New', 'Impact', 'Comic Sans MS',
        'Segoe UI', 'Calibri', 'Cambria', 'Consolas', 'Candara',
        'Microsoft YaHei', 'SimSun', 'SimHei', 'KaiTi', 'FangSong',
        'DengXian', 'Microsoft JhengHei', 'serif', 'sans-serif', 'monospace'
      ];
      this.panel.webview.postMessage({ type: 'ailp-font-list', fonts: fallback });
    });
  }

  dispose(): void {
    this._disposed = true;
    this.panel.dispose();
  }
}

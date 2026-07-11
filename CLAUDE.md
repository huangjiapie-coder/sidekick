# AI Live Preview - Claude Code Context

## Project Overview
A VSCode extension that combines Claude Code terminal (left) with live web preview (right), supporting visual editing and AI-human collaborative HTML development. Inspired by ClickDeck + VSCode Live Preview + Claude Code.

## Architecture
```
Extension Host (src/extension.ts)
├── TerminalManager (src/terminal/manager.ts)  — Claude Code terminal lifecycle
├── WebviewProvider (src/webview/provider.ts)  — Right-side preview panel
├── HTTPServer (src/server/httpServer.ts)      — express static file server
├── PromptBuilder (src/edit/promptBuilder.ts)  — Visual edits → AI prompt
├── EditStateManager (src/edit/stateManager.ts)— Undo/redo, edit history
└── FileWatcher (src/watcher/fileWatcher.ts)   — FS change detection
```

## Key Constraints
- VSCode API only (no direct DOM access outside webview)
- Windows 11 development environment
- Node.js + TypeScript
- Use express for local HTTP server
- Claude Code launched via cmd.exe shell
- Webview renders HTML via iframe pointing to localhost server

## package.json Essentials
- name: ai-live-preview
- activationEvents: onCommand:aiLivePreview.open, onWebviewPanel:aiLivePreview
- Commands: aiLivePreview.open, aiLivePreview.sendToClaude, aiLivePreview.toggleAI, aiLivePreview.stop
- Context menu: explorer/context for resourceLangId == html
- Config: portNumber, autoStartClaudeCode, autoRefresh, refreshDebounce, showEditToolbar, enabled

## Coding Style
- TypeScript strict mode
- Classes for major components (TerminalManager, WebviewProvider, etc.)
- Async/await for async operations
- VSCode Disposable pattern for cleanup
- Single quotes, 2-space indent

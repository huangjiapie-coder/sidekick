import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { EditEntry } from '../edit/stateManager';

const STYLE_PROP_MAP: Record<string, string> = {
  'font-size': 'font-size',
  'font-weight': 'font-weight',
  'color': 'color',
  'text-align': 'text-align',
  'image-resize': 'width',
  'background-color': 'background-color',
  'border': 'border',
  'padding': 'padding',
  'margin': 'margin'
};

export class HtmlExporter {
  /**
   * Apply edits to HTML source in-place, returning modified string.
   * Used for live sync from preview edits → source file.
   */
  static applyEdits(html: string, edits: EditEntry[]): string {
    if (edits.length === 0) return html;

    // Apply text edits
    const textEdits = edits.filter((e) => e.type === 'text');
    for (const edit of textEdits) {
      html = HtmlExporter.applyTextEdit(html, edit);
    }

    // Apply image-replace edits
    const imgEdits = edits.filter((e) => e.type === 'image-replace');
    for (const edit of imgEdits) {
      html = HtmlExporter.applyImageReplace(html, edit);
    }

    // Apply style edits as <style> block
    const styleEdits = edits.filter(
      (e) => e.type !== 'text' && e.type !== 'image-replace'
    );
    if (styleEdits.length > 0) {
      const css = HtmlExporter.buildStyleBlock(styleEdits);
      html = HtmlExporter.injectStyleTag(html, css);
    }

    return html;
  }

  static async exportSnapshot(
    filePath: string,
    edits: EditEntry[],
    workspaceRoot: string
  ): Promise<void> {
    const defaultName = path.basename(filePath, '.html') + '_edited.html';
    const defaultUri = vscode.Uri.file(path.join(workspaceRoot, defaultName));
    const saveUri = await vscode.window.showSaveDialog({
      defaultUri,
      filters: { 'HTML Files': ['html'] }
    });
    if (!saveUri) return;

    let html = fs.readFileSync(filePath, 'utf-8');

    // Apply text edits via regex
    const textEdits = edits.filter((e) => e.type === 'text');
    for (const edit of textEdits) {
      html = HtmlExporter.applyTextEdit(html, edit);
    }

    // Apply image-replace edits via regex
    const imgEdits = edits.filter((e) => e.type === 'image-replace');
    for (const edit of imgEdits) {
      html = HtmlExporter.applyImageReplace(html, edit);
    }

    // Apply style edits: inject <style> tag at end of <head>
    const styleEdits = edits.filter(
      (e) => e.type !== 'text' && e.type !== 'image-replace'
    );
    if (styleEdits.length > 0) {
      const css = HtmlExporter.buildStyleBlock(styleEdits);
      html = HtmlExporter.injectStyleTag(html, css);
    }

    fs.writeFileSync(saveUri.fsPath, html, 'utf-8');
    vscode.window.showInformationMessage(`HTML exported to ${saveUri.fsPath}`);
  }

  private static applyTextEdit(html: string, edit: EditEntry): string {
    const newText = String(edit.newValue);
    const selector = edit.selector;

    // Parse the LAST segment of a compound selector
    // e.g. "#hero > h1" → tag="h1", no id/class on the leaf
    const lastSegment = selector.split(/[\s>]+/).pop() || selector;
    const tagMatch = lastSegment.match(/^([a-z][a-z0-9]*)/i);
    const tag = tagMatch ? tagMatch[1] : 'div';
    const idMatch = lastSegment.match(/#([a-z0-9_-]+)/i);
    const id = idMatch ? idMatch[1] : null;
    const classMatch = lastSegment.match(/\.([a-z0-9_-]+)/i);
    const cls = classMatch ? classMatch[1] : null;

    let openPattern: string;
    if (id) {
      openPattern = `<${tag}[^>]*\\bid\\s*=\\s*["']${id}["'][^>]*>`;
    } else if (cls) {
      openPattern = `<${tag}[^>]*\\bclass\\s*=\\s*["'][^"']*\\b${cls}\\b[^"']*["'][^>]*>`;
    } else {
      openPattern = `<${tag}[^>]*>`;
    }

    const regex = new RegExp(
      `(${openPattern})([\\s\\S]*?)(</${tag}>)`,
      'i'
    );
    return html.replace(regex, (_m: string, open: string, _content: string, close: string) => {
      return open + newText + close;
    });
  }

  private static applyImageReplace(html: string, edit: EditEntry): string {
    const newSrc = String(edit.newValue);
    const selector = edit.selector;

    const lastSegment = selector.split(/[\s>]+/).pop() || selector;
    const tagMatch = lastSegment.match(/^([a-z][a-z0-9]*)/i);
    const tag = tagMatch ? tagMatch[1] : 'img';
    const idMatch = lastSegment.match(/#([a-z0-9_-]+)/i);
    const id = idMatch ? idMatch[1] : null;

    let openPattern: string;
    if (id) {
      openPattern = `<${tag}[^>]*\\bid\\s*=\\s*["']${id}["'][^>]*>`;
    } else {
      openPattern = `<${tag}[^>]*>`;
    }

    const regex = new RegExp(openPattern, 'i');
    return html.replace(regex, (match) => {
      return match.replace(/\bsrc\s*=\s*["'][^"']*["']/i, `src="${newSrc}"`);
    });
  }

  private static buildStyleBlock(edits: EditEntry[]): string {
    const rules = edits.map((edit) => {
      const prop = STYLE_PROP_MAP[edit.type] || edit.type;
      const value = String(edit.newValue);
      return `  ${edit.selector} { ${prop}: ${value}; }`;
    });
    return `\n<style data-ailp-style>\n${rules.join('\n')}\n</style>`;
  }

  private static injectStyleTag(html: string, styleTag: string): string {
    // Strip any previously injected ailp <style> blocks before adding the new one
    html = html.replace(/\n<style data-ailp-style>[\s\S]*?<\/style>/g, '');
    const headClose = /<\/head>/i;
    if (headClose.test(html)) {
      return html.replace(headClose, `${styleTag}\n</head>`);
    }
    // No </head>, inject before </html> or append
    const htmlClose = /<\/html>/i;
    if (htmlClose.test(html)) {
      return html.replace(htmlClose, `${styleTag}\n</html>`);
    }
    return html + styleTag;
  }
}

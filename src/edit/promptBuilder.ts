import { EditEntry, AnnotationEntry, MoveEntry } from './stateManager';

export interface PageInfo {
  url: string;
  title: string;
}

export class PromptBuilder {
  buildPrompt(edits: EditEntry[], pageInfo: PageInfo, annotations?: AnnotationEntry[], moves?: MoveEntry[]): string {
    if ((!edits || edits.length === 0) && (!annotations || annotations.length === 0) && (!moves || moves.length === 0)) {
      return '';
    }

    const lines: string[] = [];
    lines.push('SideKick edit prompt');
    lines.push('');
    lines.push('Page:');
    lines.push(`- File: ${pageInfo.url}`);
    if (pageInfo.title) {
      lines.push(`- Title: ${pageInfo.title}`);
    }
    lines.push('');
    lines.push('Global rules:');
    lines.push('1. Use the original HTML structure as the source of truth.');
    lines.push('2. Treat each edit as a styling/text change instruction.');
    lines.push('3. Keep changes limited to the selected elements.');
    lines.push('4. Match existing visual style unless instructed otherwise.');
    lines.push('');

    if (edits && edits.length > 0) {
      lines.push('Edits:');
      lines.push('');

      edits.forEach((edit, index) => {
        lines.push(`${index + 1}. ${this.formatEditType(edit.type)}`);
        lines.push(`   - Selector: ${edit.selector}`);

        if (edit.type === 'text') {
          lines.push(`   - Original: "${edit.oldValue}"`);
          lines.push(`   - New: "${edit.newValue}"`);
        } else {
          lines.push(`   - Changes:`);
          lines.push(`     ${edit.type}: ${edit.oldValue} → ${edit.newValue}`);
        }

        lines.push('');
      });
    }

    if (annotations && annotations.length > 0) {
      lines.push('Annotations:');
      lines.push('');
      annotations.forEach((a) => {
        lines.push(this.formatAnnotation(a));
        lines.push('');
      });
    }

    if (moves && moves.length > 0) {
      lines.push('Move Operations:');
      lines.push('');
      moves.forEach((m) => {
        lines.push(this.formatMoveOperation(m));
        lines.push('');
      });
    }

    return lines.join('\n').trim();
  }

  buildPromptChinese(edits: EditEntry[], pageInfo: PageInfo, annotations?: AnnotationEntry[], moves?: MoveEntry[]): string {
    if ((!edits || edits.length === 0) && (!annotations || annotations.length === 0) && (!moves || moves.length === 0)) {
      return '';
    }

    const lines: string[] = [];
    lines.push('SideKick 编辑提示');
    lines.push('');
    lines.push('页面信息：');
    lines.push(`- 文件：${pageInfo.url}`);
    if (pageInfo.title) {
      lines.push(`- 标题：${pageInfo.title}`);
    }
    lines.push('');
    lines.push('全局规则：');
    lines.push('1. 使用原始 HTML 结构作为真实来源。');
    lines.push('2. 将每个编辑视为样式/文本更改指令。');
    lines.push('3. 将更改限制在选定的元素范围内。');
    lines.push('4. 除非另有说明，请匹配现有的视觉风格。');
    lines.push('');

    if (edits && edits.length > 0) {
      lines.push('编辑列表：');
      lines.push('');

      edits.forEach((edit, index) => {
        lines.push(`${index + 1}. ${this.formatEditTypeChinese(edit.type)}`);
        lines.push(`   - 选择器：${edit.selector}`);

        if (edit.type === 'text') {
          lines.push(`   - 原文："${edit.oldValue}"`);
          lines.push(`   - 新文："${edit.newValue}"`);
        } else {
          lines.push(`   - 变更：`);
          lines.push(`     ${this.formatPropChinese(edit.type)}: ${edit.oldValue} → ${edit.newValue}`);
        }

        lines.push('');
      });
    }

    if (annotations && annotations.length > 0) {
      lines.push('标注意见：');
      lines.push('');
      annotations.forEach((a) => {
        lines.push(this.formatAnnotationChinese(a));
        lines.push('');
      });
    }

    if (moves && moves.length > 0) {
      lines.push('移动指令：');
      lines.push('');
      moves.forEach((m) => {
        lines.push(this.formatMoveOperationChinese(m));
        lines.push('');
      });
    }

    return lines.join('\n').trim();
  }

  formatAnnotation(a: AnnotationEntry): string {
    return `Region: [x:${a.box.left}, y:${a.box.top}, w:${a.box.width}, h:${a.box.height}] | Note: "${a.note}"`;
  }

  formatAnnotationChinese(a: AnnotationEntry): string {
    return `区域：[x:${a.box.left}, y:${a.box.top}, w:${a.box.width}, h:${a.box.height}] | 意见："${a.note}"`;
  }

  formatMoveOperation(m: MoveEntry): string {
    let result = `Source region A [x:${m.sourceBox.left}, y:${m.sourceBox.top}, w:${m.sourceBox.width}, h:${m.sourceBox.height}]`;
    result += ` → Target region B [x:${m.targetBox.left}, y:${m.targetBox.top}, w:${m.targetBox.width}, h:${m.targetBox.height}]`;
    if (m.note) {
      result += ` | Note: "${m.note}"`;
    }
    return result;
  }

  formatMoveOperationChinese(m: MoveEntry): string {
    let result = `源区域 A [x:${m.sourceBox.left}, y:${m.sourceBox.top}, w:${m.sourceBox.width}, h:${m.sourceBox.height}]`;
    result += ` → 目标区域 B [x:${m.targetBox.left}, y:${m.targetBox.top}, w:${m.targetBox.width}, h:${m.targetBox.height}]`;
    if (m.note) {
      result += ` | 说明："${m.note}"`;
    }
    return result;
  }

  private formatEditType(type: string): string {
    switch (type) {
      case 'text': return 'Text change';
      case 'font-size': return 'Font size change';
      case 'font-weight': return 'Font weight change';
      case 'color': return 'Color change';
      case 'text-align': return 'Alignment change';
      case 'image-replace': return 'Image replace';
      case 'image-resize': return 'Image resize';
      default: return 'Style change';
    }
  }

  private formatPropChinese(type: string): string {
    switch (type) {
      case 'font-size': return '字号';
      case 'font-weight': return '字重';
      case 'color': return '颜色';
      case 'text-align': return '对齐方式';
      default: return type;
    }
  }

  private formatEditTypeChinese(type: string): string {
    switch (type) {
      case 'text': return '文本更改';
      case 'font-size': return '字号更改';
      case 'font-weight': return '字重更改';
      case 'color': return '颜色更改';
      case 'text-align': return '对齐更改';
      default: return '样式更改';
    }
  }
}

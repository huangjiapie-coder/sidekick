import * as esbuild from 'esbuild';
import * as fs from 'fs';
import * as path from 'path';

await esbuild.build({
  entryPoints: ['src/extension.ts'],
  bundle: true,
  outfile: 'out/extension.js',
  external: ['vscode'],
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  sourcemap: true,
  minify: false,
  keepNames: true,
}).catch(() => process.exit(1));

// esbuild CJS 导出注解是死代码: 0 && (module.exports = {...}) → 修复
let content = fs.readFileSync('out/extension.js', 'utf-8');
content = content.replace(
  '0 && (module.exports = {\n  activate,\n  deactivate\n});',
  'module.exports = {\n  activate,\n  deactivate\n};'
);
fs.writeFileSync('out/extension.js', content);

// tsc 不复制非 TS 文件 → 手动复制 CSS 到 out/
const cssSrc = path.join('src', 'webview', 'inject', 'editor.css');
const cssDst = path.join('out', 'webview', 'inject', 'editor.css');
fs.mkdirSync(path.dirname(cssDst), { recursive: true });
fs.copyFileSync(cssSrc, cssDst);

console.log('Build done: bundled + fixed exports + copied CSS');

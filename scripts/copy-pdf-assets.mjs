import { cpSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const pdfjsRoot = path.dirname(require.resolve('pdfjs-dist/package.json'));
const targetRoot = path.join(ROOT, 'public', 'pdfjs');

for (const name of ['cmaps', 'standard_fonts']) {
  const source = path.join(pdfjsRoot, name);
  const target = path.join(targetRoot, name);
  mkdirSync(target, { recursive: true });
  cpSync(source, target, { recursive: true, force: true });
}

console.log(`PDF.js assets synced to ${targetRoot}`);

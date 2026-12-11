// Copies the pdf.js worker that matches react-pdf's pdfjs-dist version into /public,
// so the source viewer loads it same-origin (CSP-friendly, no bundler magic).
import { copyFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const reactPdfDir = path.dirname(require.resolve('react-pdf/package.json'));
const pdfjsPkg = require.resolve('pdfjs-dist/package.json', { paths: [reactPdfDir] });
const worker = path.join(path.dirname(pdfjsPkg), 'build', 'pdf.worker.min.mjs');
const outDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
mkdirSync(outDir, { recursive: true });
copyFileSync(worker, path.join(outDir, 'pdf.worker.min.mjs'));
console.log(`pdf.js worker ${require(pdfjsPkg).version} copied to public/`);

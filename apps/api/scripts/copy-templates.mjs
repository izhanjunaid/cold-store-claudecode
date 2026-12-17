// Copy non-TS assets (PDF HTML/Handlebars templates, the Help assistant's guide) into dist after `tsc`.
// tsc only emits .js/.d.ts, so the templates that pdf.service reads via readFileSync
// (dist/modules/pdf/templates/*.html) are otherwise missing in the built image and
// every PDF endpoint 500s with ENOENT. Cross-platform, no extra dependencies.
import { cpSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const apiRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

for (const [module, folder] of [['pdf', 'templates'], ['mail', 'templates'], ['assistant', 'guide']]) {
  const src = join(apiRoot, 'src', 'modules', module, folder);
  const dest = join(apiRoot, 'dist', 'modules', module, folder);

  if (existsSync(src)) {
    cpSync(src, dest, { recursive: true });
    console.log(`[copy-templates] ${module} ${folder} -> ${dest}`);
  } else {
    console.warn(`[copy-templates] no ${folder} dir at ${src} (skipped)`);
  }
}

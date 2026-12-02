/**
 * Independent validation: asserts decisive phrases behind tests/expected/expected-outcomes.json
 * against the original PDF text layer (pdfjs), not the extraction JSON. Test/verification only.
 */
import fs from 'node:fs';
import path from 'node:path';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

const checks: Record<string, [number, string][]> = JSON.parse(fs.readFileSync('tests/expected/pdf-evidence-checks.json', 'utf8'));
const squash = (s: string) => s.replace(/\s+/g, ' ').replace(/[’‘]/g, "'").toLowerCase();
let fail = 0, pass = 0;
for (const [file, list] of Object.entries(checks)) {
  if (file.startsWith('_')) continue;
  const data = new Uint8Array(fs.readFileSync(path.join('data/pdfs', file)));
  const doc = await getDocument({ data, verbosity: 0 }).promise;
  const pages: string[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const c = await (await doc.getPage(i)).getTextContent();
    pages[i] = squash(c.items.map((it) => ('str' in it ? it.str : '')).join(' '));
  }
  for (const [p, phrase] of list) {
    const ok = pages[p]?.includes(squash(phrase));
    ok ? pass++ : fail++;
    if (!ok) console.log(`FAIL ${file} p.${p}: "${phrase}"`);
  }
}
console.log(`PDF evidence checks: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

import fs from 'node:fs';
import path from 'node:path';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.jpg': 'image/jpeg',
  '.woff2': 'font/woff2',
};

function collectFiles(dir, prefix = '') {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectFiles(full, rel));
    } else if (MIME[path.extname(entry.name).toLowerCase()]) {
      out.push([`/${rel}`, [MIME[path.extname(entry.name).toLowerCase()], fs.readFileSync(full).toString('base64')]]);
    }
  }
  return out;
}

const entries = collectFiles('assets');
fs.appendFileSync('dist/server/index.js', '\nconst assets = ' + JSON.stringify(Object.fromEntries(entries)) + ';\n');

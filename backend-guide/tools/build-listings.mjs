/*
 * Regenerates backend-guide/appendix/ from the real backend source, so the guide's code
 * listings never drift from the code.
 *
 *   cd project
 *   node backend-guide/tools/build-listings.mjs
 *
 * Secrets are never copied: .env files (except .env.example), keys and lock files are skipped.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const GUIDE = path.resolve(HERE, '..');
const PROJECT = path.resolve(GUIDE, '..');
const OUT = path.join(GUIDE, 'appendix');

// What to list, in reading order. Folders are walked; files are taken as they are.
const SOURCES = [
  'backend/package.json',
  'backend/tsconfig.json',
  'backend/vitest.config.ts',
  'backend/docker-compose.yml',
  'backend/.env.example',
  'backend/.gitignore',
  'backend/prisma/schema.prisma',
  'backend/prisma/seed.ts',
  'backend/prisma/migrations',
  'backend/src',
  'backend/test',
  'demo-shop/server.mjs',
  'demo-shop/server.d.mts',
  'demo-shop/package.json',
];

const SKIP_DIRS = new Set(['node_modules', 'dist', 'coverage', '.prisma']);
const SKIP_FILES = [/^\.env$/, /^\.env\.(?!example$)/, /\.pem$/, /\.key$/, /package-lock\.json$/, /state\.json$/];

const LANG = { '.ts': 'ts', '.mts': 'ts', '.mjs': 'js', '.js': 'js', '.json': 'json', '.prisma': 'prisma', '.sql': 'sql', '.yml': 'yaml', '.toml': 'toml', '.md': 'md' };

function walk(rel) {
  const abs = path.join(PROJECT, rel);
  if (!fs.existsSync(abs)) return [];
  const stat = fs.statSync(abs);
  if (stat.isFile()) return [rel];
  const out = [];
  for (const name of fs.readdirSync(abs).sort()) {
    if (SKIP_DIRS.has(name)) continue;
    const child = path.posix.join(rel, name);
    const childAbs = path.join(PROJECT, child);
    if (fs.statSync(childAbs).isDirectory()) out.push(...walk(child));
    else if (!SKIP_FILES.some((re) => re.test(name))) out.push(child);
  }
  return out;
}

const files = [...new Set(SOURCES.flatMap(walk))];

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

const index = [];
let total = 0;
for (const rel of files) {
  const text = fs.readFileSync(path.join(PROJECT, rel), 'utf8');
  const lines = text.split('\n').length;
  total += lines;
  const lang = LANG[path.extname(rel)] ?? (rel.endsWith('.env.example') ? 'bash' : '');
  const target = path.join(OUT, rel + '.md');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  // Pick a fence longer than any backtick run inside the file.
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = '`'.repeat(longest + 1);
  fs.writeFileSync(
    target,
    `# ${rel}\n\n` +
      `Copy this file to \`project/${rel}\`. ${lines} lines. Generated from the real code: do not edit here.\n\n` +
      `${fence}${lang}\n${text.replace(/\n$/, '')}\n${fence}\n`,
  );
  index.push(`| [${rel}](${encodeURI(rel)}.md) | ${lines} |`);
}

fs.writeFileSync(
  path.join(OUT, 'README.md'),
  `# Appendix: full source listing\n\n` +
    `Every backend file, copied from the real code on ${new Date().toISOString().slice(0, 10)}. ` +
    `${files.length} files, ${total} lines.\n\n` +
    `Regenerate after any code change:\n\n\`\`\`bash\ncd project\nnode backend-guide/tools/build-listings.mjs\n\`\`\`\n\n` +
    `Secrets are never listed (\`.env\` is skipped; \`.env.example\` is listed).\n\n` +
    `| File | Lines |\n|---|---|\n${index.join('\n')}\n`,
);

console.log(`Wrote ${files.length} files (${total} lines) to ${path.relative(PROJECT, OUT)}`);

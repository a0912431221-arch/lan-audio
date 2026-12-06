import { readFile, writeFile, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const root = fileURLToPath(new URL('../', import.meta.url));
const dir = path.resolve(root, process.argv[2] || 'dist');
const config = JSON.parse(await readFile(path.join(root, 'website/release.json'), 'utf8'));
const lines = [];
for (const { filename } of Object.values(config.assets)) {
  if (!/^[A-Za-z0-9_.-]+$/.test(filename)) throw new Error('Unsafe asset filename');
  const file = path.join(dir, filename);
  if (!(await stat(file)).isFile()) throw new Error('Release binary missing: ' + filename);
  lines.push(createHash('sha256').update(await readFile(file)).digest('hex') + '  ' + filename);
}
await writeFile(path.join(dir, 'SHA256SUMS.txt'), lines.join('\n') + '\n');
console.log('SHA256SUMS.txt written for the two release binaries');

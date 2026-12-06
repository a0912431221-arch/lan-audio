import { readFileSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { validateRepository } from './release-validate.mjs';
const root = fileURLToPath(new URL('../', import.meta.url));
const repository = process.env.GITHUB_REPOSITORY;
const tag = process.env.RELEASE_TAG;
const release = validateRepository(root, { tag, repository });
if (!process.env.GH_TOKEN) throw new Error('GH_TOKEN is required to publish');
const dir = path.join(root, process.argv[2] || 'release-assets');
const binaryNames = Object.values(release.assets).map(item => item.filename);
for (const name of [...binaryNames, 'SHA256SUMS.txt']) readFileSync(path.join(dir, name));
function gh(args, allowFailure = false) {
  const result = spawnSync('gh', args, { encoding: 'utf8', timeout: 120000, maxBuffer: 8 * 1024 * 1024 });
  if (result.error) throw result.error;
  if (result.status && !allowFailure) throw new Error(result.stderr || 'GitHub release command failed');
  return result;
}
const view = gh(['release', 'view', tag, '--repo', repository, '--json', 'assets'], true);
if (view.status) {
  gh(['release', 'create', tag, ...readdirSync(dir).map(name => path.join(dir, name)), '--repo', repository, '--verify-tag', '--prerelease', '--title', `局域听 ${release.version} 测试版`, '--notes-file', path.join(root, 'website/release-notes.md')]);
} else {
  const existing = JSON.parse(view.stdout).assets;
  for (const name of readdirSync(dir)) {
    const prior = existing.find(asset => asset.name === name);
    if (prior && binaryNames.includes(name)) {
      const response = await fetch(`https://github.com/${repository}/releases/download/${tag}/${name}`, { signal: AbortSignal.timeout(120000) });
      if (!response.ok) throw new Error(`Cannot verify existing binary ${name}`);
      const remote = createHash('sha256').update(Buffer.from(await response.arrayBuffer())).digest('hex');
      const local = createHash('sha256').update(readFileSync(path.join(dir, name))).digest('hex');
      if (remote !== local) throw new Error(`Refusing to replace an existing binary ${name}; publish a new version instead`);
      continue;
    }
    gh(['release', 'upload', tag, path.join(dir, name), '--repo', repository, ...(prior ? ['--clobber'] : [])]);
  }
}
console.log(`Release assets published: https://github.com/${repository}/releases/tag/${tag}`);

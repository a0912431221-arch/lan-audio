import { cp, mkdir, writeFile, readFile } from 'node:fs/promises';
import { resolveRelease } from '../website/release-config.mjs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const args = process.argv.slice(2), option = key => { const index = args.indexOf(key); return index < 0 ? undefined : args[index + 1]; };
const config = JSON.parse(await readFile(path.join(root, 'website/release.json'), 'utf8'));
if (option('--repository')) { config.repository = option('--repository'); config.repositoryConfirmed = true; }
resolveRelease(config, null);
if (config.repositoryConfirmed && !args.includes('--offline')) {
  const headers = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
  if (process.env.GH_TOKEN) headers.Authorization = `Bearer ${process.env.GH_TOKEN}`;
  const response = await fetch(`https://api.github.com/repos/${config.repository}/releases/tags/v${config.version}`, { headers, signal: AbortSignal.timeout(15000) });
  if (response.ok) {
    const release = await response.json();
    config.publishedRelease = { tag_name: release.tag_name, draft: release.draft, published_at: release.published_at,
      assets: release.assets.map(({ name, size, browser_download_url }) => ({ name, size, browser_download_url })) };
  } else if (response.status === 404) config.publishedRelease = null;
  else throw new Error(`GitHub release lookup failed: HTTP ${response.status}`);
}
const out = path.resolve(root, option('--out') || '_site');
if (out === root || !out.startsWith(root + path.sep)) throw new Error('Site output must be a dedicated directory inside the project');
await mkdir(out, { recursive: true });
for (const name of ['index.html', 'style.css', 'app.js', 'release-config.mjs', 'mark.svg']) await cp(path.join(root, 'website', name), path.join(out, name));
await writeFile(path.join(out, 'release.json'), JSON.stringify(config, null, 2) + '\n');
await writeFile(path.join(out, '.nojekyll'), '');
console.log(JSON.stringify({ output: out, version: config.version, downloadsReady: resolveRelease(config).complete }, null, 2));

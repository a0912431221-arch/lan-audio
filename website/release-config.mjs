export function resolveRelease(config, release = config.publishedRelease) {
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(config.version)) throw new Error('Invalid release version');
  if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]+$/.test(config.repository)) throw new Error('Invalid repository');
  const tag = `v${config.version}`;
  const base = `https://github.com/${config.repository}`;
  const published = config.repositoryConfirmed === true && release?.draft === false && release.tag_name === tag;
  const assets = published && Array.isArray(release.assets) ? release.assets : [];
  const find = filename => {
    if (!/^[A-Za-z0-9_.-]+$/.test(filename)) throw new Error('Invalid asset filename');
    const url = `${base}/releases/download/${tag}/${filename}`;
    const asset = assets.find(item => item.name === filename && item.size > 0 && item.browser_download_url === url);
    return { url: asset ? url : null, bytes: asset?.size || 0 };
  };
  const windows = find(config.assets.windows.filename), android = find(config.assets.android.filename);
  return {
    version: config.version, tag, windows, android,
    complete: Boolean(windows.url && android.url),
    sourceUrl: config.repositoryConfirmed ? base : null,
    releaseUrl: published ? `${base}/releases/tag/${tag}` : null,
    checksums: find('SHA256SUMS.txt'), publishedAt: published ? release.published_at || null : null
  };
}

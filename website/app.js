import { resolveRelease } from './release-config.mjs';
const status = document.querySelector('#release-status');
const share = document.querySelector('#share-page');
share?.addEventListener('click', async () => {
  const url = new URL('./#download', location.href).href;
  try {
    await navigator.clipboard.writeText(url);
    share.textContent = '已复制，可发给其他电脑';
    setTimeout(() => { share.textContent = '复制下载页链接'; }, 2500);
  } catch {
    window.prompt('复制这个下载页链接发给其他电脑', url);
  }
});
function showLink(element, url) {
  if (!url) return;
  element.href = url; element.classList.remove('hidden');
}
function render(config, result) {
  document.querySelectorAll('[data-version]').forEach(node => { node.textContent = result.version; });
  for (const platform of ['windows', 'android']) {
    const anchor = document.querySelector(`[data-download="${platform}"]`), asset = result[platform];
    const caption = document.querySelector(`[data-size="${platform}"]`);
    if (asset.url) {
      anchor.href = asset.url; anchor.removeAttribute('aria-disabled');
      anchor.firstChild.textContent = platform === 'windows' ? '下载 Windows EXE ' : '下载 Android APK ';
      caption.textContent = `v${result.version} · ${(asset.bytes / 1024 / 1024).toFixed(1)} MB · GitHub Releases`;
    }
  }
  document.querySelectorAll('[data-source]').forEach(node => showLink(node, result.sourceUrl));
  showLink(document.querySelector('#release-link'), result.releaseUrl);
  showLink(document.querySelector('#checksum-link'), result.checksums.url);
  status.textContent = result.complete ? `当前公开测试版 v${result.version}。下载的是应用安装文件。` : '公开下载文件正在准备中；教程可先阅读，文件发布后这里会显示下载按钮。';
}
try {
  const response = await fetch(new URL('./release.json', import.meta.url), { cache: 'no-cache' });
  if (!response.ok) throw new Error('Version configuration unavailable');
  const config = await response.json();
  resolveRelease(config, null);
  let release = config.publishedRelease;
  if (!release && config.repositoryConfirmed) {
    try {
      const api = await fetch(`https://api.github.com/repos/${config.repository}/releases/tags/v${config.version}`, { signal: AbortSignal.timeout(8000) });
      if (api.ok) release = await api.json();
    } catch { /* Retain honest unavailable state when the public API cannot be reached. */ }
  }
  render(config, resolveRelease(config, release));
} catch {
  status.textContent = '暂时无法读取下载信息，请稍后刷新。使用教程仍可阅读。';
  document.querySelectorAll('[data-version]').forEach(node => { node.textContent = '测试版'; });
}

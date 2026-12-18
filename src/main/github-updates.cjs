const { repository } = require('../../package.json');
const { APP_ID, APP_VERSION } = require('../shared/branding.cjs');
const { downloadArtifact, isNewer } = require('./update-feed.cjs');

const repo = /^github:([\w.-]+\/[\w.-]+)$/.exec(repository)?.[1];
const releasesURL = `https://github.com/${repo}/releases`;
const apiURL = `https://api.github.com/repos/${repo}/releases?per_page=20`;
const stableTag = /^v?((?:0|[1-9]\d{0,7})\.(?:0|[1-9]\d{0,7})\.(?:0|[1-9]\d{0,7}))$/;

function assetName(kind, arch, version) {
  const name = `${APP_ID}-${version}`;
  if (arch === 'arm64' && kind === 'mac') return `${name}-darwin-arm64.zip`;
  if (arch === 'x64' && kind === 'setup') return `${name}-windows-x64-setup.exe`;
  if (!['arm64', 'x64'].includes(arch)) return;
  if (kind === 'zip') return `${name}-windows-${arch}.zip`;
  if (kind === 'tar') return `${name}-linux-${arch}.tar.gz`;
  if (kind === 'deb') return `${APP_ID}_${version}_${arch === 'x64' ? 'amd64' : arch}.deb`;
}

// Only send the actual changelog to the dashboard, never the download table or banner.
function changes(body) {
  if (typeof body !== 'string') return '';
  const section = body.match(/<!-- artemio:changes -->([\s\S]*?)<!-- \/artemio:changes -->/);
  const heading = /^#{1,4}\s+(?:what['’]s (?:changed|new)|changes|изменения|что нового)\s*$/im;
  const text = section?.[1] ?? body.split(heading).at(-1);
  if (!section && text === body && body.includes('### Downloads')) return '';
  const notes = text.split(/\*\*Full Changelog\*\*|<a href=|^#{1,4} (?:Downloads|Before installing)/im)[0]
    .replace(heading, '').replace(/^#{1,5} +/gm, '').replace(/^[*-] +/gm, '• ')
    .replace(/ in https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/(\d+)/g, ' (#$1)')
    .replace(/\[([^\]\n]+)\]\([^)\n]*\)/g, '$1').replaceAll('**', '').replaceAll('`', '')
    .replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').trim();
  return notes.length > 2000 ? notes.slice(0, 1999) + '…' : notes;
}

function readReleases(data, kind, arch, current = APP_VERSION) {
  if (!Array.isArray(data)) throw new Error('Invalid release list.');
  const stable = new Map();
  for (const release of data) {
    const tag = release?.tag_name;
    const version = typeof tag === 'string' && stableTag.exec(tag)?.[1];
    if (!version || release.draft || release.prerelease || !Date.parse(release.published_at)) continue;
    if (!stable.has(version)) stable.set(version, release);
  }
  const versions = [...stable.keys()].sort((a, b) => a === b ? 0 : isNewer(a, b) ? -1 : 1);
  const history = versions.slice(0, 10).map(version => {
    const release = stable.get(version);
    return { version, published: release.published_at, notes: changes(release.body) };
  });
  const version = versions[0];
  if (!version || !isNewer(version, current)) return { history };
  const latest = stable.get(version);
  const file = assetName(kind, arch, version);
  const asset = file && latest.assets?.find(item => item.name === file && item.state === 'uploaded');
  const sha256 = /^sha256:([a-f0-9]{64})$/.exec(asset?.digest)?.[1];
  const result = { history, version };
  if (sha256 && Number.isSafeInteger(asset.size) && asset.size > 0 && asset.size <= 4 * 1024 ** 3) {
    result.artifact = { version, file, tag: latest.tag_name, size: asset.size, sha256 };
  }
  return result;
}

function createGitHubFeed(kind, arch, request = fetch) {
  let etag, cached;
  async function check(signal) {
    if (!repo) throw new Error('Missing GitHub repository.');
    const headers = { Accept: 'application/vnd.github+json', 'User-Agent': APP_ID + '/' + APP_VERSION };
    if (etag) headers['If-None-Match'] = etag;
    const response = await request(apiURL, { signal, redirect: 'error', headers });
    if (response.status === 304 && cached) return cached;
    if (!response.ok) throw new Error('Could not check GitHub releases.');
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > 2 * 1024 ** 2) throw new Error('Release list too large.');
      chunks.push(chunk);
    }
    cached = readReleases(JSON.parse(Buffer.concat(chunks).toString('utf8')), kind, arch);
    etag = response.headers.get('etag');
    return cached;
  }

  async function download(artifact, directory, signal, progress) {
    // Construct the URL from a stable tag and the expected package name, never from release text.
    const url = releasesURL + '/download/' + artifact.tag + '/' + artifact.file;
    return downloadArtifact(artifact, kind, directory, signal, async () => {
      let response = await request(url, { signal, redirect: 'manual' });
      if (response.status === 302) {
        const location = new URL(response.headers.get('location'));
        if (location.origin !== 'https://release-assets.githubusercontent.com' || location.username || location.password) {
          throw new Error('Unexpected release asset redirect.');
        }
        response = await request(location, { signal, redirect: 'error' });
      }
      if (!response.ok) throw new Error('Release asset unavailable.');
      return response.body;
    }, progress);
  }

  return { check, download };
}

module.exports = { createGitHubFeed, readReleases, releasesURL };

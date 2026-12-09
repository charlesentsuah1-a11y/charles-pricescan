import fs from 'fs';
import path from 'path';

export type PersistenceMode = 'kv' | 'github' | 'file';

interface RemoteStoreOptions {
  primaryFilePath: string;
  bundledSeedPaths?: string[];
  tmpFileName: string;
  kvKey: string;
  githubDefaultPath: string;
}

const TMP_DIR = '/tmp/cake_stock_query';
const githubShaCache = new Map<string, string>();

function isSafeHttpsUrl(rawUrl: string): URL | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') {
      return null;
    }
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '169.254.169.254' ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function getKvConfig(): {url: URL; token: string} | null {
  const rawUrl = (
    process.env.KV_REST_API_URL ||
    process.env.UPSTASH_REDIS_REST_URL ||
    ''
  ).trim();
  const token = (
    process.env.KV_REST_API_TOKEN ||
    process.env.UPSTASH_REDIS_REST_TOKEN ||
    ''
  ).trim();
  if (!rawUrl || !token) return null;
  const parsed = isSafeHttpsUrl(rawUrl);
  if (!parsed) return null;
  return {url: parsed, token};
}

function getGitHubConfig(defaultPath: string): {
  token: string;
  owner: string;
  repo: string;
  branch: string;
  filePath: string;
} | null {
  const token = (process.env.GITHUB_TOKEN || '').trim();
  if (!token) return null;

  let repoSlug = (process.env.GITHUB_REPO || '').trim();
  if (!repoSlug && process.env.VERCEL_GIT_REPO_OWNER && process.env.VERCEL_GIT_REPO_SLUG) {
    repoSlug = `${process.env.VERCEL_GIT_REPO_OWNER.trim()}/${process.env.VERCEL_GIT_REPO_SLUG.trim()}`;
  }
  if (!repoSlug) return null;

  repoSlug = repoSlug
    .replace(/^https?:\/\/github\.com\//i, '')
    .replace(/^github\.com\//i, '')
    .replace(/\.git$/i, '')
    .replace(/^\/+|\/+$/g, '');

  const parts = repoSlug.split('/').map((s) => s.trim()).filter(Boolean);
  if (parts.length !== 2) return null;
  const [owner, repo] = parts;
  if (!/^[a-zA-Z0-9._-]+$/.test(owner) || !/^[a-zA-Z0-9._-]+$/.test(repo)) {
    return null;
  }
  const branch =
    (process.env.GITHUB_BRANCH || process.env.VERCEL_GIT_COMMIT_REF || 'main').trim() || 'main';
  const cleanPath = defaultPath.replace(/^\/+/, '');
  return {token, owner, repo, branch, filePath: cleanPath};
}

export function getActivePersistenceMode(defaultGithubPath = 'data/auth_store.json'): PersistenceMode {
  if (getKvConfig()) return 'kv';
  if (getGitHubConfig(defaultGithubPath)) return 'github';
  return 'file';
}

export function readLocalOrTmpJson(options: RemoteStoreOptions): string | null {
  const tmpPath = path.join(TMP_DIR, options.tmpFileName);
  const candidates = [tmpPath, options.primaryFilePath, ...(options.bundledSeedPaths ?? [])];

  // Prefer the most recently modified valid JSON file between /tmp and primary
  let bestRaw: string | null = null;
  let bestMtime = -1;

  for (const candidate of candidates) {
    try {
      if (!fs.existsSync(candidate)) continue;
      const stat = fs.statSync(candidate);
      const raw = fs.readFileSync(candidate, 'utf8');
      if (!raw.trim()) continue;
      if (stat.mtimeMs >= bestMtime) {
        bestMtime = stat.mtimeMs;
        bestRaw = raw;
      }
    } catch {
      // Ignore unreadable candidates
    }
  }
  return bestRaw;
}

export function writeLocalOrTmpJson(options: RemoteStoreOptions, jsonText: string): void {
  const writeTargets = [options.primaryFilePath, path.join(TMP_DIR, options.tmpFileName)];
  for (const target of writeTargets) {
    try {
      const dir = path.dirname(target);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, {recursive: true});
      }
      const tmpTarget = `${target}.tmp`;
      fs.writeFileSync(tmpTarget, jsonText, 'utf8');
      fs.renameSync(tmpTarget, target);
      if (target === options.primaryFilePath) {
        return;
      }
    } catch {
      // Read-only filesystem (e.g. Vercel /var/task) falls back to /tmp
    }
  }
}

export async function readRemoteJson(options: RemoteStoreOptions): Promise<string | null> {
  const kv = getKvConfig();
  if (kv) {
    try {
      const endpoint = new URL(`/get/${encodeURIComponent(options.kvKey)}`, kv.url);
      const res = await fetch(endpoint.toString(), {
        headers: {Authorization: `Bearer ${kv.token}`},
        signal: AbortSignal.timeout(4000),
      });
      if (res.ok) {
        const body = (await res.json()) as {result?: unknown};
        if (typeof body.result === 'string' && body.result.trim()) {
          writeLocalOrTmpJson(options, body.result);
          return body.result;
        }
      }
    } catch {
      // Fall through to GitHub / local
    }
  }

  const gh = getGitHubConfig(options.githubDefaultPath);
  if (gh) {
    try {
      const apiUrl = `https://api.github.com/repos/${encodeURIComponent(gh.owner)}/${encodeURIComponent(gh.repo)}/contents/${gh.filePath}?ref=${encodeURIComponent(gh.branch)}`;
      const res = await fetch(apiUrl, {
        headers: {
          Authorization: `Bearer ${gh.token}`,
          Accept: 'application/vnd.github+json',
          'User-Agent': 'CAKES-Stock-Query/1.0',
        },
        signal: AbortSignal.timeout(5000),
      });
      if (res.ok) {
        const body = (await res.json()) as {content?: string; sha?: string};
        if (typeof body.sha === 'string') {
          githubShaCache.set(`${gh.owner}/${gh.repo}/${gh.filePath}`, body.sha);
        }
        if (typeof body.content === 'string') {
          const decoded = Buffer.from(body.content.replace(/\s+/g, ''), 'base64').toString('utf8');
          if (decoded.trim()) {
            writeLocalOrTmpJson(options, decoded);
            return decoded;
          }
        }
      }
    } catch {
      // Fall through to local/tmp
    }
  }

  return readLocalOrTmpJson(options);
}

export async function writeRemoteJson(options: RemoteStoreOptions, jsonText: string): Promise<void> {
  writeLocalOrTmpJson(options, jsonText);

  const kv = getKvConfig();
  if (kv) {
    try {
      const endpoint = new URL(`/set/${encodeURIComponent(options.kvKey)}`, kv.url);
      await fetch(endpoint.toString(), {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${kv.token}`,
          'Content-Type': 'text/plain; charset=utf-8',
        },
        body: jsonText,
        signal: AbortSignal.timeout(4500),
      });
    } catch {
      // Ignore transient KV write failure; local /tmp copy remains
    }
  }

  const gh = getGitHubConfig(options.githubDefaultPath);
  if (gh) {
    const cacheKey = `${gh.owner}/${gh.repo}/${gh.filePath}`;
    const apiUrl = `https://api.github.com/repos/${encodeURIComponent(gh.owner)}/${encodeURIComponent(gh.repo)}/contents/${gh.filePath}`;

    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        let sha = githubShaCache.get(cacheKey);
        if (!sha || attempt > 0) {
          const getRes = await fetch(`${apiUrl}?ref=${encodeURIComponent(gh.branch)}`, {
            headers: {
              Authorization: `Bearer ${gh.token}`,
              Accept: 'application/vnd.github+json',
              'User-Agent': 'CAKES-Stock-Query/1.0',
            },
            signal: AbortSignal.timeout(4000),
          });
          if (getRes.ok) {
            const meta = (await getRes.json()) as {sha?: string};
            sha = meta.sha;
            if (sha) githubShaCache.set(cacheKey, sha);
          }
        }

        const putRes = await fetch(apiUrl, {
          method: 'PUT',
          headers: {
            Authorization: `Bearer ${gh.token}`,
            Accept: 'application/vnd.github+json',
            'Content-Type': 'application/json',
            'User-Agent': 'CAKES-Stock-Query/1.0',
          },
          body: JSON.stringify({
            message: `Sync ${gh.filePath} via CAKE's Stock Query [skip ci]`,
            content: Buffer.from(jsonText, 'utf8').toString('base64'),
            branch: gh.branch,
            ...(sha ? {sha} : {}),
          }),
          signal: AbortSignal.timeout(6000),
        });

        if (putRes.ok) {
          const updated = (await putRes.json()) as {content?: {sha?: string}};
          if (updated.content?.sha) {
            githubShaCache.set(cacheKey, updated.content.sha);
          }
          break;
        }
        if (putRes.status === 409 || putRes.status === 422) {
          githubShaCache.delete(cacheKey);
          continue;
        }
        console.error(`GitHub sync for ${gh.filePath} returned HTTP ${putRes.status}`);
        break;
      } catch (err) {
        console.error('GitHub sync request error:', err instanceof Error ? err.message : err);
        break;
      }
    }
  }
}

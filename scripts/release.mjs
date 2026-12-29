// 发版计划与清理。规则：首个正式版为 0.1.1，之后逐次加补丁号；
// 开发版为“下一正式版本+提交前 8 位”，正式版的 package.json 版本必须等于下一正式版本。
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const APP_PATHS = ['server', 'web', 'scripts/package.mjs', 'start.bat', 'start.command', 'package.json', 'package-lock.json', 'vite.config.js'];
const run = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

const isStable = (r) => !r.draft && !r.prerelease && /^v\d+\.\d+\.\d+$/.test(r.tag_name);
const byVersion = (a, b) => {
  const [x, y] = [a, b].map((r) => r.tag_name.slice(1).split('.').map(Number));
  return y[0] - x[0] || y[1] - x[1] || y[2] - x[2];
};
const byDate = (a, b) => b.published_at.localeCompare(a.published_at);

export function nextVersion(releases) {
  const stable = releases.filter(isStable).sort(byVersion)[0];
  const [major, minor, patch] = (stable?.tag_name.slice(1) ?? '0.1.0').split('.').map(Number);
  return `${major}.${minor}.${patch + 1}`;
}

// 无正式版时保留最新 5 个开发版；有正式版时保留 1 个回退版与正式版之后最新 4 个开发版
export function staleReleases(releases) {
  const dev = releases.filter((r) => !r.draft && r.prerelease).sort(byDate);
  const stable = releases.filter(isStable).sort(byVersion)[0];
  if (!stable) return dev.slice(5);
  const newer = dev.filter((r) => r.published_at > stable.published_at);
  const older = dev.filter((r) => r.published_at <= stable.published_at);
  return [...newer.slice(4), ...older.slice(1)];
}

function listReleases() {
  return run('gh', ['api', '--paginate', '--jq', '.[] | {tag_name, draft, prerelease, published_at} | tojson', `repos/${process.env.GH_REPO}/releases`])
    .split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

function plan() {
  const { EVENT, RELEASE, GITHUB_REF, GITHUB_SHA, GITHUB_OUTPUT } = process.env;
  const stable = EVENT === 'workflow_dispatch' && RELEASE === 'true';
  const releases = listReleases();
  const next = nextVersion(releases);
  if (stable) {
    const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
    if (GITHUB_REF !== 'refs/heads/main') throw new Error('正式版只能从 main 发布');
    if (version !== next) throw new Error(`package.json 版本 ${version} 必须等于下一正式版本 ${next}`);
  }
  const last = releases.filter((r) => !r.draft).sort(byDate)[0];
  const changed = !last || run('git', ['diff', '--name-only', last.tag_name, 'HEAD', '--', ...APP_PATHS]).trim() !== '';
  const version = stable ? next : `${next}+${GITHUB_SHA.slice(0, 8)}`;
  const out = { version, publish: stable || (EVENT === 'push' && changed), prerelease: !stable };
  const text = Object.entries(out).map(([k, v]) => `${k}=${v}\n`).join('');
  appendFileSync(GITHUB_OUTPUT, text);
  console.log(text);
}

function prune() {
  for (const { tag_name: tag } of staleReleases(listReleases())) {
    run('gh', ['release', 'delete', tag, '--yes', '--cleanup-tag']);
    console.log(`已删除 ${tag}`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) ({ plan, prune })[process.argv[2]]();

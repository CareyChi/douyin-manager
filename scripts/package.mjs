// 打包当前平台：自带 Node 运行时，解压即用。用法：node scripts/package.mjs <版本> <目标>
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const [version, target] = process.argv.slice(2);
const platform = { win32: 'windows', darwin: 'macos' }[process.platform];
if (target !== `${platform}-${process.arch}`) throw new Error(`当前环境是 ${platform}-${process.arch}，不能打包 ${target}`);
const win = platform === 'windows';

const name = `douyin-manager-${version.replace('+', '-')}-${target}`;
const dir = path.resolve('release', name);
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });

const node = path.join(dir, win ? 'node.exe' : 'node');
cpSync(process.execPath, node);
cpSync('server', path.join(dir, 'server'), { recursive: true, filter: (f) => !f.endsWith('.test.js') });
cpSync('dist', path.join(dir, 'dist'), { recursive: true });
for (const f of ['LICENSE', 'README.md', win ? 'start.bat' : 'start.command']) cpSync(f, path.join(dir, f));
writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'douyin-manager', version, type: 'module' }));
if (!win) for (const f of [node, path.join(dir, 'start.command')]) chmodSync(f, 0o755);

// 用包内文件实际启动一次；换个端口，避免误连到本机正在运行的程序
const url = 'http://127.0.0.1:5189';
const data = mkdtempSync(path.join(tmpdir(), 'dm-'));
const child = spawn(node, ['server/index.js'], { cwd: dir, env: { ...process.env, DM_DATA_DIR: data, PORT: '5189' }, stdio: 'inherit' });
const exited = new Promise((r) => child.once('exit', r));
try {
  let ok = false;
  for (let i = 0; i < 50 && !ok; i++) {
    await sleep(200);
    ok = await fetch(url + '/api/health').then((r) => r.ok, () => false);
  }
  if (!ok || !(await fetch(url)).ok) throw new Error('打包后的程序无法启动');
} finally {
  child.kill();
  await exited;
  rmSync(data, { recursive: true, force: true });
}

const zip = `${name}.zip`;
rmSync(path.join('release', zip), { force: true });
if (win) execFileSync(path.join(process.env.SystemRoot, 'System32/tar.exe'), ['-a', '-cf', zip, name], { cwd: 'release' });
else execFileSync('zip', ['-qry', zip, name], { cwd: 'release' });
console.log(`release/${zip}`);

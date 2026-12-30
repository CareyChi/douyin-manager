import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import os from 'node:os';
import path from 'node:path';
import { openDb } from './db.js';

test('更新数据库结构前先备份，只留最近一份；新建的和已是最新的不备份', (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'dm-db-')), file = path.join(dir, 'app.db'), copy = path.join(dir, 'app.backup.db');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const open = (nickname, version) => {
    const db = openDb(file);
    if (nickname) db.accounts.put({ id: 'a', mode: 'profile', sec_uid: 'x', nickname });
    if (version != null) db.raw.exec(`PRAGMA user_version=${version}`);
    db.close();
  };
  const saved = () => { const d = new DatabaseSync(copy, { readOnly: true }), { nickname } = d.prepare('SELECT nickname FROM accounts').get(); d.close(); return nickname; };
  open('一'); open(); assert.equal(existsSync(copy), false);
  open('二', 3); open('三', 3); assert.equal(saved(), '二');
  open(); assert.equal(saved(), '三');
  open('四'); open(); assert.equal(saved(), '三');
  assert.deepEqual(readdirSync(dir).filter((n) => n.includes('backup')), ['app.backup.db']);
});

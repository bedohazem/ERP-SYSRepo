import fs from 'node:fs';
import path from 'node:path';

import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { cleanupAutoBackups } from '../../src/main/database/auto-backup';
import { validateErpDatabaseFile } from '../../src/main/database/backup-integrity';
import { closeDb, getDb, getDbPath } from '../../src/main/database/db';
import { getDefaultBackupDir } from '../../src/main/database/pre-update-backup';

const root = path.dirname(getDbPath());
const chosenDir = path.join(root, 'نسخ المحل');

function updateBackups(dir: string) {
  return fs.existsSync(dir)
    ? fs.readdirSync(dir).filter((file) => file.startsWith('erp-auto-update-'))
    : [];
}

function latestVersion(filePath: string) {
  const database = new Database(filePath, { readonly: true });

  try {
    return Number(
      database
        .prepare('SELECT MAX(version) FROM schema_migrations')
        .pluck()
        .get(),
    );
  } finally {
    database.close();
  }
}

/** يرجّع القاعدة لآخر إصدار قبل الحالي، كأن البرنامج لسه متحدث. */
function rewindOneVersion(backupDir: string) {
  const database = getDb();
  const version = Number(
    database
      .prepare('SELECT MAX(version) FROM schema_migrations')
      .pluck()
      .get(),
  );

  database
    .prepare('DELETE FROM schema_migrations WHERE version = ?')
    .run(version);
  database
    .prepare(
      `INSERT INTO app_settings (key, value) VALUES ('auto_backup_dir', ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    )
    .run(backupDir);
  closeDb();

  return version;
}

function cleanFiles() {
  closeDb();

  for (const file of [
    getDbPath(),
    `${getDbPath()}-wal`,
    `${getDbPath()}-shm`,
    chosenDir,
    getDefaultBackupDir(),
    ...updateBackups(root).map((name) => path.join(root, name)),
  ]) {
    fs.rmSync(file, { recursive: true, force: true });
  }
}

describe('backup before a database update', () => {
  beforeEach(() => {
    cleanFiles();
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    cleanFiles();
  });

  it('saves the data as it was before the update, once', () => {
    const version = rewindOneVersion(chosenDir);

    getDb();

    const [backup, ...others] = updateBackups(chosenDir);

    expect(others).toEqual([]);
    expect(backup).toContain(`erp-auto-update-v${version - 1}-`);
    expect(latestVersion(path.join(chosenDir, backup))).toBe(version - 1);
    expect(latestVersion(getDbPath())).toBe(version);
    expect(() =>
      validateErpDatabaseFile(path.join(chosenDir, backup)),
    ).not.toThrow();

    // فتح عادي بعد التحديث من غير نسخة جديدة.
    closeDb();
    getDb();
    expect(updateBackups(chosenDir)).toHaveLength(1);
  });

  it('does not back up a brand new database', () => {
    getDb();

    expect(updateBackups(getDefaultBackupDir())).toEqual([]);
    expect(updateBackups(root)).toEqual([]);
  });

  it('uses the default folder when the chosen one is unavailable', () => {
    fs.writeFileSync(chosenDir, 'not a folder');
    rewindOneVersion(chosenDir);

    getDb();

    expect(updateBackups(getDefaultBackupDir())).toHaveLength(1);
  });

  it('does not start the update when no backup can be saved', () => {
    const version = rewindOneVersion(chosenDir);

    vi.spyOn(fs, 'renameSync').mockImplementation(() => {
      throw new Error('ENOSPC');
    });

    expect(() => getDb()).toThrow('لم يبدأ التحديث');
    closeDb();

    expect(latestVersion(getDbPath())).toBe(version - 1);
    expect(fs.readdirSync(chosenDir)).toEqual([]);

    // بعد حل المشكلة التحديث يكمل عادي.
    vi.restoreAllMocks();
    getDb();
    expect(latestVersion(getDbPath())).toBe(version);
  });

  it('keeps the last five update backups apart from the automatic ones', () => {
    fs.mkdirSync(chosenDir);

    const write = (name: string, ageHours: number) => {
      const file = path.join(chosenDir, name);
      const date = new Date(Date.now() - ageHours * 3_600_000);

      fs.writeFileSync(file, 'x');
      fs.utimesSync(file, date, date);
    };

    for (let i = 0; i < 40; i += 1) write(`erp-auto-hourly-${i}.db`, i);
    for (let i = 0; i < 7; i += 1)
      write(`erp-auto-update-v5${i}-x.db`, 5000 + i);

    cleanupAutoBackups(chosenDir);

    expect(updateBackups(chosenDir).sort()).toEqual(
      [0, 1, 2, 3, 4].map((i) => `erp-auto-update-v5${i}-x.db`),
    );
  });
});

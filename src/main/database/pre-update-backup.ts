import fs from 'node:fs';
import path from 'node:path';

import Database from 'better-sqlite3';
import { app } from 'electron';

import {
  runDatabaseMigrations,
  type DatabaseMigration,
} from './migrations/migrations';
import { getStoreDateKey, getStoreTimeKey } from '../../shared/business-time';

export const BACKUP_SETTING_KEY = 'auto_backup_dir';

export function getDefaultBackupDir() {
  return path.join(app.getPath('documents'), 'ERP-Store-Backups');
}

export function getBackupTimestamp() {
  const now = Date.now();

  return `${getStoreDateKey(now)}-${getStoreTimeKey(now).replace(/:/g, '-')}`;
}

let lastBackupPath: string | null = null;

/** آخر نسخة اتاخدت قبل تحديث في التشغيل الحالي، لعرضها لو التحديث فشل. */
export function getPreUpdateBackupPath() {
  return lastBackupPath;
}

function getBackupDirs(database: Database.Database) {
  const configured = (
    database
      .prepare('SELECT value FROM app_settings WHERE key = ?')
      .get(BACKUP_SETTING_KEY) as { value?: string } | undefined
  )?.value?.trim();

  /*
   * المكان المختار ممكن يكون فلاشة مش متوصلة،
   * فنجرب الافتراضي ثم فولدر قاعدة البيانات نفسها.
   */
  return [
    ...new Set([
      ...(configured ? [configured] : []),
      getDefaultBackupDir(),
      path.dirname(database.name),
    ]),
  ];
}

function assertReadableBackup(filePath: string) {
  const copy = new Database(filePath, { readonly: true, fileMustExist: true });

  try {
    if (copy.pragma('quick_check', { simple: true }) !== 'ok') {
      throw new Error('فشل فحص سلامة النسخة');
    }
  } finally {
    copy.close();
  }
}

function writeBackup(database: Database.Database, dir: string, name: string) {
  fs.mkdirSync(dir, { recursive: true });

  let target = path.join(dir, `${name}.db`);

  for (let counter = 1; fs.existsSync(target); counter += 1) {
    target = path.join(dir, `${name}-${counter}.db`);
  }

  // اسم مؤقت عشان نسخة ناقصة ما تظهرش كأنها سليمة.
  const partial = `${target}.partial`;

  try {
    fs.rmSync(partial, { force: true });

    // Snapshot متزامن ومتسق حتى مع WAL.
    database.prepare('VACUUM INTO ?').run(partial);

    assertReadableBackup(partial);

    fs.renameSync(partial, target);
  } catch (error) {
    fs.rmSync(partial, { force: true });

    throw error;
  }

  return target;
}

/**
 * نسخة من القاعدة قبل ما التحديث يغيّر شكلها.
 * لو مفيش أي مكان ينفع للحفظ، التحديث ما يبدأش.
 */
function backupBeforeUpdate(
  database: Database.Database,
  fromVersion: number,
): void {
  // قاعدة جديدة لسه فاضية، مفيش بيانات نحميها.
  if (!database.prepare('SELECT 1 FROM users LIMIT 1').get()) {
    return;
  }

  const name = `erp-auto-update-v${fromVersion}-${getBackupTimestamp()}`;

  for (const dir of getBackupDirs(database)) {
    try {
      lastBackupPath = writeBackup(database, dir, name);

      return;
    } catch (error) {
      console.error('Pre-update backup failed:', dir, error);
    }
  }

  throw new Error(
    'تعذر حفظ نسخة احتياطية قبل تحديث قاعدة البيانات، فلم يبدأ التحديث. تأكد من وجود مساحة فاضية على الجهاز ثم افتح البرنامج مرة أخرى.',
  );
}

export function runMigrationsWithBackup(
  database: Database.Database,
  migrations: DatabaseMigration[],
): void {
  runDatabaseMigrations(database, migrations, (fromVersion) =>
    backupBeforeUpdate(database, fromVersion),
  );
}

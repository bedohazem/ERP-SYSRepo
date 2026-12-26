import os from 'node:os';
import { getDb } from './db';
import { readSystemClockMs } from './system-clock';
import {
  readWindowsClockEvents,
  sumClockShiftAfter,
} from './windows-clock-events';

/**
 * آخر وقت موثوق، ومعاه عداد تشغيل الجهاز في نفس اللحظة.
 *
 * العداد ما بيتأثرش بتغيير الساعة، وبيكمل لما البرنامج يتقفل أو
 * الجهاز ينام، فبيبين الساعة المفروض تكون كام لما البرنامج يفتح تاني.
 */
export type ClockAnchor = { wallMs: number; uptimeMs: number };

type SavedClockAnchor = ClockAnchor & {
  /** آخر تغيير ساعة في سجل Windows كان معروف وقتها. */
  eventId: number | null;
};

const REFERENCE_KEY = 'system_clock_last_seen_epoch_ms';
const UPTIME_KEY = 'system_clock_last_seen_uptime_ms';

let remembered: SavedClockAnchor | null = null;

/** undefined = يتقرا من سجل Windows مع أول حفظ. */
let knownEventId: number | null | undefined;

/** التغييرات اللي حصلت لحد دلوقتي اتراجعت، فما تتحسبش تاني. */
export function forgetKnownClockEvents(): void {
  knownEventId = undefined;
}

function readLatestEventId(): number | null {
  const events = readWindowsClockEvents();

  return events && Math.max(0, ...events.map((event) => event.id));
}

export function readUptimeMs(): number {
  return Math.round(os.uptime() * 1000);
}

function writeSetting(key: string, value: string) {
  getDb()
    .prepare(
      `
      INSERT INTO app_settings (key, value)
      VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
      `,
    )
    .run(key, value);
}

export function saveClockAnchor(wallMs: number): void {
  if (knownEventId === undefined) {
    knownEventId = readLatestEventId();
  }

  const anchor = {
    wallMs,
    uptimeMs: readUptimeMs(),
    eventId: knownEventId,
  };

  getDb().transaction(() => {
    writeSetting(REFERENCE_KEY, String(wallMs));
    writeSetting(UPTIME_KEY, JSON.stringify(anchor));
  })();

  remembered = anchor;
}

export function readClockAnchor(): SavedClockAnchor | null {
  const value = getDb()
    .prepare('SELECT value FROM app_settings WHERE key = ?')
    .pluck()
    .get(UPTIME_KEY) as string | undefined;

  try {
    const anchor = JSON.parse(value || 'null') as SavedClockAnchor | null;

    remembered =
      anchor &&
      Number.isFinite(anchor.wallMs) &&
      Number.isFinite(anchor.uptimeMs)
        ? anchor
        : null;
  } catch {
    remembered = null;
  }

  return remembered;
}

/** النسخة المسترجعة ممكن تكون فيها قياسات قديمة أو من جهاز تاني. */
export function keepClockAnchorAfterRestore(): void {
  if (remembered) {
    writeSetting(UPTIME_KEY, JSON.stringify(remembered));
  } else {
    getDb().prepare('DELETE FROM app_settings WHERE key = ?').run(UPTIME_KEY);
  }
}

/**
 * نقطة نحسب منها الوقت الصحيح بعد فتح البرنامج.
 *
 * - null: مفيش دليل إن الساعة اتغيرت.
 * - unknown: الساعة اتغيرت، والوقت الصحيح مش معروف.
 */
export function traceClockSinceAnchor(
  toleranceMs: number,
): ClockAnchor | 'unknown' | null {
  const anchor = readClockAnchor();

  if (!anchor) {
    return null;
  }

  const wallMs = readSystemClockMs();
  const uptimeMs = readUptimeMs();

  if (uptimeMs >= anchor.uptimeMs) {
    return anchor;
  }

  /*
   * العداد بدأ من الأول، يعني الجهاز اتعمله Restart بعد آخر وقت
   * موثوق. أقل وقت ممكن يكون عدى هو مدة التشغيل الحالية.
   */
  if (wallMs + toleranceMs < anchor.wallMs + uptimeMs) {
    return 'unknown';
  }

  const events =
    typeof anchor.eventId === 'number' ? readWindowsClockEvents() : null;

  if (!events) {
    return null;
  }

  return {
    wallMs: wallMs - sumClockShiftAfter(Number(anchor.eventId), events),
    uptimeMs,
  };
}

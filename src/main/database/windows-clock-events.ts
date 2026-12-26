import { execFileSync } from 'node:child_process';
import path from 'node:path';

/** تغيير واحد في ساعة Windows، من سجل أحداث النظام. */
export type ClockChangeEvent = {
  /** رقم الحدث في السجل، وبيزيد مع كل حدث جديد. */
  id: number;
  oldMs: number;
  newMs: number;
  /** Windows ظبط ساعته من ساعة اللوحة الأم بعد تشغيل أو سكون. */
  hardwareSync: boolean;
};

const HARDWARE_SYNC_REASON = '2';

const MAX_EVENTS = 200;

/** يقرأ ناتج wevtutil. */
export function parseClockChangeEvents(xml: string): ClockChangeEvent[] {
  return (xml.match(/<Event[\s>][\s\S]*?<\/Event>/g) ?? []).flatMap((event) => {
    const field = (name: string) =>
      event.match(new RegExp(`<Data Name=['"]${name}['"]>([^<]*)</Data>`))?.[1];

    const id = Number(
      event.match(/<EventRecordID>(\d+)<\/EventRecordID>/)?.[1],
    );
    const oldMs = Date.parse(field('OldTime') ?? '');
    const newMs = Date.parse(field('NewTime') ?? '');

    return Number.isFinite(id) &&
      Number.isFinite(oldMs) &&
      Number.isFinite(newMs)
      ? [
          {
            id,
            oldMs,
            newMs,
            hardwareSync: field('Reason') === HARDWARE_SYNC_REASON,
          },
        ]
      : [];
  });
}

/** مجموع تحريك الساعة بعد حدث معين. الضبط التلقائي بعد السكون مش تغيير. */
export function sumClockShiftAfter(
  eventId: number,
  events: ClockChangeEvent[],
): number {
  return events
    .filter((event) => event.id > eventId && !event.hardwareSync)
    .reduce((total, event) => total + event.newMs - event.oldMs, 0);
}

/**
 * Windows بيسجل كل تغيير في ساعته (Kernel-General، حدث رقم 1)،
 * والسجل بيفضل موجود بعد إعادة تشغيل الجهاز. null لو تعذرت القراءة.
 */
export function readWindowsClockEvents(): ClockChangeEvent[] | null {
  if (process.platform !== 'win32') {
    return null;
  }

  try {
    const xml = execFileSync(
      path.join(
        process.env.SystemRoot || 'C:\\Windows',
        'System32',
        'wevtutil.exe',
      ),
      [
        'qe',
        'System',
        "/q:*[System[Provider[@Name='Microsoft-Windows-Kernel-General'] and (EventID=1)]]",
        `/c:${MAX_EVENTS}`,
        '/rd:true',
        '/f:xml',
      ],
      {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 5000,
        maxBuffer: 8 * 1024 * 1024,
      },
    );

    return parseClockChangeEvents(xml);
  } catch (error) {
    console.error('Failed to read Windows clock change events:', error);

    return null;
  }
}

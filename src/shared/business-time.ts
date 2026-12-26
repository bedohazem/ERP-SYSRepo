/**
 * ERP time policy:
 *
 * - Stored timestamps represent UTC instants.
 * - Store calendar and display use Africa/Cairo.
 * - Business dates are calendar keys, not timestamps.
 * - Shift accounting dates are resolved separately.
 * - No network access is required.
 */

export const BUSINESS_TIME_ZONE = 'Africa/Cairo';

const DAY_KEY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const STORE_FORMATTER = new Intl.DateTimeFormat('en-GB-u-ca-gregory-nu-latn', {
  timeZone: BUSINESS_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

export function isValidBusinessDate(value: unknown): value is string {
  if (typeof value !== 'string' || !DAY_KEY_PATTERN.test(value)) {
    return false;
  }

  const date = new Date(value + 'T00:00:00.000Z');

  return (
    Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
  );
}

function getStoreDateTimeParts(epochMs: number) {
  if (!Number.isFinite(epochMs)) {
    throw new RangeError('Invalid timestamp');
  }

  const parts = STORE_FORMATTER.formatToParts(new Date(epochMs));

  return new Map(parts.map((part) => [part.type, part.value]));
}

export function getStoreDateKey(epochMs: number = Date.now()): string {
  const parts = getStoreDateTimeParts(epochMs);

  return [
    String(parts.get('year') || '').padStart(4, '0'),
    parts.get('month'),
    parts.get('day'),
  ].join('-');
}

export function isPreviousBusinessDate(
  businessDate: unknown,
  today: string = getStoreDateKey(),
): boolean {
  return (
    isValidBusinessDate(businessDate) &&
    isValidBusinessDate(today) &&
    businessDate < today
  );
}

export function getStoreTimeKey(epochMs: number = Date.now()): string {
  const parts = getStoreDateTimeParts(epochMs);

  return [parts.get('hour'), parts.get('minute'), parts.get('second')].join(
    ':',
  );
}

/**
 * علامة اتجاه غير مرئية (LRM): من غيرها "09:28 PM" بيتقلب
 * لـ "PM 09:28" لما يتكتب جوه جملة عربي.
 */
export function keepLeftToRight(text: string): string {
  return '\u200e' + text;
}

/** وقت العرض للمستخدم: 12 ساعة، مثل "09:28 PM". */
export function formatStoreTime(epochMs: number): string {
  const [hour, minute] = getStoreTimeKey(epochMs).split(':');
  const hour24 = Number(hour);
  const hour12 = String(hour24 % 12 || 12).padStart(2, '0');

  return `${hour12}:${minute} ${hour24 < 12 ? 'AM' : 'PM'}`;
}

/** تاريخ ووقت العرض للمستخدم، مثل "26/12/2026 09:28 PM". */
export function formatStoreDateTime(epochMs: number): string {
  const date = getStoreDateKey(epochMs).split('-').reverse().join('/');

  return keepLeftToRight(`${date} ${formatStoreTime(epochMs)}`);
}

/**
 * SQLite CURRENT_TIMESTAMP produces UTC timestamps
 * without an explicit timezone suffix.
 *
 * Treat those values as UTC, never as host-local time.
 * Explicit ISO offsets are respected.
 */
export function parseStoredUtcTimestamp(value: unknown): number | null {
  if (typeof value !== 'string') {
    return null;
  }

  const match =
    /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})?$/i.exec(
      value.trim(),
    );

  if (!match || !isValidBusinessDate(match[1])) {
    return null;
  }

  const hour = Number(match[2]);
  const minute = Number(match[3]);
  const second = Number(match[4] ?? 0);

  if (hour > 23 || minute > 59 || second > 59) {
    return null;
  }

  const milliseconds = (match[5] ?? '').slice(1).padEnd(3, '0').slice(0, 3);

  const timestamp =
    match[1] +
    'T' +
    match[2] +
    ':' +
    match[3] +
    ':' +
    (match[4] ?? '00') +
    '.' +
    milliseconds +
    (match[6] ?? 'Z').toUpperCase();

  const epochMs = Date.parse(timestamp);

  return Number.isFinite(epochMs) ? epochMs : null;
}

/**
 * Supports existing UTC timestamps and legacy date-only
 * values without reinterpreting stored calendar dates.
 */
export function getStoredTimestampBusinessDate(value: unknown): string | null {
  if (typeof value === 'string') {
    const raw = value.trim();

    if (isValidBusinessDate(raw)) {
      return raw;
    }
  }

  const epochMs = parseStoredUtcTimestamp(value);

  return epochMs === null ? null : getStoreDateKey(epochMs);
}

/**
 * Calendar-day differences must not use elapsed local
 * hours because a DST transition can change day length.
 */
export function getCalendarDayDifference(
  previousDate: string,
  nextDate: string,
): number {
  if (!isValidBusinessDate(previousDate) || !isValidBusinessDate(nextDate)) {
    throw new RangeError('Invalid business date');
  }

  const previousMs = Date.parse(previousDate + 'T00:00:00Z');
  const nextMs = Date.parse(nextDate + 'T00:00:00Z');

  return (nextMs - previousMs) / 86_400_000;
}

/**
 * Continuity checks use the latest valid calendar day
 * reached by a shift.
 *
 * This does not change the accounting business date
 * or move historical transactions between periods.
 */
export function getShiftContinuityDate(
  businessDate?: string | null,
  closedAt?: string | null,
): string | null {
  const normalized = String(businessDate || '').trim();

  const openingDay = isValidBusinessDate(normalized) ? normalized : null;

  const closingDay = getStoredTimestampBusinessDate(closedAt);

  if (!openingDay) {
    return closingDay;
  }

  if (!closingDay) {
    return openingDay;
  }

  return closingDay > openingDay ? closingDay : openingDay;
}

/**
 * Calendar months are independent of the host timezone
 * and the number of elapsed hours during DST.
 */
export function getCalendarMonthRange(
  value: string,
): { from: string; to: string } | null {
  const from = value + '-01';

  if (!isValidBusinessDate(from)) {
    return null;
  }

  const lastDay = new Date(from + 'T00:00:00Z');

  lastDay.setUTCMonth(lastDay.getUTCMonth() + 1, 0);

  return {
    from,
    to: lastDay.toISOString().slice(0, 10),
  };
}

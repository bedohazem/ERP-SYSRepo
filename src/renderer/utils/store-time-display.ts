import {
  formatStoreTime,
  getStoreDateKey,
  isValidBusinessDate,
  keepLeftToRight,
  parseStoredUtcTimestamp,
} from '../../shared/business-time';

export function formatCalendarDate(value?: string | null) {
  return isValidBusinessDate(value)
    ? value.split('-').reverse().join('/')
    : '—';
}

export function getExecutionTimeParts(value?: string | null) {
  const timestamp = parseStoredUtcTimestamp(value);

  if (timestamp === null) {
    return {
      date: '—',
      time: '—',
      utc: undefined,
    };
  }

  return {
    date: formatCalendarDate(getStoreDateKey(timestamp)),
    time: formatStoreTime(timestamp),
    utc: new Date(timestamp).toISOString(),
  };
}

export function formatStoreExecutionTime(value?: string | null) {
  const parts = getExecutionTimeParts(value);

  return parts.utc ? keepLeftToRight(parts.date + ' ' + parts.time) : '—';
}

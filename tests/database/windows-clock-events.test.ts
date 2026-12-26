import { expect, it } from 'vitest';
import {
  parseClockChangeEvents,
  sumClockShiftAfter,
} from '../../src/main/database/windows-clock-events';

const HOUR = 60 * 60 * 1000;

it('reads clock changes from the Windows event XML', () => {
  const xml = `<Event xmlns='http://schemas.microsoft.com/win/2004/08/events/event'><System><EventID>1</EventID><EventRecordID>812</EventRecordID></System><EventData><Data Name='NewTime'>2026-12-26T19:28:00.1234567Z</Data><Data Name='OldTime'>2026-12-26T18:28:00.1234567Z</Data><Data Name='Reason'>1</Data></EventData></Event>
<Event xmlns='http://schemas.microsoft.com/win/2004/08/events/event'><System><EventRecordID>640</EventRecordID></System><EventData><Data Name='NewTime'>2026-12-26T06:00:00Z</Data><Data Name='OldTime'>2026-12-26T01:00:00Z</Data><Data Name='Reason'>2</Data></EventData></Event>
<Event><EventData><Data Name='Other'>x</Data></EventData></Event>`;

  const events = parseClockChangeEvents(xml);

  expect(events).toHaveLength(2);
  expect(events.map((event) => event.id)).toEqual([812, 640]);
  expect(events[0].newMs - events[0].oldMs).toBe(HOUR);
  expect(events.map((event) => event.hardwareSync)).toEqual([false, true]);
  expect(parseClockChangeEvents('')).toEqual([]);
});

it('adds up only the changes made after the last known event', () => {
  const change = (id: number, hours: number, hardwareSync = false) => ({
    id,
    oldMs: 0,
    newMs: hours * HOUR,
    hardwareSync,
  });

  expect(sumClockShiftAfter(5, [])).toBe(0);
  expect(sumClockShiftAfter(5, [change(5, 3), change(4, 1)])).toBe(0);
  expect(sumClockShiftAfter(5, [change(6, 1), change(5, 3)])).toBe(HOUR);
  expect(sumClockShiftAfter(5, [change(6, -3)])).toBe(-3 * HOUR);
  // اتغيرت ورجعت زي ما كانت.
  expect(sumClockShiftAfter(5, [change(7, -1), change(6, 1)])).toBe(0);
  // الجهاز صحي من السكون.
  expect(sumClockShiftAfter(5, [change(6, 8, true)])).toBe(0);
});

import { expect, it, vi } from 'vitest';

it('reads the device clock itself, not Date.now', async () => {
  const { readSystemClockMs } = await vi.importActual<
    typeof import('../../src/main/database/system-clock')
  >('../../src/main/database/system-clock');

  const before = Date.now();
  const first = readSystemClockMs();

  expect(first).toBeGreaterThanOrEqual(before - 5);
  expect(first).toBeLessThanOrEqual(Date.now() + 5);

  // قيمة Date.now قديمة زي اللي بتحصل على Windows بعد تقديم الساعة.
  vi.spyOn(Date, 'now').mockReturnValue(before - 3_600_000);
  expect(readSystemClockMs()).toBeGreaterThanOrEqual(first);
  vi.restoreAllMocks();
});

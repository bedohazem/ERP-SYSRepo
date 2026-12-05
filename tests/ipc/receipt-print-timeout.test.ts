import { afterEach, describe, expect, it, vi } from 'vitest';
import { withReceiptPrintTimeout } from '../../src/main/ipc/receipt-print-timeout';

describe('receipt printer timeout', () => {
  afterEach(() => {
    vi.useRealTimers();
  });
  it('returns a successful result and clears its timer', async () => {
    vi.useFakeTimers();
    await expect(
      withReceiptPrintTimeout(Promise.resolve('ok'), 100, 'timeout'),
    ).resolves.toBe('ok');
    expect(vi.getTimerCount()).toBe(0);
  });
  it('propagates immediate rejection and clears its timer', async () => {
    vi.useFakeTimers();
    await expect(
      withReceiptPrintTimeout(
        Promise.reject(new Error('failure')),
        100,
        'timeout',
      ),
    ).rejects.toThrow('failure');
    expect(vi.getTimerCount()).toBe(0);
  });
  it('rejects a hung operation and ignores a late result', async () => {
    vi.useFakeTimers();
    let finish!: (result: string) => void;
    const pending = new Promise<string>((resolve) => {
      finish = resolve;
    });
    const result = withReceiptPrintTimeout(pending, 100, 'timeout');
    const assertion = expect(result).rejects.toThrow('timeout');
    await vi.advanceTimersByTimeAsync(100);
    await assertion;
    finish('late success');
    await Promise.resolve();
    expect(vi.getTimerCount()).toBe(0);
  });
});

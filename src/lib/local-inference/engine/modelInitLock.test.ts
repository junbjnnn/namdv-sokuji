import { describe, it, expect, vi } from 'vitest';
import { runSerializedModelInit } from './modelInitLock';

describe('runSerializedModelInit', () => {
  it('runs concurrent model initializations strictly one at a time', async () => {
    const order: string[] = [];
    let releaseFirst!: () => void;

    const first = runSerializedModelInit(
      () => new Promise<string>((resolve) => {
        order.push('first:start');
        releaseFirst = () => {
          order.push('first:end');
          resolve('one');
        };
      }),
      { isCancelled: () => false },
    );

    const second = runSerializedModelInit(
      async () => {
        order.push('second:start');
        order.push('second:end');
        return 'two';
      },
      { isCancelled: () => false },
    );

    await vi.waitFor(() => expect(order).toEqual(['first:start']));
    // Second must still be waiting while first owns the slot.
    expect(order).toEqual(['first:start']);

    releaseFirst();
    await expect(first).resolves.toBe('one');
    await expect(second).resolves.toBe('two');
    expect(order).toEqual(['first:start', 'first:end', 'second:start', 'second:end']);
  });

  it('rejects a queued waiter immediately on cancel without waiting for the active slot or running fn', async () => {
    let releaseFirst!: () => void;
    const first = runSerializedModelInit(
      () => new Promise<string>((resolve) => { releaseFirst = () => resolve('done'); }),
      { isCancelled: () => false },
    );

    let cancelled = false;
    const cancelRef: { fn: (() => void) | null } = { fn: null };
    const secondFn = vi.fn(async () => 'never');

    const second = runSerializedModelInit(secondFn, {
      isCancelled: () => cancelled,
      onCancel: (fn) => {
        cancelRef.fn = fn;
        return () => { cancelRef.fn = null; };
      },
    });

    cancelled = true;
    cancelRef.fn?.();
    await expect(second).rejects.toThrow('disposed');

    releaseFirst();
    await expect(first).resolves.toBe('done');
    await Promise.resolve();
    expect(secondFn).not.toHaveBeenCalled();
  });

  it('continues to the next waiter even when an earlier init rejects', async () => {
    const first = runSerializedModelInit(
      async () => { throw new Error('first boom'); },
      { isCancelled: () => false },
    );
    const second = runSerializedModelInit(
      async () => 'recovered',
      { isCancelled: () => false },
    );

    await expect(first).rejects.toThrow('first boom');
    await expect(second).resolves.toBe('recovered');
  });
});

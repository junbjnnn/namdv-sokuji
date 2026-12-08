import { describe, it, expect, vi, beforeEach } from 'vitest';
import { attachUsageSharingClient, followUsageSharingSetting, setUsageSharing, usageSharingOn } from './usageSharing';

function makeClient(optedOut = false) {
  const client = {
    optedOut,
    optIn: vi.fn(() => { client.optedOut = false; }),
    optOut: vi.fn(() => { client.optedOut = true; }),
  };
  return client;
}

describe('usageSharing (#887)', () => {
  beforeEach(() => {
    attachUsageSharingClient(null);
    setUsageSharing(true);
  });

  it('opts out the attached client when disabled and opts back in when re-enabled', () => {
    const client = makeClient(false);
    attachUsageSharingClient(client);
    expect(client.optIn).not.toHaveBeenCalled();
    expect(client.optOut).not.toHaveBeenCalled();

    setUsageSharing(false);
    expect(usageSharingOn()).toBe(false);
    expect(client.optOut).toHaveBeenCalledTimes(1);

    setUsageSharing(true);
    expect(usageSharingOn()).toBe(true);
    expect(client.optIn).toHaveBeenCalledTimes(1);
  });

  it('applies persisted opt-out choice when the client attaches after the setting loads', () => {
    setUsageSharing(false);
    const client = makeClient(false);
    attachUsageSharingClient(client);
    expect(client.optOut).toHaveBeenCalledTimes(1);
  });

  it('follows chrome storage updates in extension popup', () => {
    const client = makeClient(true);
    attachUsageSharingClient(client);
    let listener: ((changes: Record<string, { newValue?: unknown }>, areaName: string) => void) | null = null;
    followUsageSharingSetting(
      { get: (_k, cb) => cb({ 'settings.common.shareUsageData': true }) },
      { addListener: (fn) => { listener = fn; } },
      'sync',
      'settings.common.shareUsageData',
    );
    expect(client.optIn).toHaveBeenCalledTimes(1);

    listener?.({ 'settings.common.shareUsageData': { newValue: false } }, 'sync');
    expect(client.optOut).toHaveBeenCalledTimes(1);
  });
});

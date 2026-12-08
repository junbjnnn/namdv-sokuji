import { test as base } from '@playwright/test';
import { launch, removeUserData, type NamdvTrans } from './app';

type Launch = typeof launch;

/**
 * `launchApp` is `launch` with the ending taken care of: every app a test started is killed when the test ends,
 * passed or failed, so a failed assertion never leaves an Electron running. The user-data directories of a test
 * that passed are deleted; a failed test keeps them to be looked at.
 */
export const test = base.extend<{ launchApp: Launch }>({
  launchApp: async ({}, use, testInfo) => {
    const started: NamdvTrans[] = [];
    await use(async (options) => {
      const namdvTrans = await launch(options);
      started.push(namdvTrans);
      return namdvTrans;
    });
    for (const namdvTrans of started) await namdvTrans.kill();
    if (testInfo.status === testInfo.expectedStatus) for (const namdvTrans of started) removeUserData(namdvTrans.userData);
  },
});

export { expect } from '@playwright/test';

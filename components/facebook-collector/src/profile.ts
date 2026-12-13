import { mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { waitForWindowClose } from './debug.ts';

const profileDirectory = join(homedir(), '.civiclens', 'facebook-collector', 'chromium');

export async function launchCollectorProfile(directory = profileDirectory, headless = false) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  return chromium.launchPersistentContext(directory, { headless, chromiumSandbox: true, serviceWorkers: 'block', handleSIGINT: false });
}

export async function openLoginProfile(): Promise<boolean> {
  const context = await launchCollectorProfile().catch(() => null);
  if (!context) {
    console.error('Could not open the dedicated profile. Close other collector windows and check the Chromium installation.');
    return false;
  }
  try {
    const page = context.pages()[0] ?? await context.newPage();
    await page.goto('https://www.facebook.com/login/', { waitUntil: 'domcontentloaded', timeout: 15_000 }).catch(() => {
      if (!page.isClosed()) console.error('The login page did not finish loading. Open Facebook normally in this window.');
    });
    console.error('Sign in through Facebook in the dedicated Chromium window. Close the window when finished.');
    await waitForWindowClose(page);
    return true;
  } finally {
    // Windows may keep the context connected after the inspected window closes.
    await context.close();
  }
}

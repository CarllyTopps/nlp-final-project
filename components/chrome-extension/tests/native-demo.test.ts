import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright';

test('Phase 4 Synthetic Demonstration Mode covers all analysis states, Overview, Comments, Topics, and strict separation', { timeout: 60000 }, async () => {
  const temp = await mkdtemp(join(tmpdir(), 'civiclens-demo-'));
  try {
    const extension = join(temp, 'extension');
    await cp('dist-app', extension, { recursive: true });
    const manifestPath = join(extension, 'manifest.json');
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    manifest.host_permissions = manifest.optional_host_permissions;
    delete manifest.optional_host_permissions;
    await writeFile(manifestPath, JSON.stringify(manifest));

    const context = await chromium.launchPersistentContext(join(temp, 'profile'), {
      channel: 'chromium', offline: true, serviceWorkers: 'allow',
      args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension],
    });
    try {
      const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
      const panel = context.pages()[0];
      panel.setDefaultTimeout(10000);
      await panel.setViewportSize({ width: 360, height: 600 });
      await panel.goto('chrome-extension://' + new URL(worker.url()).hostname + '/index.html');

      const hasHorizontalOverflow = () => panel.evaluate(() =>
        document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);

      async function openDemo(buttonText: RegExp) {
        const toggle = panel.getByRole('button', { name: 'Synthetic demonstration mode' });
        if (await toggle.getAttribute('aria-expanded') !== 'true') {
          await toggle.click();
        }
        await panel.getByRole('button', { name: buttonText }).click();
      }

      // 1. Full analysis scenario (infra-complete): observe Analysis in progress -> partial collection + 3 topics + 1 unassigned.
      await panel.evaluate(() => {
        (window as unknown as { __sawAnalyzing?: boolean }).__sawAnalyzing = false;
        const obs = new MutationObserver(() => {
          if (document.body.innerText.includes('Analyzing comments…')) {
            (window as unknown as { __sawAnalyzing?: boolean }).__sawAnalyzing = true;
            obs.disconnect();
          }
        });
        obs.observe(document.body, { childList: true, subtree: true, characterData: true });
      });
      await openDemo(/Road & Drainage Advisory/);
      await panel.getByRole('tab', { name: 'Overview' }).waitFor();
      assert.equal(await panel.evaluate(() => (window as unknown as { __sawAnalyzing?: boolean }).__sawAnalyzing), true);
      assert.equal(await hasHorizontalOverflow(), false);

      // Persistent Synthetic Demo banner is visible and clearly labeled.
      const banner = panel.getByRole('region', { name: 'Synthetic demonstration notice' });
      assert.match(await banner.innerText(), /Synthetic demo/);

      // Overview stats reflect top-level default NLP scope (9 actionable / 14 analyzed = 64.3%, 4 replies excluded).
      const overviewText = await panel.locator('[role="tabpanel"]').innerText();
      assert.match(overviewText, /64\.3%/);
      assert.match(overviewText, /14\s*Analyzed \(5 other\)/);
      assert.match(overviewText, /4 replies excluded from NLP scope/);
      assert.match(overviewText, /Drainage & flood mitigation/);

      // Toggle reply inclusion in demo NLP analysis -> reconciles dynamically to 11 actionable / 18 analyzed (61.1%).
      await banner.getByLabel('Include collected replies in demo NLP analysis').check();
      await panel.getByText('61.1%').waitFor();
      assert.match(await panel.locator('[role="tabpanel"]').innerText(), /18\s*Analyzed \(7 other\)/);

      // Primary action jumps to Comments filtered to Actionable (11).
      await panel.getByRole('button', { name: /Review 11 actionable suggestions/ }).click();
      await panel.getByText('Showing 11 of 18 comments').waitFor();
      assert.match(await panel.locator('article').first().innerText(), /Actionable/);
      assert.match(await panel.locator('article').first().innerText(), /Demo score 0\./);

      // Switch to Topics tab: 3 topics + 1 unassigned suggestion; jump to unassigned c13 in Comments.
      await panel.getByRole('tab', { name: /Topics/ }).click();
      await panel.getByText('3 topics from 11 actionable suggestions').waitFor();
      await panel.getByText('Unassigned suggestions').waitFor();
      assert.equal(await hasHorizontalOverflow(), false);

      const unassignedSection = panel.getByRole('region', { name: 'Unassigned actionable suggestions' });
      await unassignedSection.getByRole('button', { name: 'View in Comments' }).click();
      await panel.getByText('Showing 18 of 18 comments').waitFor();
      assert.equal(await panel.evaluate(() => document.activeElement?.id), 'comment-c13');

      // Filter Comments by a specific topic from Topics tab.
      await panel.getByRole('tab', { name: /Topics/ }).click();
      await panel.getByRole('button', { name: 'Filter in Comments' }).first().click();
      await panel.getByText('Topic: Drainage & flood mitigation').waitFor();
      await panel.getByText('Showing 4 of 18 comments').waitFor();
      await panel.getByRole('button', { name: 'Clear topic filter' }).click();
      await panel.getByText('Showing 11 of 18 comments').waitFor();

      // Exit demo cleanly returns to the live Analyze form.
      await panel.getByRole('button', { name: 'Exit demo' }).click();
      await panel.locator('[name=url]').waitFor();

      // 2. Zero actionable scenario.
      await openDemo(/Holiday Greeting Post/);
      await panel.getByText('0.0%').waitFor();
      await panel.getByRole('tab', { name: /Topics/ }).click();
      await panel.getByText('No actionable suggestions detected').waitFor();
      await panel.getByRole('button', { name: 'Exit demo' }).click();

      // 3. Insufficient suggestions for topics (and no confidence scores shown when unsupported).
      await openDemo(/Small Barangay Notice/);
      await panel.getByRole('button', { name: /Review 2 actionable suggestions/ }).click();
      await panel.getByText('Showing 2 of 7 comments').waitFor();
      assert.doesNotMatch(await panel.locator('article').first().innerText(), /Demo score/);
      await panel.getByRole('tab', { name: /Topics/ }).click();
      await panel.getByText('Too few actionable suggestions for topics').waitFor();
      await panel.getByRole('button', { name: 'Exit demo' }).click();

      // 4. Topic modeling failed while classifications stay intact.
      await openDemo(/Health Center Advisory/);
      await panel.getByRole('button', { name: /Review 6 actionable suggestions/ }).waitFor();
      await panel.getByRole('tab', { name: /Topics/ }).click();
      await panel.getByRole('heading', { name: 'Topic modeling failed' }).waitFor();
      await panel.getByRole('button', { name: /Review 6 actionable suggestions/ }).click();
      await panel.getByText('Showing 6 of 9 comments').waitFor();
      await panel.getByRole('button', { name: 'Exit demo' }).click();

      // 5. Classification failure: zero fabricated counts, retry button present, comments browsable.
      await openDemo(/Water Interruption Notice/);
      await panel.getByText('Analysis failed').waitFor();
      await panel.getByText('0 analyzed · Actionable rate unavailable').waitFor();
      await panel.getByRole('button', { name: 'Retry analysis' }).waitFor();
      await panel.getByRole('tab', { name: /Comments/ }).click();
      await panel.getByText('Showing 6 of 6 comments').waitFor();
      await panel.getByRole('button', { name: 'Exit demo' }).click();

      // 6. NLP unavailable scenario.
      await openDemo(/Road Reblocking Notice/);
      await panel.getByText('Not connected').waitFor();
      await panel.getByRole('tab', { name: /Topics/ }).click();
      await panel.getByText('Topics unavailable').waitFor();
      await panel.getByRole('button', { name: 'Exit demo' }).click();

      // Ensure chrome.storage.session was never polluted by synthetic demo runs.
      const stored = await panel.evaluate(async () => (await chrome.storage.session.get('run')).run);
      assert.equal(stored, undefined);
    } finally {
      await context.close();
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

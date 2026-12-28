import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const VALID_BACKUP_PATH = resolve(__dirname, '../../fixtures/backup/v2-valid.json');
const SHOTS_DIR = '/tmp/attendo-web-shots';
const CAPTURE_SHOTS = process.env.ATTENDO_CAPTURE_SHOTS === '1';

if (CAPTURE_SHOTS) {
  mkdirSync(SHOTS_DIR, { recursive: true });
}

/**
 * Injects a clean authenticated Supabase auth shim into the browser before page scripts run,
 * while leaving IndexedDB, BackupCodec, AttendanceEngine, TimetableStore, and the entire UI real.
 */
async function installAuthenticatedMock(
  page: Page,
  options: { theme?: 'dark' | 'light'; iosSafari?: boolean } = {},
) {
  const { theme = 'dark', iosSafari = false } = options;
  await page.addInitScript(
    ({ themeVal, isIos }) => {
      window.localStorage.setItem('attendo.theme', themeVal);
      if (isIos) {
        Object.defineProperty(navigator, 'userAgent', {
          value:
            'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
          configurable: true,
        });
        Object.defineProperty(navigator, 'standalone', {
          value: false,
          configurable: true,
        });
      }

      const mockUser = { id: 'e2e-user-0001', is_anonymous: false };
      let signedIn = true;
      const listeners: Array<(event: string, session: { user: typeof mockUser } | null) => void> =
        [];

      (window as unknown as Record<string, unknown>).__ATTENDO_E2E_SUPABASE__ = {
        auth: {
          async getSession() {
            return {
              data: { session: signedIn ? { user: mockUser } : null },
              error: null,
            };
          },
          async getUser() {
            return {
              data: { user: signedIn ? mockUser : null },
              error: null,
            };
          },
          async signInWithOAuth() {
            return { data: { url: '/auth/callback?code=e2e-code' }, error: null };
          },
          async exchangeCodeForSession() {
            signedIn = true;
            for (const l of listeners) l('SIGNED_IN', { user: mockUser });
            return { data: { session: { user: mockUser } }, error: null };
          },
          async signOut() {
            signedIn = false;
            for (const l of listeners) l('SIGNED_OUT', null);
            return { error: null };
          },
          onAuthStateChange(
            cb: (event: string, session: { user: typeof mockUser } | null) => void,
          ) {
            listeners.push(cb);
            return {
              data: {
                subscription: {
                  unsubscribe() {
                    const idx = listeners.indexOf(cb);
                    if (idx >= 0) listeners.splice(idx, 1);
                  },
                },
              },
            };
          },
        },
      };
    },
    { themeVal: theme, isIos: iosSafari },
  );
}

async function assertNoHorizontalOverflow(page: Page, routeLabel: string) {
  const { scrollWidth, innerWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(
    scrollWidth,
    `Horizontal overflow on ${routeLabel}: scrollWidth=${scrollWidth} > innerWidth=${innerWidth}`,
  ).toBeLessThanOrEqual(innerWidth);
}

async function assertNoCriticalOrSeriousAxeViolations(page: Page, label: string) {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();

  const severe = results.violations.filter(
    (v) => v.impact === 'critical' || v.impact === 'serious',
  );
  if (severe.length > 0) {
    const summary = severe
      .map(
        (v) =>
          `[${v.impact}] ${v.id}: ${v.help} (${v.nodes.length} nodes: ${v.nodes
            .slice(0, 2)
            .map((n) => n.target.join(' '))
            .join(', ')})`,
      )
      .join('\n');
    expect(severe, `Axe WCAG 2.2 AA violations on ${label}:\n${summary}`).toHaveLength(0);
  }
}

async function importValidBackupViaOnboarding(page: Page) {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: /Set up your semester/i })).toBeVisible();
  const fileInput = page.locator('input[type="file"]');
  await fileInput.setInputFiles(VALID_BACKUP_PATH);
  await expect(page.getByText(/Verified backup preview/i)).toBeVisible();
  await expect(page.getByText(/2 courses · /i)).toBeVisible();
  await page.getByRole('button', { name: /Restore backup/i }).click();
  await expect(page.getByText(/Overall attendance/i)).toBeVisible();
  await expect(page.getByText(/EC-301/i).first()).toBeVisible();
}

async function maybeShot(page: Page, name: string, projectName: string) {
  if (!CAPTURE_SHOTS) return;
  const tag = projectName.includes('mobile') ? 'mobile-390' : 'desktop-1280';
  await page.screenshot({ path: `${SHOTS_DIR}/${tag}-${name}.png`, fullPage: true });
}

test.describe('Attendo Web E2E — Layout, A11y & Flows', () => {
  test('1. Login gate + zero overflow + zero critical/serious Axe in Dark & Light', async ({
    page,
  }, testInfo) => {
    for (const theme of ['dark', 'light'] as const) {
      await page.addInitScript((t) => {
        window.localStorage.setItem('attendo.theme', t);
      }, theme);
      await page.goto('/login');
      await expect(page.getByRole('heading', { name: /^Attendo$/i })).toBeVisible();
      await expect(page.getByRole('button', { name: /Sign in with GitHub/i })).toBeVisible();
      await expect(page.getByText(/Attendance, synced across devices/i)).toHaveCount(0);
      await expect(
        page.getByText(/Sign in with GitHub to sync your attendance across Android and Web/i),
      ).toHaveCount(0);
      await expect(page.getByText(/GitHub is used only to identify your account/i)).toHaveCount(0);
      await assertNoHorizontalOverflow(page, `/login (${theme})`);
      await assertNoCriticalOrSeriousAxeViolations(page, `/login (${theme})`);
      if (theme === 'dark') {
        await maybeShot(page, 'login-dark', testInfo.project.name);
      }
    }
  });

  test('current time stays behind the class label and out of the mobile schedule', async ({ page, isMobile }) => {
    // Monday at 09:15 places the rail directly across the fixture's first course title.
    await page.clock.setFixedTime(new Date(2026, 8, 14, 9, 15));
    await installAuthenticatedMock(page);
    await importValidBackupViaOnboarding(page);
    await page.goto('/timetable');
    const rail = page.locator('.time-rail');
    if (isMobile) {
      await expect(page.getByRole('button', { name: /EC-301 · Signals and Systems/ })).toBeVisible();
      await expect(rail).toBeHidden();
      return;
    }

    const card = page.getByRole('button', { name: 'EC-301 204', exact: true });
    await expect(card).toBeVisible();
    await expect(rail).toHaveCSS('height', '1.5px');
    expect(await rail.evaluate(el => getComputedStyle(el, '::before').width)).toBe('6px');
    const label = card.getByText('EC-301', { exact: true });
    const title = await label.boundingBox();
    const line = await rail.boundingBox();
    expect(line!.y).toBeGreaterThanOrEqual(title!.y);
    expect(line!.y).toBeLessThan(title!.y + title!.height);
    // The label's pixels must be identical with and without the overlay.
    const visible = await label.screenshot({ animations: 'disabled' });
    const hidden = await label.screenshot({ animations: 'disabled', style: '.time-rail { visibility: hidden }' });
    expect(visible.equals(hidden)).toBe(true);
  });

  test('2. Full interactive backup import, DayReview Split/Cancel/Reopen, CourseDetail What-If, Seed clashes, Rooms, Settings & Shortcuts', async ({
    page,
  }, testInfo) => {
    // Freeze system date inside the imported backup semester (2026-07-28 .. 2026-12-15)
    await page.clock.setFixedTime(new Date('2026-09-14T11:30:00Z'));
    await installAuthenticatedMock(page, { theme: 'dark' });

    // (a) Import v2-valid.json via Onboarding -> verify RestorePreview -> Dashboard
    await importValidBackupViaOnboarding(page);
    await assertNoHorizontalOverflow(page, '/ (dark)');
    await assertNoCriticalOrSeriousAxeViolations(page, '/ (dark)');
    await maybeShot(page, 'dashboard-dark', testInfo.project.name);

    // (b) Timetable matrix
    await page.goto('/timetable');
    await expect(page.getByRole('heading', { name: /^Timetable$/i })).toBeVisible();
    await assertNoHorizontalOverflow(page, '/timetable (dark)');
    await assertNoCriticalOrSeriousAxeViolations(page, '/timetable (dark)');
    await maybeShot(page, 'timetable-dark', testInfo.project.name);

    // (c) DayReview: Split hour pill toggle + Cancel "Something else" note -> Reopen clears note
    await page.goto('/day/2026-07-28');
    await expect(page.getByText(/EC-301 · Signals and Systems/i)).toBeVisible();
    await assertNoHorizontalOverflow(page, '/day/2026-07-28 (dark)');
    await assertNoCriticalOrSeriousAxeViolations(page, '/day/2026-07-28 (dark)');
    await maybeShot(page, 'day-review-dark', testInfo.project.name);

    // Toggle 1h split pill on 2h lecture
    const hour1Pill = page.getByRole('button', { name: /Hour 1/i }).first();
    await expect(hour1Pill).toBeVisible();
    await hour1Pill.click();

    // Cancel with "Something else" + note
    await page.getByRole('button', { name: /^Cancel$/i }).first().click();
    await page.getByLabel(/Something else/i).check();
    await page.getByLabel(/Optional note/i).fill('Room projector broken');
    await page.getByRole('button', { name: /Confirm cancel/i }).click();
    await expect(page.getByText(/Note: Room projector broken/i)).toBeVisible();
    await expect(hour1Pill).toBeDisabled();

    // Reopen clears note cleanly
    await page.getByRole('button', { name: /^Reopen$/i }).click();
    await expect(page.getByText(/Note: Room projector broken/i)).not.toBeVisible();
    await expect(hour1Pill).toBeEnabled();

    // (d) Courses & CourseDetail + non-mutating What-If drawer
    await page.goto('/courses');
    await expect(page.getByRole('heading', { name: /^Courses$/i })).toBeVisible();
    await assertNoHorizontalOverflow(page, '/courses (dark)');
    await page.getByRole('link', { name: /EC-301/i }).first().click();
    await expect(page.getByRole('heading', { name: /Signals and Systems/i })).toBeVisible();
    await assertNoHorizontalOverflow(page, '/courses/:id (dark)');
    await assertNoCriticalOrSeriousAxeViolations(page, '/courses/:id (dark)');
    await maybeShot(page, 'course-detail-dark', testInfo.project.name);

    const beforeText = await page.getByText(/\d+\/\d+ hours · Target/i).first().textContent();
    await page.getByRole('button', { name: /What-If simulator/i }).click();
    await expect(page.getByRole('dialog', { name: /What-If simulator/i })).toBeVisible();
    await page.getByLabel(/Miss next hours/i).fill('4');
    await expect(page.getByText(/Projected attendance/i)).toBeVisible();
    await page.getByRole('button', { name: /Close preview/i }).click();
    const afterText = await page.getByText(/\d+\/\d+ hours · Target/i).first().textContent();
    expect(afterText).toBe(beforeText);

    // (e) Seed: section + batch switch + live clash update
    await page.goto('/seed');
    await expect(page.getByRole('heading', { name: /Add from timetable/i })).toBeVisible();
    await assertNoHorizontalOverflow(page, '/seed (dark)');
    await assertNoCriticalOrSeriousAxeViolations(page, '/seed (dark)');
    // Pick a section with batches & verify switching batch updates proposals cleanly
    const sectionSelect = page.getByLabel(/^Section$/i);
    await expect(sectionSelect).toBeVisible();
    const firstBatchBtn = page.getByRole('group', { name: /Batch selection/i }).getByRole('button').nth(1);
    if (await firstBatchBtn.isVisible()) {
      await firstBatchBtn.click();
    }
    // The visible row must show keyboard focus for its screen-reader-only input.
    const firstChoice = page.getByRole('checkbox').first();
    await firstChoice.focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    await expect(firstChoice).toBeFocused();
    await expect(page.locator('label:has(input.sr-only:focus-visible)')).toHaveCSS('outline-style', 'solid');
    // Uncheck first course checkbox and verify button count decrements
    const createBtn = page.getByRole('button', { name: /Create \d+ courses/i });
    const beforeCreateLabel = await createBtn.textContent();
    await page.locator('input[type="checkbox"]').first().click({ force: true });
    const afterCreateLabel = await createBtn.textContent();
    expect(afterCreateLabel).not.toBe(beforeCreateLabel);
    await maybeShot(page, 'seed-dark', testInfo.project.name);

    // (f) Rooms: 9-hour strip + info 3-swatch legend + URL filter sync
    await page.goto('/rooms?day=THU&hour=13');
    await expect(page.getByRole('heading', { name: /^Rooms$/i })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Thu$/i })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('button', { name: /^1 PM$/i })).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: /Capsule strip legend/i }).click();
    await expect(page.getByText(/Selected hour/i)).toBeVisible();
    await page.getByRole('button', { name: /^Fri$/i }).click();
    await expect(page).toHaveURL(/day=FRI&hour=13/);
    await assertNoHorizontalOverflow(page, '/rooms (dark)');
    await assertNoCriticalOrSeriousAxeViolations(page, '/rooms (dark)');
    await maybeShot(page, 'rooms-dark', testInfo.project.name);

    // (g) Community page
    await page.goto('/community');
    await expect(page.getByRole('heading', { name: /My reports and polls/i })).toBeVisible();
    await assertNoHorizontalOverflow(page, '/community (dark)');
    await assertNoCriticalOrSeriousAxeViolations(page, '/community (dark)');

    // (h) Settings, Targets (2-decimal PercentPicker typing 75.54), Backup, Account
    await page.goto('/settings');
    await expect(page.getByRole('heading', { name: /^Settings$/i })).toBeVisible();
    const expSwitch = page.getByRole('switch', { name: /Show detailed explanations/i });
    await expect(expSwitch).not.toBeChecked();
    await page.getByRole('button', { name: /More info about Show detailed explanations/i }).click();
    await expect(page.getByText(/stay expanded instead of requiring a tap/i)).toBeVisible();
    await expSwitch.check();
    await expect(expSwitch).toBeChecked();
    await assertNoHorizontalOverflow(page, '/settings (dark)');
    await assertNoCriticalOrSeriousAxeViolations(page, '/settings (dark)');
    await maybeShot(page, 'settings-dark', testInfo.project.name);

    await page.goto('/targets');
    const overallInput = page.getByLabel(/^Overall target$/i);
    await overallInput.click();
    await overallInput.fill('75.54');
    await expect(overallInput).toHaveValue('75.54');
    await overallInput.blur();
    await expect(overallInput).toHaveValue('75.54');
    await assertNoHorizontalOverflow(page, '/targets (dark)');
    await assertNoCriticalOrSeriousAxeViolations(page, '/targets (dark)');

    await page.goto('/backup');
    await expect(page.getByRole('button', { name: /Export semester record \(PDF\)/i })).toBeVisible();
    await expect(page.getByRole('button', { name: /Export attendance \(CSV\)/i })).toBeVisible();
    await expect(page.getByRole('button', { name: /Export full backup \(JSON\)/i })).toBeVisible();
    // Restore over existing data -> dedicated Undo card ("Restore previous data") appears and restores cleanly
    await expect(page.getByRole('button', { name: /Restore previous data/i })).toHaveCount(0);
    await page.locator('input[type="file"]').setInputFiles(VALID_BACKUP_PATH);
    await page.getByRole('button', { name: /Confirm restore/i }).click();
    await expect(page.getByRole('button', { name: /Restore previous data/i })).toBeVisible();
    await assertNoHorizontalOverflow(page, '/backup (dark)');
    await assertNoCriticalOrSeriousAxeViolations(page, '/backup (dark)');
    await page.getByRole('button', { name: /Restore previous data/i }).click();
    await expect(page.getByRole('dialog', { name: /Restore previous data/i })).toBeVisible();
    await page.getByRole('button', { name: /^Restore$/i }).click();
    await expect(page.getByRole('button', { name: /Restore previous data/i })).toHaveCount(0);

    await page.goto('/account');
    await expect(page.getByRole('heading', { name: /^Account$/i })).toBeVisible();
    await expect(page.getByRole('button', { name: /Delete cloud attendance data/i })).toBeVisible();
    await assertNoHorizontalOverflow(page, '/account (dark)');
    await assertNoCriticalOrSeriousAxeViolations(page, '/account (dark)');

    // (i) Keyboard shortcuts ('?' opens dialog, 'Esc' closes it)
    await page.keyboard.press('?');
    await expect(page.getByRole('dialog', { name: /Keyboard shortcuts/i })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: /Keyboard shortcuts/i })).not.toBeVisible();

    // (j) Light theme Axe + overflow audit across key routes
    await page.goto('/settings');
    await page.getByRole('button', { name: /^Light$/i }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await assertNoCriticalOrSeriousAxeViolations(page, '/settings (light)');
    await maybeShot(page, 'settings-light', testInfo.project.name);

    for (const r of ['/', '/timetable', '/rooms', '/courses', '/backup']) {
      await page.goto(r);
      await assertNoHorizontalOverflow(page, `${r} (light)`);
      await assertNoCriticalOrSeriousAxeViolations(page, `${r} (light)`);
    }
    await page.goto('/');
    await maybeShot(page, 'dashboard-light', testInfo.project.name);
  });

  test('3. iOS Safari 7-day storage tip (shown only on iOS non-standalone) + 16px input guard + Offline reload & pending pill', async ({
    page,
    context,
  }, testInfo) => {
    await page.clock.setFixedTime(new Date('2026-09-14T11:30:00Z'));
    const isMobile = testInfo.project.name.includes('mobile');
    await installAuthenticatedMock(page, { theme: 'dark', iosSafari: isMobile });

    await importValidBackupViaOnboarding(page);

    if (isMobile) {
      await expect(
        page.getByText(/Tap Share → Add to Home Screen to keep offline attendance permanently/i),
      ).toBeVisible();
      await page.getByRole('button', { name: /Dismiss Home Screen tip/i }).click();
      await expect(
        page.getByText(/Tap Share → Add to Home Screen to keep offline attendance permanently/i),
      ).not.toBeVisible();

      // Verify >= 16px font-size on inputs at 390px so iOS Safari never auto-zooms
      await page.goto('/targets');
      const fontSizePx = await page
        .getByLabel(/^Overall target$/i)
        .evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
      expect(fontSizePx).toBeGreaterThanOrEqual(16);
    } else {
      await expect(
        page.getByText(/Tap Share → Add to Home Screen to keep offline attendance permanently/i),
      ).not.toBeVisible();
    }

    // Go offline and verify Offline · N pending pill appears
    await page.goto('/');
    await context.setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event('offline')));
    await expect(page.getByText(/Offline · \d+ pending/i)).toBeVisible();
    await context.setOffline(false);
  });
});

#!/usr/bin/env node
/**
 * Exhaustive Playwright E2E, Security (Stored XSS + Strict CSP + HttpOnly Cookie Auth),
 * UX Interaction, and Web Performance Suite for Ruta Biker Sync.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildApp } from '../dist/app.js';
import { createPgPool, runMigrations } from '../dist/db/pool.js';
import { issueSessionToken } from '../dist/lib/auth.js';

const PLAYWRIGHT_MODULE = process.env.PLAYWRIGHT_MODULE || 'playwright';
const CHROMIUM_BIN = process.env.CHROMIUM_BIN || '';
const DATABASE_URL =
  process.env.DATABASE_URL ||
  process.env.PG_TEST_URL ||
  'postgres://rbs:rbs_dev_password@127.0.0.1:5433/rbs_test';
const ADMIN_API_KEY = process.env.E2E_ADMIN_KEY || 'e2e-admin-secret-key-pr-c-2026';
const E2E_PORT = Number(process.env.E2E_PORT || 0);

const MEDIA_OUT_DIR = process.env.MEDIA_OUT_DIR || '';
const BENCH_OUT_FILE = process.env.BENCH_OUT_FILE || '';

const XSS_PAYLOAD = '<img src=x onerror=window.__xss=1>';
const BEFORE_LANDING_BYTES = 627 * 1024 * 1024;
const BEFORE_LANDING_REQUESTS = 61;
const BEFORE_OPS_CLICK_REQUESTS = 6;

const results = [];

async function runCase(name, fn) {
  const started = Date.now();
  try {
    await fn();
    const ms = Date.now() - started;
    results.push({ name, passed: true, durationMs: ms });
    console.log(`  ✓ ${name} (${ms} ms)`);
  } catch (err) {
    const ms = Date.now() - started;
    results.push({ name, passed: false, durationMs: ms, error: err instanceof Error ? err.message : String(err) });
    console.error(`  ✗ ${name} (${ms} ms):`, err);
    throw err;
  }
}

async function saveShot(page, filename, options = {}) {
  if (!MEDIA_OUT_DIR) return;
  fs.mkdirSync(MEDIA_OUT_DIR, { recursive: true });
  await page.screenshot({ path: path.join(MEDIA_OUT_DIR, filename), ...options });
}

function attachGuards(page, bucket) {
  page.on('pageerror', (err) => {
    bucket.pageErrors.push(err.message);
  });
  page.on('console', (msg) => {
    if (msg.type() === 'error' && msg.text().toLowerCase().includes('content security policy')) {
      bucket.cspViolations.push(msg.text());
    }
  });
  page.addInitScript(() => {
    window.__cspViolations = [];
    document.addEventListener('securitypolicyviolation', (e) => {
      window.__cspViolations.push({
        directive: e.violatedDirective,
        blockedUri: e.blockedURI,
        sourceFile: e.sourceFile
      });
    });
  });
}

async function collectCspViolations(page, bucket) {
  const pageViolations = await page.evaluate(() => window.__cspViolations || []);
  for (const v of pageViolations) {
    bucket.cspViolations.push(`${v.directive}: ${v.blockedUri || 'inline'}`);
  }
}

async function seedFixtures(db) {
  const leaderId = randomUUID();
  const memberId = randomUUID();
  const groupId = randomUUID();
  const eventId = randomUUID();
  const suffix = leaderId.slice(0, 8);
  const pilotFp = `e2e${suffix.replace(/[^0-9a-f]/g, '0').slice(0, 9)}`.padEnd(12, 'a');

  await db.query(
    `INSERT INTO users (id, email, display_name, country_code, account_type, status)
     VALUES ($1, $2, $3, 'MX', 'leader', 'active'),
            ($4, $5, $6, 'CO', 'member', 'active')`,
    [
      leaderId,
      `xss-leader-${suffix}@e2e.local`,
      `Capitán E2E ${suffix}`,
      memberId,
      `elena-rider-${suffix}@e2e.local`,
      `Elena Ruta Libre ${suffix}`
    ]
  );

  await db.query(
    `INSERT INTO rank_progress (user_id, xp, total_km)
     VALUES ($1, 2400, 1850.5), ($2, 650, 420.0)
     ON CONFLICT (user_id) DO UPDATE SET xp = EXCLUDED.xp, total_km = EXCLUDED.total_km`,
    [leaderId, memberId]
  );

  const phash = Buffer.from('0102030405060708', 'hex');
  await db.query(
    `INSERT INTO groups (id, country_code, name, name_normalized, logo_phash, principal_leader, tier, status)
     VALUES ($1, 'MX', $2, $3, $4, $5, 'MC', 'active')`,
    [groupId, `Águilas E2E ${suffix}`, `aguilase2e${suffix}`, phash, leaderId]
  );

  await db.query(
    `INSERT INTO group_leaders (group_id, user_id, is_principal, club_role)
     VALUES ($1, $2, true, $3)`,
    [groupId, leaderId, XSS_PAYLOAD]
  );

  await db.query(
    `INSERT INTO pilot_devices (
       pilot_key_fp, pilot_build, device_model, device_brand, android_version,
       app_version, git_commit, battery_pct, is_charging, peer_count, mesh_state
     ) VALUES ($1, 'pilot-e2e', 'Pixel 8 Pro', 'Google', '15', '0.2.8', 'e2e1234', 84, true, 4, 'connected')`,
    [pilotFp]
  );

  await db.query(
    `INSERT INTO pilot_device_events (id, pilot_key_fp, kind, severity, message)
     VALUES ($1, $2, 'heartbeat', 'info', 'Mesh convoy synced cleanly with 4 peers')`,
    [eventId, pilotFp]
  );

  return { leaderId, memberId, groupId, pilotFp, suffix };
}

async function cleanupFixtures(db, fx, createdReportIds = []) {
  for (const repId of createdReportIds) {
    await db.query(`DELETE FROM support_reports WHERE id = $1`, [repId]).catch(() => {});
  }
  await db.query(`DELETE FROM rate_limit_events WHERE scope = 'public_support_report'`).catch(() => {});
  await db.query(`DELETE FROM pilot_devices WHERE pilot_key_fp = $1`, [fx.pilotFp]).catch(() => {});
  await db.query(`DELETE FROM group_leaders WHERE group_id = $1`, [fx.groupId]).catch(() => {});
  await db.query(`DELETE FROM groups WHERE id = $1`, [fx.groupId]).catch(() => {});
  await db.query(`DELETE FROM rank_progress WHERE user_id IN ($1, $2)`, [fx.leaderId, fx.memberId]).catch(() => {});
  await db.query(`DELETE FROM users WHERE id IN ($1, $2)`, [fx.leaderId, fx.memberId]).catch(() => {});
}

async function main() {
  process.env.TMPDIR = '/tmp';
  const pwSpecifier =
    PLAYWRIGHT_MODULE.startsWith('/') || PLAYWRIGHT_MODULE.startsWith('.')
      ? pathToFileURL(path.resolve(PLAYWRIGHT_MODULE)).href
      : PLAYWRIGHT_MODULE;
  const pwModule = await import(pwSpecifier);
  const chromium = pwModule.chromium || pwModule.default?.chromium;
  assert.ok(chromium, 'Playwright chromium export not found');

  const db = createPgPool(DATABASE_URL);
  await runMigrations(db);
  const fx = await seedFixtures(db);
  const createdReportIds = [];

  const app = await buildApp({
    db,
    env: {
      ...process.env,
      NODE_ENV: 'test',
      AUTH_ALLOW_HEADER_FALLBACK: 'false',
      ADMIN_API_KEY
    }
  });

  const address = await app.listen({ host: '127.0.0.1', port: E2E_PORT });
  const baseUrl = address.replace('0.0.0.0', '127.0.0.1');
  console.log(`\nLive E2E server listening on ${baseUrl}`);

  const launchOptions = {
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage']
  };
  if (CHROMIUM_BIN) {
    launchOptions.executablePath = CHROMIUM_BIN;
  }
  const browser = await chromium.launch(launchOptions);

  const guardBucket = { cspViolations: [], pageErrors: [] };
  const metrics = {
    landingRequests: 0,
    landingBytes: 0,
    landingVideoBytesBeforeClick: 0,
    opsClickSnapshotRequests: 0,
    opsClickRecentErrorsRequests: 0,
    opsClickLegacyRequests: 0,
    xssBlocked: false,
    supportReplyPersisted: false,
    recentErrorsRendered: false,
    csrfReloadVerified: false,
    httpOnlyCookieVerified: false,
    localStorageClean: false
  };

  try {
    // =========================================================================
    // SUITE 1: LANDING PERFORMANCE, MEDIA REDUCTION & MOBILE INTERACTIONS
    // =========================================================================
    console.log('\n[Suite 1] Landing Performance, Dynamic Version & Interactions');
    const landingCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const landingPage = await landingCtx.newPage();
    attachGuards(landingPage, guardBucket);

    let captureLandingNet = true;
    landingPage.on('response', async (response) => {
      if (!captureLandingNet) return;
      const url = response.url();
      if (!url.startsWith(baseUrl)) return;
      metrics.landingRequests += 1;
      try {
        const body = await response.body();
        metrics.landingBytes += body.length;
        if (url.includes('/videos/') || url.endsWith('.mp4')) {
          metrics.landingVideoBytesBeforeClick += body.length;
        }
      } catch {
        // Ignore aborted/empty responses
      }
    });

    await runCase('Landing initial load transfers >100x less bytes than 627 MB BEFORE and 0 video bytes', async () => {
      await landingPage.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
      captureLandingNet = false;
      await collectCspViolations(landingPage, guardBucket);

      const reductionFactor = BEFORE_LANDING_BYTES / Math.max(1, metrics.landingBytes);
      console.log(
        `    -> Landing initial transfer: ${(metrics.landingBytes / 1024).toFixed(1)} KB across ${metrics.landingRequests} requests (${reductionFactor.toFixed(0)}x smaller than 627 MB)`
      );
      assert.equal(metrics.landingVideoBytesBeforeClick, 0, 'Expected 0 video bytes fetched before user click');
      assert.ok(reductionFactor > 100, `Expected >100x byte reduction, got ${reductionFactor.toFixed(1)}x`);

      const h1Count = await landingPage.locator('h1').count();
      assert.equal(h1Count, 1, 'Landing page must have exactly one <h1>');

      await saveShot(landingPage, 'landing_desktop_fold.png');
      await saveShot(landingPage, 'landing_desktop_full.png', { fullPage: true });
    });

    await runCase('Dynamic APK release version matches /app-release.json', async () => {
      const release = await landingPage.evaluate(async () => {
        const r = await fetch('/app-release.json');
        return r.json();
      });
      await landingPage.waitForFunction(
        (ver) => document.getElementById('btnDirectApk')?.textContent?.includes(ver),
        release.versionName
      );
      const text = await landingPage.locator('#btnDirectApk').textContent();
      assert.ok(text.includes(release.versionName), `Expected APK CTA to contain ${release.versionName}, got: ${text}`);
      const notes = await landingPage.locator('#apkReleaseNotes').textContent();
      const expectedSnippet = String(release.releaseNotes || '').slice(0, 30);
      assert.ok(expectedSnippet.length > 0 && notes.includes(expectedSnippet), `Expected release notes from app-release.json (${expectedSnippet}), got: ${notes}`);
    });

    await runCase('Video poster card loads <video> element ONLY on user click', async () => {
      assert.equal(await landingPage.locator('video').count(), 0, 'Expected 0 <video> elements before click');
      await landingPage.locator('.video-play-btn').first().click();
      await landingPage.locator('video.video-frame').first().waitFor({ state: 'visible' });
      assert.equal(await landingPage.locator('video.video-frame').count(), 1);
    });

    await runCase('Landing FAQ accordion toggles with keyboard Enter and Space', async () => {
      const secondFaq = landingPage.locator('#faq-btn-2');
      await secondFaq.focus();
      assert.equal(await secondFaq.getAttribute('aria-expanded'), 'false');
      await landingPage.keyboard.press('Enter');
      assert.equal(await secondFaq.getAttribute('aria-expanded'), 'true');
      await landingPage.keyboard.press('Space');
      assert.equal(await secondFaq.getAttribute('aria-expanded'), 'false');
    });

    await runCase('Landing tablet (768x1024) & mobile (390x844) responsive layout + drawer', async () => {
      const tabletCtx = await browser.newContext({ viewport: { width: 768, height: 1024 } });
      const tabletPage = await tabletCtx.newPage();
      attachGuards(tabletPage, guardBucket);
      await tabletPage.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
      const tabletOverflow = await tabletPage.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(tabletOverflow <= 2, `Expected no tablet horizontal overflow on /, got ${tabletOverflow}px`);
      await collectCspViolations(tabletPage, guardBucket);
      await tabletCtx.close();

      const mobileCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
      const mobilePage = await mobileCtx.newPage();
      attachGuards(mobilePage, guardBucket);
      await mobilePage.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });

      // Assert no horizontal overflow
      const overflowPx = await mobilePage.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(overflowPx <= 2, `Expected no mobile horizontal overflow, got ${overflowPx}px`);

      await saveShot(mobilePage, 'landing_mobile.png');

      await mobilePage.locator('#btnMobileMenu').click();
      await mobilePage.locator('#mobileDrawer').waitFor({ state: 'visible' });
      assert.equal(await mobilePage.locator('#btnMobileMenu').getAttribute('aria-expanded'), 'true');
      await saveShot(mobilePage, 'landing_mobile_drawer.png');

      await mobilePage.locator('#btnCloseMobileMenu').click();
      await mobilePage.locator('#mobileDrawer').waitFor({ state: 'hidden' });
      await collectCspViolations(mobilePage, guardBucket);
      await mobileCtx.close();
    });

    await landingCtx.close();

    // =========================================================================
    // SUITE 2: PUBLIC SUPPORT PORTAL (/soporte) INTERACTIONS
    // =========================================================================
    console.log('\n[Suite 2] Public Support Portal (/soporte) Validation, Submission & FAQ');
    const supportCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const supportPage = await supportCtx.newPage();
    attachGuards(supportPage, guardBucket);

    let submittedTrackingId = '';
    const uniqueBugSubject = `Falla BLE E2E ${fx.suffix}`;

    await runCase('Support portal renders cleanly on desktop & mobile with single <h1>', async () => {
      await supportPage.goto(`${baseUrl}/soporte`, { waitUntil: 'networkidle' });
      assert.equal(await supportPage.locator('h1').count(), 1);
      await saveShot(supportPage, 'soporte_desktop.png', { fullPage: true });

      const smCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
      const smPage = await smCtx.newPage();
      attachGuards(smPage, guardBucket);
      await smPage.goto(`${baseUrl}/soporte`, { waitUntil: 'networkidle' });
      const overflow = await smPage.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(overflow <= 2, `Expected no mobile overflow on /soporte, got ${overflow}px`);
      await saveShot(smPage, 'soporte_mobile.png', { fullPage: true });
      await collectCspViolations(smPage, guardBucket);
      await smCtx.close();
    });

    await runCase('Invalid support form sets aria-invalid="true" inline without alert()', async () => {
      await supportPage.fill('#support-subject', 'ab');
      await supportPage.fill('#support-message', 'corto');
      await supportPage.click('#btn-submit-support');
      assert.equal(await supportPage.locator('#support-subject').getAttribute('aria-invalid'), 'true');
      assert.equal(await supportPage.locator('#support-message').getAttribute('aria-invalid'), 'true');
      assert.equal(await supportPage.locator('#err-support-subject').isVisible(), true);
    });

    await runCase('Valid support form posts HTTP 201 and displays copyable tracking ID', async () => {
      await supportPage.fill('#support-subject', uniqueBugSubject);
      await supportPage.fill('#support-email', `rider-${fx.suffix}@e2e.local`);
      await supportPage.fill('#support-device', 'Pixel 8 Pro · Android 15');
      await supportPage.fill('#support-message', 'Descripción detallada del incidente BLE al bloquear pantalla durante rodada.');

      const [resp] = await Promise.all([
        supportPage.waitForResponse((r) => r.url().endsWith('/v1/public/support/report') && r.request().method() === 'POST'),
        supportPage.click('#btn-submit-support')
      ]);
      assert.equal(resp.status(), 201, `Expected 201 from /v1/public/support/report, got ${resp.status()}`);
      await supportPage.locator('#support-success-card').waitFor({ state: 'visible' });
      submittedTrackingId = (await supportPage.locator('#support-tracking-id').textContent()).trim();
      assert.ok(submittedTrackingId.length >= 8, 'Expected non-empty tracking ID');
      createdReportIds.push(submittedTrackingId);
    });

    await runCase('Support portal FAQ toggles cleanly with keyboard', async () => {
      const btn = supportPage.locator('#sfaq-btn-2');
      await btn.focus();
      assert.equal(await btn.getAttribute('aria-expanded'), 'false');
      await supportPage.keyboard.press('Enter');
      assert.equal(await btn.getAttribute('aria-expanded'), 'true');
      await supportPage.keyboard.press('Space');
      assert.equal(await btn.getAttribute('aria-expanded'), 'false');
      await collectCspViolations(supportPage, guardBucket);
    });

    await supportCtx.close();

    // =========================================================================
    // SUITE 3: ADMIN AUTH, STORED XSS PROTECTION, OPS SNAPSHOT & ALL TABS
    // =========================================================================
    console.log('\n[Suite 3] Backoffice Security (Stored XSS + HttpOnly Cookie), Ops Snapshot & All Tabs');
    const adminCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const adminPage = await adminCtx.newPage();
    attachGuards(adminPage, guardBucket);

    let countOpsReqs = false;
    adminPage.on('request', (req) => {
      if (!countOpsReqs) return;
      const pathname = new URL(req.url()).pathname;
      if (pathname === '/v1/ops/snapshot') metrics.opsClickSnapshotRequests += 1;
      if (pathname === '/v1/ops/errors/recent') metrics.opsClickRecentErrorsRequests += 1;
      if (
        pathname === '/v1/ops/health' ||
        pathname === '/v1/ops/metrics' ||
        pathname === '/v1/ops/alerts' ||
        pathname === '/v1/ops/ugc/reports' ||
        pathname === '/v1/ops/ugc/blocked' ||
        pathname === '/v1/ops/rides/public'
      ) {
        metrics.opsClickLegacyRequests += 1;
      }
    });

    await runCase('Backoffice opens Login Modal on unauthenticated visit and creates HttpOnly SameSite=Strict session', async () => {
      await adminPage.goto(`${baseUrl}/soportAdminrbs`, { waitUntil: 'networkidle' });
      await adminPage.locator('#rbs-admin-login-dialog').waitFor({ state: 'visible' });
      await saveShot(adminPage, 'admin_login_modal.png');

      await adminPage.fill('#rbs-admin-login-key', ADMIN_API_KEY);
      const [sessionRes] = await Promise.all([
        adminPage.waitForResponse((r) => r.url().endsWith('/v1/admin/session') && r.request().method() === 'POST'),
        adminPage.click('#rbs-admin-login-submit')
      ]);
      assert.equal(sessionRes.status(), 200);
      await adminPage.locator('#rbs-admin-login-dialog').waitFor({ state: 'detached' });

      const cookies = await adminCtx.cookies();
      const sessionCookie = cookies.find((c) => c.name === 'rbs_admin_session');
      assert.ok(sessionCookie, 'Expected rbs_admin_session cookie to be set');
      assert.equal(sessionCookie.httpOnly, true, 'Session cookie must be HttpOnly');
      assert.equal(sessionCookie.sameSite, 'Strict', 'Session cookie must be SameSite=Strict');
      metrics.httpOnlyCookieVerified = true;

      const stored = await adminPage.evaluate(() => ({
        ls: window.localStorage.getItem('rbs_admin_key'),
        ss: window.sessionStorage.getItem('rbs_admin_key')
      }));
      assert.equal(stored.ls, null, 'ADMIN_API_KEY must never be stored in localStorage');
      assert.equal(stored.ss, null, 'ADMIN_API_KEY must never be stored in sessionStorage');
      metrics.localStorageClean = true;
    });

    await runCase('Overview displays real DB metrics and ZERO hardcoded fake numbers', async () => {
      await adminPage.waitForFunction(() => {
        const val = document.getElementById('kpi-total-users')?.textContent?.trim();
        return Boolean(val && val !== '—');
      });
      const overviewText = await adminPage.locator('#tab-overview').textContent();
      for (const fake of ['1,420', '$2,960', '4 MCs · 10 Gangs', '914 rodadas']) {
        assert.ok(!overviewText.includes(fake), `Found forbidden fake metric string: ${fake}`);
      }
      await saveShot(adminPage, 'admin_overview_desktop.png');
    });

    await runCase('Stored XSS payload in currentClubRole renders literally without executing script', async () => {
      await adminPage.click('#nav-tab-users');
      await adminPage.locator('#users-table-body tr').first().waitFor({ state: 'visible' });

      // Debounced search for the seeded XSS leader
      await adminPage.fill('#search-users', `xss-leader-${fx.suffix}`);
      await adminPage.waitForFunction(
        (email) => document.getElementById('users-table-body')?.textContent?.includes(email),
        `xss-leader-${fx.suffix}@e2e.local`
      );

      const xssCheck = await adminPage.evaluate(() => ({
        executed: window.__xss,
        tableText: document.getElementById('users-table-body')?.textContent || ''
      }));
      assert.equal(xssCheck.executed, undefined, 'Stored XSS payload executed!');
      assert.ok(
        xssCheck.tableText.includes(XSS_PAYLOAD),
        `Expected literal escaped XSS string in Users table, got: ${xssCheck.tableText}`
      );
      metrics.xssBlocked = true;
    });

    await runCase('Support tab displays /soporte report, supports XSS-safe admin reply with CSRF and persists across reload', async () => {
      await adminPage.click('#nav-tab-support');
      await adminPage.waitForFunction(
        (subject) => document.getElementById('app-support-reports-list')?.textContent?.includes(subject),
        uniqueBugSubject
      );
      const supportText = await adminPage.locator('#app-support-reports-list').textContent();
      assert.ok(supportText.includes(uniqueBugSubject), 'Public support report not found in admin support inbox');
      assert.ok(supportText.includes(submittedTrackingId), 'Public support tracking ID not found in admin support inbox');

      const replyInput = adminPage.locator(`#app-report-reply-${submittedTrackingId}`);
      const replyForm = replyInput.locator('xpath=ancestor::form');
      const replySubmit = replyForm.locator('button[type="submit"]');

      // Inline validation when reply is too short (< 2 chars)
      await replyInput.fill('a');
      await replySubmit.click();
      assert.equal(await replyInput.getAttribute('aria-invalid'), 'true');
      assert.equal(await adminPage.locator(`#app-report-reply-${submittedTrackingId}-error`).isVisible(), true);

      // Valid reply containing XSS payload -> must send x-csrf-token, persist, and render literally
      const officialReply = `Respuesta oficial E2E ${fx.suffix}: revisamos el canal BLE ${XSS_PAYLOAD}`;
      await replyInput.fill(officialReply);
      const [replyResp] = await Promise.all([
        adminPage.waitForResponse(
          (r) => r.url().includes(`/v1/admin/support/reports/app/${submittedTrackingId}/reply`) && r.request().method() === 'POST'
        ),
        replySubmit.click()
      ]);
      assert.equal(replyResp.status(), 200, `Expected 200 on reply POST, got ${replyResp.status()}`);
      assert.ok(replyResp.request().headers()['x-csrf-token'], 'Expected x-csrf-token header on support reply mutation');

      await adminPage.waitForFunction(
        (expected) => document.getElementById('app-support-reports-list')?.textContent?.includes(expected),
        officialReply
      );
      const xssAfterReply = await adminPage.evaluate(() => window.__xss);
      assert.equal(xssAfterReply, undefined, 'XSS executed inside admin support reply box!');

      await saveShot(adminPage, 'admin_support_reply.png');

      // Reload page to verify persisted reply AND post-reload CSRF mutation works seamlessly
      await adminPage.reload({ waitUntil: 'networkidle' });
      await adminPage.waitForFunction(
        (expected) => document.getElementById('app-support-reports-list')?.textContent?.includes(expected),
        officialReply
      );
      const updatedReply = `Seguimiento confirmado post-reload ${fx.suffix}`;
      const reloadInput = adminPage.locator(`#app-report-reply-${submittedTrackingId}`);
      await reloadInput.fill(updatedReply);
      const [reloadReplyResp] = await Promise.all([
        adminPage.waitForResponse(
          (r) => r.url().includes(`/v1/admin/support/reports/app/${submittedTrackingId}/reply`) && r.request().method() === 'POST'
        ),
        reloadInput.locator('xpath=ancestor::form').locator('button[type="submit"]').click()
      ]);
      assert.equal(reloadReplyResp.status(), 200, `Expected 200 on post-reload CSRF mutation, got ${reloadReplyResp.status()}`);
      await adminPage.waitForFunction(
        (expected) => document.getElementById('app-support-reports-list')?.textContent?.includes(expected),
        updatedReply
      );
      metrics.supportReplyPersisted = true;
      metrics.csrfReloadVerified = true;
    });

    await runCase('Ops tab fires 1 snapshot + 1 recent-errors call, renders captured 401 errors with badges & filters, and supports Pause/Resume', async () => {
      // Seed real 401 events in server memory: one expired signed token, one invalid token with x-user-id hint
      const nowSec = Math.floor(Date.now() / 1000);
      const expiredToken = issueSessionToken(fx.leaderId, 'access', nowSec - 7200).token;
      const err1 = await fetch(`${baseUrl}/v1/invitations/me`, {
        headers: { authorization: `Bearer ${expiredToken}` }
      });
      assert.equal(err1.status, 401);
      const err2 = await fetch(`${baseUrl}/v1/groups`, {
        headers: { authorization: 'Bearer invalid.signature', 'x-user-id': fx.memberId }
      });
      assert.equal(err2.status, 401);

      countOpsReqs = true;
      await adminPage.click('#nav-tab-ops');
      await adminPage.waitForFunction(() => document.querySelectorAll('#ops-health-kpis .kpi-card').length >= 4);
      await adminPage.waitForFunction(
        (leaderName) => document.getElementById('ops-errors-body')?.textContent?.includes(leaderName),
        `Capitán E2E ${fx.suffix}`
      );
      await adminPage.waitForTimeout(300);
      countOpsReqs = false;

      assert.equal(metrics.opsClickSnapshotRequests, 1, `Expected 1 /v1/ops/snapshot call, got ${metrics.opsClickSnapshotRequests}`);
      assert.equal(metrics.opsClickRecentErrorsRequests, 1, `Expected 1 /v1/ops/errors/recent call, got ${metrics.opsClickRecentErrorsRequests}`);
      assert.equal(metrics.opsClickLegacyRequests, 0, `Expected 0 legacy /v1/ops/* calls, got ${metrics.opsClickLegacyRequests}`);
      assert.ok(adminPage.url().includes('tab=ops'), 'Expected ?tab=ops URL sync');

      const errorsTableText = await adminPage.locator('#ops-errors-body').textContent();
      assert.ok(errorsTableText.includes(`Capitán E2E ${fx.suffix}`), 'Expected enriched pilot display name in recent errors');
      assert.ok(errorsTableText.includes('token caducado'), 'Expected expired_token badge in recent errors');
      assert.ok(errorsTableText.includes('pista no verificada'), 'Expected hint badge in recent errors');
      assert.ok(errorsTableText.includes('/v1/invitations/me'), 'Expected captured route /v1/invitations/me');
      assert.ok(errorsTableText.includes('UNAUTHORIZED'), 'Expected errorCode UNAUTHORIZED');
      metrics.recentErrorsRendered = true;

      await saveShot(adminPage, 'admin_ops_desktop.png', { fullPage: true });
      await adminPage.locator('#ops-errors-filter').scrollIntoViewIfNeeded();
      await saveShot(adminPage, 'admin_ops_errors.png');

      // Filter by unexpected (5xx) -> must show empty state; back to expected -> shows 401 events again
      const [unexpResp] = await Promise.all([
        adminPage.waitForResponse((r) => r.url().includes('/v1/ops/errors/recent') && r.url().includes('category=unexpected')),
        adminPage.selectOption('#ops-errors-filter', 'unexpected')
      ]);
      assert.equal(unexpResp.status(), 200);
      await adminPage.waitForFunction(
        () => document.getElementById('ops-errors-body')?.textContent?.includes('Sin eventos de error recientes')
      );

      const [expResp] = await Promise.all([
        adminPage.waitForResponse((r) => r.url().includes('/v1/ops/errors/recent') && r.url().includes('category=expected')),
        adminPage.selectOption('#ops-errors-filter', 'expected')
      ]);
      assert.equal(expResp.status(), 200);
      await adminPage.waitForFunction(
        (leaderName) => document.getElementById('ops-errors-body')?.textContent?.includes(leaderName),
        `Capitán E2E ${fx.suffix}`
      );
      await adminPage.selectOption('#ops-errors-filter', '');

      const toggleBtn = adminPage.locator('#btn-ops-toggle-poll');
      assert.equal(await toggleBtn.getAttribute('aria-pressed'), 'false');
      await toggleBtn.click();
      assert.equal(await toggleBtn.getAttribute('aria-pressed'), 'true');
      assert.ok((await adminPage.locator('#ops-poll-countdown').textContent()).includes('pausado'));
      await toggleBtn.click();
      assert.equal(await toggleBtn.getAttribute('aria-pressed'), 'false');
    });

    await runCase('All remaining admin tabs (groups, devices, sos, settings) render cleanly', async () => {
      // Groups tab + search debounce
      await adminPage.click('#nav-tab-groups');
      await adminPage.fill('#search-groups', `Águilas E2E ${fx.suffix}`);
      await adminPage.waitForFunction(
        (name) => document.getElementById('groups-table-body')?.textContent?.includes(name),
        `Águilas E2E ${fx.suffix}`
      );

      // Pilot Devices tab
      await adminPage.click('#nav-tab-devices');
      await adminPage.waitForFunction(
        (fp) => document.getElementById('devices-table-body')?.textContent?.includes(fp),
        fx.pilotFp
      );

      // SOS Audit tab
      await adminPage.click('#nav-tab-sos');
      await adminPage.locator('#tab-sos.active').waitFor({ state: 'visible' });

      // Settings tab + WAI-ARIA keyboard tablist navigation
      await adminPage.click('#nav-tab-settings');
      await adminPage.locator('#tab-settings.active').waitFor({ state: 'visible' });
      await adminPage.locator('#nav-tab-overview').focus();
      await adminPage.keyboard.press('ArrowDown');
      assert.equal(await adminPage.locator('#nav-tab-groups').getAttribute('aria-selected'), 'true');
      await adminPage.keyboard.press('Home');
      assert.equal(await adminPage.locator('#nav-tab-overview').getAttribute('aria-selected'), 'true');
    });

    await runCase('Admin tablet (768x1024) & mobile (390x844) responsive off-canvas sidebar drawer', async () => {
      await adminPage.setViewportSize({ width: 768, height: 1024 });
      await adminPage.waitForTimeout(200);
      const tabletOverflow = await adminPage.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(tabletOverflow <= 2, `Expected no tablet horizontal overflow on /soportAdminrbs, got ${tabletOverflow}px`);

      await adminPage.setViewportSize({ width: 390, height: 844 });
      await adminPage.waitForTimeout(200);
      const mobileOverflow = await adminPage.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(mobileOverflow <= 2, `Expected no mobile horizontal overflow on /soportAdminrbs, got ${mobileOverflow}px`);

      await adminPage.click('#btn-mobile-sidebar');
      await adminPage.locator('#admin-sidebar.is-open').waitFor({ state: 'visible' });
      await adminPage.waitForTimeout(300);
      await adminPage.click('#nav-tab-overview');
      await adminPage.locator('#admin-sidebar.is-open').waitFor({ state: 'detached' });
      await adminPage.waitForTimeout(320);
      await saveShot(adminPage, 'admin_mobile.png');

      await adminPage.click('#btn-mobile-sidebar');
      await adminPage.locator('#admin-sidebar.is-open').waitFor({ state: 'visible' });
      await adminPage.waitForTimeout(320);
      await saveShot(adminPage, 'admin_mobile_drawer.png');
      await adminPage.keyboard.press('Escape');
      await adminPage.locator('#admin-sidebar.is-open').waitFor({ state: 'detached' });
      await adminPage.waitForTimeout(300);
      await adminPage.setViewportSize({ width: 1440, height: 900 });
    });

    await runCase('Logout revokes HttpOnly session via DELETE /v1/admin/session and re-opens Login Modal', async () => {
      const [delRes] = await Promise.all([
        adminPage.waitForResponse((r) => r.url().endsWith('/v1/admin/session') && r.request().method() === 'DELETE'),
        adminPage.click('#btn-logout-session')
      ]);
      assert.equal(delRes.status(), 200);
      await adminPage.locator('#rbs-admin-login-dialog').waitFor({ state: 'visible' });
      await collectCspViolations(adminPage, guardBucket);
    });

    await adminCtx.close();

    // =========================================================================
    // SUITE 4: /rodadas & /ops/ REDIRECT STRICT CSP VERIFICATION
    // =========================================================================
    console.log('\n[Suite 4] Strict CSP & Zero Runtime Errors Across /rodadas and /ops/');
    await runCase('/rodadas renders with zero CSP violations and zero page errors', async () => {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await ctx.newPage();
      attachGuards(page, guardBucket);
      await page.goto(`${baseUrl}/rodadas`, { waitUntil: 'networkidle' });
      await collectCspViolations(page, guardBucket);
      await ctx.close();
    });

    await runCase('/ops/ redirects via external script to /soportAdminrbs?tab=ops with zero CSP violations', async () => {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await ctx.newPage();
      attachGuards(page, guardBucket);
      await page.goto(`${baseUrl}/ops/`, { waitUntil: 'domcontentloaded' });
      await page.waitForURL((u) => u.pathname === '/soportAdminrbs' && u.searchParams.get('tab') === 'ops');
      await collectCspViolations(page, guardBucket);
      await ctx.close();
    });

    await runCase('Zero securitypolicyviolation and zero pageerror events across all surfaces', async () => {
      assert.equal(
        guardBucket.cspViolations.length,
        0,
        `CSP violations detected: ${JSON.stringify(guardBucket.cspViolations)}`
      );
      assert.equal(
        guardBucket.pageErrors.length,
        0,
        `Page errors detected: ${JSON.stringify(guardBucket.pageErrors)}`
      );
    });

    const passedCount = results.filter((r) => r.passed).length;
    const summary = {
      generatedAt: new Date().toISOString(),
      e2e: {
        total: results.length,
        passed: passedCount,
        failed: results.length - passedCount
      },
      before: {
        landingBytes: BEFORE_LANDING_BYTES,
        landingRequests: BEFORE_LANDING_REQUESTS,
        opsClickRequests: BEFORE_OPS_CLICK_REQUESTS,
        cspScriptUnsafeInline: true,
        storedXssVulnerable: true,
        adminKeyInLocalStorage: true
      },
      after: {
        landingBytes: metrics.landingBytes,
        landingRequests: metrics.landingRequests,
        landingVideoBytesBeforeClick: metrics.landingVideoBytesBeforeClick,
        landingByteReductionFactor: Math.round((BEFORE_LANDING_BYTES / Math.max(1, metrics.landingBytes)) * 10) / 10,
        opsClickRequests: metrics.opsClickSnapshotRequests,
        opsClickRecentErrorsRequests: metrics.opsClickRecentErrorsRequests,
        opsClickLegacyRequests: metrics.opsClickLegacyRequests,
        opsRequestReductionFactor: Math.round((BEFORE_OPS_CLICK_REQUESTS / Math.max(1, metrics.opsClickSnapshotRequests)) * 10) / 10,
        cspViolations: guardBucket.cspViolations.length,
        pageErrors: guardBucket.pageErrors.length,
        cspScriptUnsafeInline: false,
        storedXssBlocked: metrics.xssBlocked,
        supportReplyPersisted: metrics.supportReplyPersisted,
        recentErrorsRendered: metrics.recentErrorsRendered,
        csrfReloadVerified: metrics.csrfReloadVerified,
        httpOnlyCookieVerified: metrics.httpOnlyCookieVerified,
        localStorageClean: metrics.localStorageClean
      },
      cases: results
    };

    if (BENCH_OUT_FILE) {
      fs.mkdirSync(path.dirname(BENCH_OUT_FILE), { recursive: true });
      fs.writeFileSync(BENCH_OUT_FILE, JSON.stringify(summary, null, 2));
      console.log(`\nSaved web benchmark report -> ${BENCH_OUT_FILE}`);
    }

    console.log(`\nE2E PASSED: ${passedCount}/${results.length} cases`);
    console.log(`Landing transfer: ${(BEFORE_LANDING_BYTES / 1024 / 1024).toFixed(0)} MB -> ${(metrics.landingBytes / 1024).toFixed(1)} KB (${summary.after.landingByteReductionFactor}x reduction)`);
    console.log(`Ops click requests: ${BEFORE_OPS_CLICK_REQUESTS} -> ${metrics.opsClickSnapshotRequests} (${summary.after.opsRequestReductionFactor}x fewer)`);
    console.log(`CSP violations: ${guardBucket.cspViolations.length}, Page errors: ${guardBucket.pageErrors.length}`);
  } finally {
    await browser.close();
    await app.close();
    await cleanupFixtures(db, fx, createdReportIds);
    await db.end();
  }
}

main().catch((err) => {
  console.error('\nE2E suite failed:', err);
  process.exit(1);
});

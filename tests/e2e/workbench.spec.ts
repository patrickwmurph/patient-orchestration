import { test, expect, type Page } from '@playwright/test';

test.describe.configure({ mode: 'serial' });

const shots = process.env.SHOT_DIR;
const shot = async (page: Page, name: string) => { if (shots) await page.screenshot({ path: `${shots}/${name}.png`, fullPage: true }); };
const ROLE_ID = ['intake', 'clinical', 'auth', 'ops', 'it'] as const;

async function setRole(page: Page, role: (typeof ROLE_ID)[number]) {
  await page.getByTestId('role-select').selectOption(role);
  await page.waitForLoadState('networkidle');
  await expect(page.getByTestId('role-select')).toHaveValue(role);
}
async function openReferral(page: Page, name: string, role: (typeof ROLE_ID)[number]) {
  await page.goto('/referrals');
  await setRole(page, role);
  await page.locator('[data-testid=referral-table] tbody tr', { hasText: name }).dblclick();
  await expect(page.getByTestId('summary')).toBeVisible();
}
const issue = (page: Page, key: string) => page.locator(`[data-issue="${key}"]`);
async function openIssue(page: Page, key: string) {
  await issue(page, key).getByTestId('resolve-issue').click();
  return issue(page, key);
}

test('processed packets leave Incoming Documents; overview lists the five workqueues', async ({ page }) => {
  await page.goto('/incoming');
  await expect(page.locator('[data-testid=incoming-table] tbody tr[data-fixture]')).toHaveCount(10);
  await expect(page.getByTestId('fixture-errors')).toHaveCount(0);
  await page.getByTestId('load-all').click();
  await expect(page.locator('[data-testid=incoming-table] tbody tr[data-fixture]')).toHaveCount(0);
  await expect(page.getByTestId('processed-packets')).toContainText('Already processed (10)');
  await page.goto('/queues');
  await expect(page.locator('[data-testid=queue-overview] tbody tr')).toHaveCount(5);
  await expect(page.getByTestId('active-incoming')).toHaveText('0');
  await expect(page.getByTestId('active-clinical')).toHaveText('6');
  await shot(page, '01-overview');
  await page.goto('/queues/intake');
  await expect(page.locator('[data-testid=queue-table] tbody tr[data-fixture="packet-01"]')).toHaveCount(1);
  await expect(page.locator('tr[data-fixture="packet-01"] li[data-task]')).toHaveCount(3);
  await page.goto('/queues/authorization');
  await expect(page.locator('[data-testid=queue-table] tbody tr[data-fixture]')).toHaveCount(2);
  for (const k of ['packet-02', 'packet-07']) await expect(page.locator(`tr[data-fixture="${k}"]`)).toContainText(/stress/i);
  await shot(page, '02b-auth-queue');
  await page.goto('/queues/clinical');
  await shot(page, '02c-clinical-queue');
  await page.goto('/queues/intake');
  await shot(page, '02-intake-queue');
});

test('navigation and technical visibility follow the role', async ({ page }) => {
  await page.goto('/queues');
  await setRole(page, 'clinical');
  await expect(page.getByTestId('main-nav').getByRole('link')).toHaveText(['Workflow Dashboard', 'Workqueues']);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Workflow Dashboard' })).toBeVisible();
  for (const denied of ['/performance', '/integration']) {
    await page.goto(denied);
    await expect(page).toHaveURL('http://localhost:3200/');
  }
  expect((await page.request.get('/api/kpi')).status()).toBe(403);
  await setRole(page, 'intake');
  await expect(page.getByTestId('main-nav').getByRole('link')).toHaveText(['Workflow Dashboard', 'Workqueues']);
  const denied = await page.request.post('/api/epic/run', { data: {} });
  expect(denied.status()).toBe(403);
  await openReferral(page, 'Ada Merrin', 'intake');
  await expect(page.getByTestId('tab-rules')).toHaveCount(0);
  await expect(page.getByTestId('tab-epic')).toHaveCount(0);
  expect(await page.content()).not.toContain('MSH|');
  await setRole(page, 'it');
  await page.getByTestId('tab-rules').click();
  await expect(page.locator('[data-rule]')).toHaveCount(15);
});

test('Tessa: Confirm All identity verification, then coverage resolved from its task', async ({ page }) => {
  await openReferral(page, 'Tessa Lornwell', 'intake');
  for (const h of ['IDENTITY_CONFLICTING', 'COVERAGE_PENDING', 'EVIDENCE_INSUFFICIENT:REPEAT-1', 'PA_PENDING']) await expect(page.locator(`[data-hold="${h}"]`)).toBeVisible();

  const id = await openIssue(page, 'intake:identity-verification');
  await id.getByTestId('action-identity').click();
  await expect(id.locator('input[type=checkbox]')).toHaveCount(0);
  await expect(id.getByTestId('identity-verify')).toBeDisabled(); // no winner is auto-selected
  await id.getByTestId('page-link-4').first().click();
  await expect(page.getByTestId('pdf-frame')).toHaveAttribute('src', /#page=4/);
  await id.getByTestId('accept-1958-06-12').check();
  await id.getByTestId('identity-reason').fill('Verified DOB with patient by phone (demo)');
  await shot(page, '03-identity');
  await id.getByTestId('identity-verify').click();
  await expect(page.getByTestId('change-banner')).toContainText('Identity verification');
  await expect(issue(page, 'intake:identity-verification')).toHaveCount(0);

  const cov = await openIssue(page, 'intake:coverage-verification');
  await expect(cov.getByTestId('issue-why')).toContainText('leaves coverage pending');
  await expect(cov.getByTestId('issue-needed')).toContainText('2026-09-01');
  const member = await cov.locator('[data-testid=issue-documented] tr', { hasText: 'Member ID' }).first().locator('td').nth(1).innerText();
  await cov.getByTestId('action-supplement-benefits').click();
  await cov.getByTestId('sup-benefits.response_date').fill('2026-10-01');
  await cov.getByTestId('sup-benefits.product').selectOption('Summit Crest Medicare Advantage');
  await cov.getByTestId('sup-benefits.member_id').fill(member);
  await cov.getByTestId('sup-benefits.status').selectOption('active');
  await cov.getByTestId('sup-reason').fill('Verification response received (demo)');
  await shot(page, '04-coverage-task');
  await cov.getByTestId('sup-save').click();
  await expect(issue(page, 'intake:coverage-verification')).toHaveCount(0);
  await expect(page.locator('[data-hold="COVERAGE_PENDING"]')).toHaveCount(0);

  await page.getByTestId('tab-timeline').click();
  await expect(page.getByTestId('timeline')).toContainText('Identity verification completed — ID-1 resolved');
  await expect(page.getByTestId('timeline')).toContainText('COV-1 resolved');
  await expect(page.getByTestId('timeline')).not.toContainText('{"');
  await shot(page, '05-timeline');
});

test('clinical and payer decisions are shown only as the role allows', async ({ page }) => {
  await openReferral(page, 'Farah Quill', 'auth');
  await page.getByTestId('tab-decisions').click();
  await expect(page.getByTestId('decision-clinical')).toHaveCount(0);
  await expect(page.getByTestId('payer-approve')).toBeEnabled();
  await setRole(page, 'intake');
  await expect(page.getByTestId('payer-approve')).toBeDisabled();
  await expect(page.getByTestId('decision-blocked')).toContainText('authorization specialist');
  await openReferral(page, 'Ada Merrin', 'clinical');
  await page.getByTestId('tab-decisions').click();
  await expect(page.getByTestId('clearance-not-required')).toBeVisible();
  await expect(page.getByTestId('clinical-clear')).toHaveCount(0);
});

test('Elias: the HMO-1 task opens the resting ECG form directly', async ({ page }) => {
  await openReferral(page, 'Elias Brinn', 'intake');
  const card = await openIssue(page, 'intake:evidence-request:HMO-1');
  await card.getByTestId('action-supplement-resting_ecg').click();
  await card.getByTestId('sup-test.date').fill('2026-09-30');
  for (const k of ['report_present', 'final', 'interpretation_present', 'measurements_present']) await card.getByTestId(`sup-test.${k}`).check();
  await card.getByTestId('sup-test.interpretation').fill('Sinus rhythm (MOCK report)');
  await card.getByTestId('sup-test.finding_terms').selectOption('normal_ecg');
  await card.getByTestId('sup-from').fill('Referring office (mock)');
  await card.getByTestId('sup-reason').fill('Requested report received (demo)');
  await shot(page, '06-ecg-task');
  await card.getByTestId('sup-save').click();
  await expect(issue(page, 'intake:evidence-request:HMO-1')).toHaveCount(0);
  await page.goto('/queues/intake');
  await expect(page.locator('tr[data-fixture="packet-06"]')).toHaveCount(0);
});

test('Dalia (no-PA): clinical clearance from the task -> EHR receipt, queue membership updates', async ({ page }) => {
  await openReferral(page, 'Dalia Kest', 'clinical');
  const card = await openIssue(page, 'clinical:clinical-review');
  await card.getByTestId('action-decision-clinical').click();
  await card.getByTestId('decision-rationale').fill('Expedited review completed (simulated demo)');
  await shot(page, '07-clinical-task');
  await card.getByTestId('clinical-clear').click();
  await expect(page.getByTestId('change-banner')).toContainText('clinical clearance');
  await setRole(page, 'it');
  await expect(async () => {
    await page.reload();
    await page.getByTestId('tab-epic').click();
    await expect(page.locator('[data-epic=initial]')).toContainText('acknowledged');
  }).toPass({ timeout: 20_000 });
  await expect(page.locator('[data-epic=initial]')).toContainText('PA not_required');
  await expect(page.locator('[data-epic=initial]')).toContainText('schedulingEligible=true');
  await page.goto('/referrals?scheduling=eligible');
  await expect(page.locator('tr[data-fixture="packet-05"]')).toHaveCount(1);
  await page.goto('/queues/clinical');
  await expect(page.locator('tr[data-fixture="packet-05"]')).toHaveCount(0);
  await page.goto('/');
  await shot(page, '08-dashboard');
});

test('evidence correction keeps the original and re-evaluates', async ({ page }) => {
  await openReferral(page, 'Ada Merrin', 'intake');
  await page.getByTestId('tab-evidence').click();
  const row = page.locator('[data-group="benefits:0"][data-field="benefits.status"]');
  await row.getByTestId('edit-benefits.status').click();
  await row.getByTestId('correct-value').selectOption('inactive');
  await row.getByTestId('correct-reason').fill('Payer portal shows termination (demo)');
  await row.getByTestId('correct-save').click();
  await expect(page.getByTestId('change-banner')).toContainText('coverage state');
  await expect(row.locator('.superseded')).toContainText('Active');
  await expect(page.locator('[data-hold="COVERAGE_INACTIVE"]')).toBeVisible();
  await expect(page.locator('[data-group="assessment:0"][data-field="assessment.requested_review"]').getByRole('button', { name: 'correct' })).toHaveCount(0);
});

test('whole overview row opens its queue; single click previews, double click opens, view is restored', async ({ page }) => {
  await page.goto('/queues');
  await page.locator('[data-queue=referrals] td').nth(2).click();
  await expect(page).toHaveURL(/\/referrals$/);
  const rows = page.locator('[data-testid=referral-table] tbody tr[data-fixture]');
  await expect(rows).toHaveCount(10);
  const order = () => rows.evaluateAll((els) => els.map((e) => e.getAttribute('data-fixture')));
  const defaultOrder = await order();

  await page.locator('[data-sort=age]').click();
  await expect(page.locator('th[aria-sort=ascending]')).toContainText('Age');
  const ascending = (await rows.locator('[data-col=age]').allInnerTexts()).map(Number);
  expect(ascending).toEqual([...ascending].sort((a, b) => a - b));
  await page.locator('[data-sort=age]').click();
  await expect(page.locator('th[aria-sort=descending]')).toContainText('Age');
  const descending = (await rows.locator('[data-col=age]').allInnerTexts()).map(Number);
  expect(descending).toEqual([...descending].sort((a, b) => b - a));
  await page.locator('[data-sort=priority]').click();
  await expect(rows.first().locator('[data-col=priority]')).toContainText('Urgent');
  await shot(page, '09-all-referrals');

  const tessa = page.locator('tr[data-fixture=packet-01]');
  await tessa.locator('[data-col=plan]').click();
  await expect(page).toHaveURL(/\/referrals$/);
  await expect(page.getByTestId('preview')).toContainText('Rule REPEAT-1');
  await expect(page.getByTestId('preview')).toContainText('Rule PLAN-SCMA');
  await expect(page.getByTestId('preview-others')).toContainText('Authorization specialist');
  await expect(tessa).toHaveAttribute('aria-selected', 'true');
  await shot(page, '10-preview');

  await page.getByTestId('filter-search').fill('Tessa');
  await expect(rows).toHaveCount(1);
  await tessa.locator('[data-col=procedure]').dblclick();
  await expect(page.getByTestId('summary')).toBeVisible();
  await shot(page, '11-detail');
  await page.getByTestId('back-link').click();
  await expect(page.getByTestId('filter-search')).toHaveValue('Tessa');
  await expect(page.locator('th[aria-sort=ascending]')).toContainText('Priority');
  await expect(page.getByTestId('preview')).toContainText('Tessa');

  await page.getByTestId('reset-view').click();
  expect(await order()).toEqual(defaultOrder);
});

test('double click with the preview closed, keyboard navigation and embedded controls', async ({ page }) => {
  await page.goto('/queues/intake');
  await setRole(page, 'intake');
  const row = page.locator('[data-testid=queue-table] tbody tr[data-fixture]').first();
  await row.locator('[data-col=age]').dblclick(); // right-hand column: the preview opens under the pointer
  await expect(page.getByTestId('summary')).toBeVisible();
  await page.goBack();
  await page.getByTestId('preview-close').click();

  await row.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('preview')).toBeVisible();
  await expect(page.getByTestId('preview-mine')).toBeVisible();
  await shot(page, '12-intake-preview');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('preview')).toHaveCount(0);

  const claim = page.getByTestId('claim').first();
  await claim.click();
  await expect(page.getByTestId('preview')).toHaveCount(0);
  await expect(page).toHaveURL(/\/queues\/intake$/);
  await expect(page.locator('[data-col=owner]', { hasText: 'intake.demo' }).first()).toBeVisible();

  await row.focus();
  await page.keyboard.press('Enter');
  await page.getByTestId('open-referral').click();
  await expect(page.getByTestId('summary')).toBeVisible();
  await page.goBack();
  await setRole(page, 'it');
  await page.goto('/integration');
  await expect(page.getByTestId('epic-readiness').locator('tbody tr')).toHaveCount(10);
  await shot(page, '13-hub');
  await page.goto('/incoming');
  await shot(page, '14-incoming');
});

test('D19: IT simulates an inbound Epic appointment; other roles see it without raw messages', async ({ page }) => {
  await page.goto('/queues');
  await setRole(page, 'it');
  await page.goto('/integration');
  const value = await page.locator('[data-testid=sim-referral] option', { hasText: 'packet-02' }).getAttribute('value');
  await page.getByTestId('sim-referral').selectOption(value!);
  await page.getByTestId('sim-date').fill('2026-10-08');
  await page.getByTestId('sim-time').fill('10:30');
  await page.getByTestId('sim-rationale').fill('Demo: scheduler booked while PA pending');
  await page.getByTestId('sim-submit').click();
  await expect(page.getByTestId('sim-result')).toHaveAttribute('data-status', 'accepted');
  await expect(page.locator('[data-testid=inbound-messages] tr[data-status=accepted]')).toHaveCount(1);
  await expect(page.getByTestId('inbound-appointments')).toContainText('2026-10-08 10:30');
  await shot(page, '20-integration-inbound');

  await page.goto('/referrals');
  await setRole(page, 'intake');
  const cell = page.locator('tr[data-fixture="packet-02"] td[data-col=appointment]');
  await expect(cell).toContainText('2026-10-08 10:30');
  await expect(cell.locator('[data-appointment]')).toHaveAttribute('data-appointment', 'scheduled_blocked');
  await page.locator('tr[data-fixture="packet-02"] td[data-col=patient]').click();
  await expect(page.getByTestId('preview-appointment')).toContainText('Scheduled · blockers outstanding');
  await expect(page.getByTestId('preview-ready')).toHaveText('No');
  await page.getByTestId('open-referral').click();
  await expect(page.getByTestId('appointment')).toContainText('2026-10-08 10:30');
  await expect(page.getByTestId('ready-status')).toContainText('No');
  expect(await page.content()).not.toContain('MSH|');
  await shot(page, '21-referral-appointment');
  const denied = await page.request.post('/api/epic/inbound/simulate', { data: { referralId: 'x', eventType: 'scheduled', date: '2026-10-08', time: '10:30' } });
  expect(denied.status()).toBe(403);
});

test('D20: IT advances the operational clock; workspace tracks handling time and records external work; KPI API reports it', async ({ page }) => {
  await page.goto('/queues');
  await setRole(page, 'it');
  await page.goto('/integration');
  await expect(page.getByTestId('sim-clock-now')).toHaveText('2026-10-01 08:00');
  await page.getByTestId('sim-clock-reason').fill('E2E: next business day');
  await page.getByTestId('sim-clock-bday').click();
  await expect(page.getByTestId('sim-clock-now')).toHaveText('2026-10-02 08:00');
  await expect(page.getByTestId('op-time')).toHaveText('2026-10-02 08:00');

  await openReferral(page, 'Dalia', 'intake');
  const tracker = page.getByTestId('handling-tracker');
  await expect(tracker).toBeVisible();
  await expect(tracker).toContainText('Administrative work');
  // Active time accrues only with recent input while the tab is visible and focused.
  for (let i = 0; i < 4; i++) { await page.mouse.move(200 + i * 10, 300); await page.waitForTimeout(800); }
  await expect(page.getByTestId('handling-status')).toContainText('counting');
  await expect(page.getByTestId('handling-visit')).not.toHaveText('0m 00s');
  await tracker.locator('summary').click();
  await page.getByTestId('manual-minutes').fill('7');
  await page.getByTestId('manual-activity').selectOption('telephone');
  await page.getByTestId('manual-note').fill('E2E: payer telephone follow-up');
  // The call ended an hour ago. Leaving the end time blank ("now") overlaps the time just measured
  // in the application and is rejected by the no-double-counting rule (known gap, BUILD_LOG D21).
  const earlier = new Date(Date.now() - 60 * 60_000);
  await tracker.locator('input[type=datetime-local]').fill(new Date(earlier.getTime() - earlier.getTimezoneOffset() * 60_000).toISOString().slice(0, 16));
  await page.getByTestId('manual-submit').click();
  await expect(page.getByTestId('handling-totals')).toContainText('external (manually recorded): 7 min');

  expect((await page.request.get('/api/kpi')).status()).toBe(403); // intake: no performance data (D21)
  await setRole(page, 'it');
  const res = await page.request.get('/api/kpi?period=2026-10&backlogThreshold=3');
  const j = await res.json();
  expect(j.ok).toBe(true);
  const dalia = j.result.handlingTime.orders.find((o: { fixtureKey: string }) => o.fixtureKey === 'packet-05');
  expect(dalia).toMatchObject({ manualMinutes: 7, measuredApplication: true });
  expect(j.result.administrativeBacklog.comparison.thresholdBusinessDays).toBe(3);
  expect(j.result.time).toMatchObject({ policyEvaluationDate: '2026-10-01', operationalNow: '2026-10-02T08:00' });
  await setRole(page, 'clinical');
  expect((await page.request.get('/api/kpi')).status()).toBe(403);
});

test('D21: Workflow Dashboard shows current workload and drills into permitted views', async ({ page }) => {
  await page.goto('/queues');
  await setRole(page, 'intake');
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Workflow Dashboard' })).toBeVisible();
  await expect(page.getByTestId('workload-summary').locator('[data-tile]')).toHaveCount(4);
  await expect(page.getByTestId('dashboard-queues').locator('tbody tr')).toHaveCount(4);
  await expect(page.getByTestId('authorization-breakdown').locator('tbody tr')).toHaveCount(6);
  await expect(page.getByTestId('readiness-breakdown').locator('tbody tr')).toHaveCount(4);
  await expect(page.locator('main')).not.toContainText('Ready to Schedule');
  expect(await page.content()).not.toContain('MSH|');
  await shot(page, '30-workflow-dashboard');

  const blocked = await page.locator('[data-bucket=blocked] [data-col=count]').innerText();
  await page.locator('[data-bucket=blocked] a').click();
  await expect(page.locator('[data-testid=referral-table] tbody tr[data-fixture]')).toHaveCount(Number(blocked));
  await expect(page.getByTestId('filter-focus')).toHaveValue('pa:blocked');

  await page.goto('/');
  const urgent = await page.locator('[data-tile=urgent] .stat').innerText();
  await page.locator('[data-tile=urgent]').click();
  await expect(page).toHaveURL(/\/queues\/clinical\?priority=urgent$/);
  await expect(page.locator('[data-testid=queue-table] tbody tr[data-fixture]')).toHaveCount(Number(urgent));

  await page.goto('/');
  await page.getByTestId('outstanding-table').locator('tbody tr[data-fixture] a').first().click();
  await expect(page.getByTestId('back-link')).toContainText('Workflow Dashboard');

  await setRole(page, 'auth');
  await page.goto('/');
  await expect(page.getByTestId('main-nav').getByRole('link')).toHaveText(['Workflow Dashboard', 'Workqueues']);
  await page.goto('/performance');
  await expect(page).toHaveURL('http://localhost:3200/');
});

test('D21: Operations Manager sees only the performance dashboard; routes and APIs refuse everything else', async ({ page }) => {
  await page.goto('/referrals');
  await setRole(page, 'intake');
  await page.locator('[data-testid=referral-table] tbody tr[data-fixture]').first().dblclick();
  await expect(page.getByTestId('summary')).toBeVisible();
  const referralPath = new URL(page.url()).pathname;
  const pdf = await page.getByTestId('pdf-frame').getAttribute('src');

  await setRole(page, 'ops'); // switching inside a referral lands on the performance dashboard
  await expect(page).toHaveURL(/\/performance$/);
  await expect(page.getByTestId('main-nav').getByRole('link')).toHaveText(['Operational Performance Dashboard']);
  await expect(page.getByTestId('primary-kpis')).toBeVisible();
  await expect(page.getByTestId('sim-clock-now')).toHaveCount(0);
  await shot(page, '31-performance');
  for (const path of ['/', '/queues', '/queues/intake', '/queues/clinical', '/queues/authorization', '/referrals', referralPath, '/incoming', '/integration']) {
    await page.goto(path);
    await expect(page, path).toHaveURL(/\/performance$/);
    await expect(page.getByTestId('performance-dashboard')).toBeVisible();
  }
  expect((await page.request.get(pdf!.split('#')[0])).status()).toBe(403);
  const id = referralPath.split('/').pop();
  const writes: [string, object][] = [
    [`/api/referrals/${id}/notes`, { body: 'x' }],
    [`/api/referrals/${id}/decision`, { kind: 'payer', decision: 'approved', rationale: 'attempt', revision: 0 }],
    [`/api/referrals/${id}/handling`, { sessionId: 'abcdefgh1234', workClass: 'administrative', activeMs: 1 }],
    [`/api/referrals/${id}/handling/manual`, { minutes: 1, activity: 'telephone', note: 'attempt' }],
    ['/api/packets/load-all', {}],
    ['/api/sim-clock', { minutes: 60, reason: 'attempt' }],
    ['/api/epic/run', {}],
    ['/api/epic/inbound/raw', { raw: 'x' }],
  ];
  for (const [url, data] of writes) expect((await page.request.post(url, { data })).status(), url).toBe(403);
  const kpi = await page.request.get('/api/kpi?period=2026-10');
  expect(kpi.status()).toBe(200);
  expect(await kpi.text()).not.toMatch(/contributors|evaluationId|MSH\|/);

  await setRole(page, 'it');
  await expect(page.getByTestId('main-nav').getByRole('link')).toHaveText(['Workflow Dashboard', 'Operational Performance Dashboard', 'Workqueues', 'IT tools: Integration Hub']);
  await page.goto('/integration');
  await expect(page.getByTestId('epic-stats')).toContainText('acknowledged');
});

test('authorization work is claimed and released from the queue and preview; Dashboard follows', async ({ page }) => {
  await page.goto('/queues');
  await setRole(page, 'auth');
  await page.goto('/');
  const row = page.locator('[data-bucket=actionable]');
  const total = Number(await row.locator('[data-col=count]').innerText());
  expect(total).toBeGreaterThan(0);
  await expect(row).toContainText(`${total} unclaimed · 0 claimed`);
  await row.locator('a').click();
  await expect(page).toHaveURL(/\/queues\/authorization\?auth=PA%20pending$/);
  const rows = page.locator('[data-testid=queue-table] tbody tr[data-fixture]');
  await expect(rows).toHaveCount(total);
  const first = rows.first();
  const fixture = await first.getAttribute('data-fixture');
  const assigned = page.locator(`tr[data-fixture="${fixture}"] [data-col=owner]`);
  await expect(first.getByTestId('claim')).toBeInViewport();
  await first.getByTestId('claim').click();
  await expect(assigned).toContainText('auth.demo');
  await page.getByTestId('main-nav').getByRole('link', { name: 'Workflow Dashboard' }).click();
  await expect(row).toContainText(`${total - 1} unclaimed · 1 claimed`);

  await page.goto('/queues/authorization');
  await page.locator(`tr[data-fixture="${fixture}"] [data-col=patient]`).click();
  await page.getByTestId('preview-release').click();
  await expect(assigned).toContainText('Unassigned');
  await expect(page.getByTestId('preview-claim').first()).toBeVisible();
  await page.getByTestId('preview-claim').first().click();
  await expect(assigned).toContainText('auth.demo');
  await shot(page, '32-auth-claimed');

  await setRole(page, 'clinical'); // sees the assignment, cannot change it
  await expect(assigned).toContainText('auth.demo');
  await expect(page.getByTestId('claim')).toHaveCount(0);
  await expect(page.getByTestId('release')).toHaveCount(0);
  await setRole(page, 'auth');
  await page.locator(`tr[data-fixture="${fixture}"]`).getByTestId('release').click();
  await expect(assigned).toContainText('Unassigned');
  await page.goto('/');
  await expect(row).toContainText(`${total} unclaimed · 0 claimed`);
});

test('D23: dashboard hierarchy, benchmark settings that persist, period controls, drilldowns and scenario modeling', async ({ page }) => {
  await page.goto('/performance');
  await setRole(page, 'ops');
  await expect(page.getByTestId('primary-kpis').locator('[data-kpi]')).toHaveCount(3);
  await expect(page.getByTestId('no-benchmarks')).toBeVisible();
  const readiness = page.locator('[data-kpi=readiness_time]');
  await expect(readiness.getByTestId('kpi-baseline')).toHaveText('Not configured');
  await expect(page.locator('[data-kpi=disruption_rate]').getByTestId('kpi-value')).not.toHaveText('0');
  await shot(page, '40-performance-unconfigured');

  await page.getByTestId('configure-link').click();
  const form = page.getByTestId('benchmark-form-readiness_time');
  await form.getByTestId('method').selectOption('historical');
  await form.getByTestId('period-start').fill('2026-09-01');
  await form.getByTestId('period-end').fill('2026-09-30');
  await form.getByTestId('preview').click();
  await expect(form.getByTestId('message')).toContainText('No baseline can be calculated');
  page.on('dialog', (d) => d.accept());
  await page.getByTestId('populate-profile').click();
  await expect(page.locator('[data-settings=handling_time]').getByTestId('in-use')).toContainText('18 min');
  await form.getByTestId('method').selectOption('manual');
  await form.getByTestId('baseline-value').fill('4');
  await form.getByTestId('baseline-source').fill('E2E: documented time study');
  await form.getByTestId('target-value').fill('3');
  await form.getByTestId('save').click();
  await expect(form.getByTestId('message')).toContainText('Saved version 2');
  await page.locator('[data-settings=readiness_time] summary').click();
  await expect(page.locator('[data-settings=readiness_time] [data-testid=history] tbody tr')).toHaveCount(2);
  await shot(page, '41-settings');

  await page.goto('/performance');
  await page.reload();
  await expect(readiness.getByTestId('kpi-baseline')).toHaveText('4 business days');
  await expect(page.locator('[data-kpi=handling_time]').getByTestId('kpi-change')).toContainText(/Not directly comparable|Insufficient/);
  await expect(page.getByTestId('handling-caveat')).toContainText('Not complete handling time');

  const calc = page.getByTestId('impact-calculator');
  await calc.getByTestId('impact-profile').click();
  await expect(calc.getByTestId('impact-hours-monthly')).toContainText('60 hours per month');
  await expect(calc.getByTestId('impact-hours-annual')).toContainText('720 hours per year');
  await expect(calc.getByTestId('impact-avoided-monthly')).toContainText('24 appointments per month');
  await calc.getByTestId('impact-projectedMinutes').fill('24');
  await expect(calc.getByTestId('impact-hours')).toContainText('Additional administrative time required');
  await shot(page, '42-performance-configured');
  await page.reload(); // scenario edits are never saved
  await expect(readiness.getByTestId('kpi-baseline')).toHaveText('4 business days');
  await expect(page.getByTestId('impact-projectedMinutes')).toHaveValue('12');

  // One synthetic order is described, never judged an improvement.
  await expect(readiness.getByTestId('kpi-direction')).toHaveText('▼ Lower than baseline');
  await expect(readiness).toContainText('Small sample');
  await expect(page.getByTestId('bottleneck-admin').locator('tbody tr')).toHaveCount(4);

  const queueCounts = page.getByTestId('queue-load').locator('tbody tr');
  await expect(queueCounts).toHaveCount(3);
  const current = await page.getByTestId('backlog-summary').locator('[data-backlog=count]').innerText();
  await page.getByTestId('period-select').selectOption('previous_month');
  await page.getByTestId('period-apply').click();
  await expect(page.getByTestId('reporting-context')).toContainText('previous month');
  await expect(readiness.getByTestId('kpi-unavailable')).toBeVisible();
  await expect(page.getByTestId('trend-empty')).toHaveCount(3);
  await expect(page.getByTestId('backlog-summary').locator('[data-backlog=count]')).toHaveText(current);
  await page.getByTestId('period-select').selectOption('custom');
  await page.getByTestId('period-from').fill('2026-10-01');
  await page.getByTestId('period-to').fill('2026-10-02');
  await page.getByTestId('period-apply').click();
  await expect(page.getByTestId('reporting-context')).toContainText('2026-10-01 to 2026-10-02');

  for (const id of ['kpi-records', 'workload-records', 'backlog-records']) await page.getByTestId(id).locator('summary').first().click();
  await shot(page, '43-performance-drilldowns');
  await expect(page.locator('main a[href^="/referrals"], main a[href^="/queues"], main a[href^="/incoming"]')).toHaveCount(0);
  await expect(page.locator('main')).not.toContainText(/Ready to Schedule|Lornwell|Merrin|\{"/);

  for (const role of ['intake', 'clinical', 'auth'] as const) {
    await page.goto('/queues');
    await setRole(page, 'it');
    await setRole(page, role);
    for (const path of ['/performance', '/performance/settings']) {
      await page.goto(path);
      await expect(page).toHaveURL('http://localhost:3200/');
    }
    expect((await page.request.post('/api/performance/benchmarks', { data: { action: 'illustrative' } })).status()).toBe(403);
  }
});

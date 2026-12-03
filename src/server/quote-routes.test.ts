import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import { AdminAuth } from '../auth/admin-auth.js';
import { openDatabase, type DB } from '../db/database.js';
import { publishPriceTable } from '../db/repositories/pricing.js';
import {
  COMPANY_SIZE_MULTIPLIERS_KEY,
  DEFAULT_COMPANY_SIZE_MULTIPLIERS,
  DEFAULT_TERMS_AND_CONDITIONS,
  DEFAULT_TERMS_KEY,
} from '../db/repositories/settings.js';
import { SupportEngine } from '../engine/support-engine.js';
import { MockLLMProvider } from '../llm/mock.js';
import { createApp } from './app.js';

const PASSWORD = 'a-long-test-password';

describe('quote API', () => {
  let db: DB;
  let server: Server;
  let base: string;
  let cookie: string;
  let quoteId: number;
  let quoteSessionId: string;

  before(async () => {
    db = await openDatabase(':memory:');
    const auth = new AdminAuth(db, { sessionHours: 1 });
    await auth.createAdmin('owner', PASSWORD);
    const engine = new SupportEngine(db, {
      sessionTtlMinutes: 120,
      llm: new MockLLMProvider(),
      model: 'mock',
      maxSteps: 6,
      maxHistory: 12,
      temperature: 0,
      tenantId: 'test',
    });
    const workflow = await engine.createService({
      name: 'Workflow Automation',
      description: '',
      category: 'workflow',
      status: 'available',
      availability_note: '',
    });
    await publishPriceTable(db, {
      serviceId: workflow.id,
      sourceFilename: 'workflow.csv',
      uploadedBy: null,
      items: [
        { item_code: 'WF-1', description: 'Discovery workshop', unit: 'day', unit_price_paise: 100_000 },
        { item_code: 'WF-2', description: 'Automation build', unit: 'project', unit_price_paise: 500_000 },
      ],
    });

    const app = createApp(engine, {
      auth,
      sessionHours: 1,
      cookieSecure: false,
      webhookSecret: 'webhook-secret-0123456789',
    });
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const res = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'owner', password: PASSWORD }),
    });
    cookie = /cosmiq_admin=[^;]+/.exec(res.headers.get('set-cookie') ?? '')?.[0] ?? '';
    assert.ok(cookie, 'login should set the session cookie');
  });

  after(async () => {
    server.closeAllConnections();
    server.close();
    await db.close();
  });

  it('requires an admin session for settings and quotes', async () => {
    assert.equal((await fetch(`${base}/api/settings`)).status, 401);
    assert.equal((await fetch(`${base}/api/settings/multipliers`, { method: 'PUT' })).status, 401);
    assert.equal((await fetch(`${base}/api/settings/terms`, { method: 'PUT' })).status, 401);
    assert.equal((await fetch(`${base}/api/settings`, { method: 'PUT' })).status, 401);
    assert.equal((await fetch(`${base}/api/quotes`)).status, 401);
  });

  it('returns the editable margin range, multipliers, and default terms', async () => {
    const res = await fetch(`${base}/api/settings`, { headers: { cookie } });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), {
      quoteMarginPercent: 30,
      minMarginPercent: 30,
      maxMarginPercent: 35,
      companySizeMultipliers: DEFAULT_COMPANY_SIZE_MULTIPLIERS,
      defaultTermsAndConditions: DEFAULT_TERMS_AND_CONDITIONS,
    });
  });

  it('saves an admin margin edit and rejects values outside the range', async () => {
    const saved = await fetch(`${base}/api/settings/quote-margin`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ marginPercent: 32.5 }),
    });
    assert.equal(saved.status, 200);
    const savedBody = (await saved.json()) as {
      quoteMarginPercent: number;
      companySizeMultipliers: Record<string, number>;
      defaultTermsAndConditions: string;
    };
    assert.equal(savedBody.quoteMarginPercent, 32.5);
    assert.deepEqual(savedBody.companySizeMultipliers, DEFAULT_COMPANY_SIZE_MULTIPLIERS);
    assert.equal(savedBody.defaultTermsAndConditions, DEFAULT_TERMS_AND_CONDITIONS);

    const rejected = await fetch(`${base}/api/settings/quote-margin`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ marginPercent: 36 }),
    });
    assert.equal(rejected.status, 400);

    const current = await fetch(`${base}/api/settings`, { headers: { cookie } });
    assert.equal(((await current.json()) as { quoteMarginPercent: number }).quoteMarginPercent, 32.5);
  });

  it('updates and validates company size multipliers with updated_by audit', async () => {
    const nextMultipliers = { '0-5': 1.0, '5-10': 1.6, '10-20': 2.2, '20+': 3.25 };
    const saved = await fetch(`${base}/api/settings/multipliers`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ companySizeMultipliers: nextMultipliers }),
    });
    assert.equal(saved.status, 200);
    const savedBody = (await saved.json()) as { companySizeMultipliers: Record<string, number> };
    assert.deepEqual(savedBody.companySizeMultipliers, nextMultipliers);

    const auditRow = await db.queryOne<{ updated_by: number | null }>(
      'SELECT updated_by FROM app_settings WHERE key = $1',
      [COMPANY_SIZE_MULTIPLIERS_KEY],
    );
    assert.equal(Number(auditRow?.updated_by), 1);

    for (const badPayload of [
      { companySizeMultipliers: { '0-5': 0, '5-10': 1.5, '10-20': 2.0, '20+': 3.0 } },
      { companySizeMultipliers: { '0-5': -1, '5-10': 1.5, '10-20': 2.0, '20+': 3.0 } },
      { companySizeMultipliers: { '0-5': '1.0', '5-10': 1.5, '10-20': 2.0, '20+': 3.0 } },
      { companySizeMultipliers: { '0-5': 1.2 } },
    ]) {
      const bad = await fetch(`${base}/api/settings/multipliers`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify(badPayload),
      });
      assert.equal(bad.status, 400);
    }

    const after = await (await fetch(`${base}/api/settings`, { headers: { cookie } })).json() as {
      companySizeMultipliers: Record<string, number>;
    };
    assert.deepEqual(after.companySizeMultipliers, nextMultipliers);
  });

  it('updates and clears default Terms & Conditions with updated_by audit', async () => {
    const customTerms = 'Custom Proposal Terms\n1. Valid 30 days.';
    const saved = await fetch(`${base}/api/settings/terms`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ defaultTermsAndConditions: customTerms }),
    });
    assert.equal(saved.status, 200);
    assert.equal(((await saved.json()) as { defaultTermsAndConditions: string }).defaultTermsAndConditions, customTerms);

    const auditRow = await db.queryOne<{ updated_by: number | null }>(
      'SELECT updated_by FROM app_settings WHERE key = $1',
      [DEFAULT_TERMS_KEY],
    );
    assert.equal(Number(auditRow?.updated_by), 1);

    // Clearing to "" must succeed and persist "" across GET /api/settings
    const cleared = await fetch(`${base}/api/settings/terms`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ defaultTermsAndConditions: '' }),
    });
    assert.equal(cleared.status, 200);
    assert.equal(((await cleared.json()) as { defaultTermsAndConditions: string }).defaultTermsAndConditions, '');

    const current = await (await fetch(`${base}/api/settings`, { headers: { cookie } })).json() as {
      defaultTermsAndConditions: string;
    };
    assert.equal(current.defaultTermsAndConditions, '');

    const nonString = await fetch(`${base}/api/settings/terms`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ defaultTermsAndConditions: 123 }),
    });
    assert.equal(nonString.status, 400);

    const missing = await fetch(`${base}/api/settings/terms`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({}),
    });
    assert.equal(missing.status, 400);
  });

  it('supports combined PUT /api/settings atomically and rejects empty or partially invalid payloads', async () => {
    const empty = await fetch(`${base}/api/settings`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({}),
    });
    assert.equal(empty.status, 400);

    // Mixed valid margin + invalid multiplier must fail atomically without updating margin (currently 32.5)
    const mixed = await fetch(`${base}/api/settings`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        quoteMarginPercent: 35,
        companySizeMultipliers: { '0-5': 1.0, '5-10': -2, '10-20': 2.0, '20+': 3.0 },
      }),
    });
    assert.equal(mixed.status, 400);
    const afterMixed = await (await fetch(`${base}/api/settings`, { headers: { cookie } })).json() as {
      quoteMarginPercent: number;
    };
    assert.equal(afterMixed.quoteMarginPercent, 32.5);

    const combined = await fetch(`${base}/api/settings`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        quoteMarginPercent: 34,
        companySizeMultipliers: DEFAULT_COMPANY_SIZE_MULTIPLIERS,
        defaultTermsAndConditions: DEFAULT_TERMS_AND_CONDITIONS,
      }),
    });
    assert.equal(combined.status, 200);
    const combinedBody = await combined.json() as {
      quoteMarginPercent: number;
      companySizeMultipliers: Record<string, number>;
      defaultTermsAndConditions: string;
    };
    assert.equal(combinedBody.quoteMarginPercent, 34);
    assert.deepEqual(combinedBody.companySizeMultipliers, DEFAULT_COMPANY_SIZE_MULTIPLIERS);
    assert.equal(combinedBody.defaultTermsAndConditions, DEFAULT_TERMS_AND_CONDITIONS);

    // Reset margin back to 32.5 for downstream quote tests in this file
    await fetch(`${base}/api/settings/quote-margin`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ marginPercent: 32.5 }),
    });
  });

  it('builds a quote when an intake completes and exposes it to admins', async () => {
    const sim = await fetch(`${base}/api/chat/simulate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        channel: 'telegram',
        externalUserId: 'quote-api-user',
        text: 'Company: API Quote Co; Size: 25 people; Tools: Slack; Service: Workflow Automation',
      }),
    });
    assert.equal(sim.status, 200);
    const simulated = await sim.json() as { intent: string; sessionId: string; data: { quoteId?: number } };
    assert.equal(simulated.intent, 'intake');
    assert.equal(typeof simulated.data.quoteId, 'number');
    quoteId = simulated.data.quoteId as number;
    quoteSessionId = simulated.sessionId;

    const list = await fetch(`${base}/api/quotes`, { headers: { cookie } });
    const quotes = ((await list.json()) as { quotes: Array<{ id: number; margin_percent: number }> }).quotes;
    assert.equal(quotes.length, 1);
    assert.equal(quotes[0].id, simulated.data.quoteId);
    assert.equal(quotes[0].margin_percent, 32.5);

    const detail = await fetch(`${base}/api/quotes/${simulated.data.quoteId}`, { headers: { cookie } });
    assert.equal(detail.status, 200);
    const body = await detail.json() as {
      quote: { total_paise: number; subtotal_paise: number };
      items: Array<{ item_code: string; quoted_unit_price_paise: number }>;
    };
    assert.equal(body.items[0].item_code, 'WF-2');
    assert.equal(body.items[0].quoted_unit_price_paise, 662_500);
    assert.equal(body.quote.subtotal_paise, 500_000);
    assert.equal(body.quote.total_paise, 662_500);

    const rebuild = await fetch(`${base}/api/quotes/build`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ sessionId: simulated.sessionId }),
    });
    assert.equal(rebuild.status, 201);
    assert.equal(((await rebuild.json()) as { quote: { id: number } }).quote.id, simulated.data.quoteId);
  });

  it('returns 404 for an unknown quote and 422 for an unknown session', async () => {
    assert.equal((await fetch(`${base}/api/quotes/999`, { headers: { cookie } })).status, 404);
    const missing = await fetch(`${base}/api/quotes/build`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ sessionId: 'no-such-session' }),
    });
    assert.equal(missing.status, 422);
  });

  it('queues the quote for approval and exposes the alert in the dashboard feed', async () => {
    const res = await fetch(`${base}/api/approvals`, { headers: { cookie } });
    assert.equal(res.status, 200);
    const body = await res.json() as {
      pending: Array<{ id: number; status: string; expires_at: string | null }>;
      counts: { pending: number; unread: number; windowHours: number };
      notifications: Array<{ kind: string; quote_id: number; read_at: string | null }>;
    };
    assert.equal(body.pending.length, 1);
    assert.equal(body.pending[0].id, quoteId);
    assert.equal(body.pending[0].status, 'pending_approval');
    assert.ok(body.pending[0].expires_at);
    assert.deepEqual(
      { pending: body.counts.pending, unread: body.counts.unread, windowHours: body.counts.windowHours },
      { pending: 1, unread: 2, windowHours: 6 },
    );
    assert.equal(body.notifications[0].kind, 'quote_approval');
    assert.equal(body.notifications[0].quote_id, quoteId);
    assert.equal(body.notifications[0].read_at, null);
    assert.equal(body.notifications[1].kind, 'lead_qualified');

    const readAll = await fetch(`${base}/api/notifications/read-all`, { method: 'POST', headers: { cookie } });
    assert.equal((await readAll.json() as { updated: number }).updated, 2);
    const after = await fetch(`${base}/api/approvals`, { headers: { cookie } });
    assert.equal((await after.json() as { counts: { unread: number } }).counts.unread, 0);
  });

  it('lets admins edit quantities and margin before approving, then delivers an itemized quote', async () => {
    const edited = await fetch(`${base}/api/quotes/${quoteId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ marginPercent: 35, items: [{ id: 1, quantity: 2 }] }),
    });
    assert.equal(edited.status, 200);
    const editedBody = await edited.json() as {
      quote: { margin_percent: number; subtotal_paise: number; total_paise: number };
      items: Array<{ item_code: string; quantity: number; admin_unit_price_paise: number; quoted_unit_price_paise: number }>;
    };
    assert.equal(editedBody.quote.margin_percent, 35);
    assert.equal(editedBody.quote.subtotal_paise, 1_000_000);
    assert.equal(editedBody.items[0].quantity, 2);
    assert.equal(editedBody.items[0].admin_unit_price_paise, 500_000);
    assert.equal(editedBody.items[0].quoted_unit_price_paise, 675_000);
    assert.equal(editedBody.quote.total_paise, 1_350_000);

    const approved = await fetch(`${base}/api/quotes/${quoteId}/approve`, {
      method: 'POST',
      headers: { cookie },
    });
    assert.equal(approved.status, 200);
    const approvedBody = await approved.json() as {
      quote: { status: string; total_paise: number };
      message: string;
      delivered: boolean;
    };
    assert.equal(approvedBody.quote.status, 'approved');
    assert.equal(approvedBody.quote.total_paise, 1_350_000);
    assert.equal(approvedBody.delivered, false);
    assert.match(approvedBody.message, /WF-2/);
    assert.match(approvedBody.message, /Total: ₹13,500\.00/);

    const again = await fetch(`${base}/api/quotes/${quoteId}/approve`, { method: 'POST', headers: { cookie } });
    assert.equal(again.status, 422);

    const after = await fetch(`${base}/api/approvals`, { headers: { cookie } });
    const afterBody = await after.json() as { pending: unknown[]; counts: { unread: number } };
    assert.equal(afterBody.pending.length, 0);
    assert.equal(afterBody.counts.unread, 0);
  });

  it('rejects a quote with a price-free handoff message and records the internal note', async () => {
    const sim = await fetch(`${base}/api/chat/simulate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        channel: 'telegram',
        externalUserId: 'quote-api-user-2',
        text: 'Company: Reject Co; Size: 8 people; Tools: Excel; Service: Workflow Automation',
      }),
    });
    const simulated = await sim.json() as { data: { quoteId?: number } };
    const secondId = simulated.data.quoteId as number;
    assert.equal(typeof secondId, 'number');

    const rejected = await fetch(`${base}/api/quotes/${secondId}/reject`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ note: 'Budget too small for this scope.' }),
    });
    assert.equal(rejected.status, 200);
    const body = await rejected.json() as {
      quote: { status: string; decision_note: string };
      message: string;
    };
    assert.equal(body.quote.status, 'rejected');
    assert.equal(body.quote.decision_note, 'Budget too small for this scope.');
    assert.equal(body.message.includes('₹'), false);
    assert.match(body.message, /specialist will follow up/i);

    const detail = await fetch(`${base}/api/quotes/${secondId}`, { headers: { cookie } });
    const detailBody = await detail.json() as { quote: { decision_note: string; status: string } };
    assert.equal(detailBody.quote.status, 'rejected');
    assert.equal(detailBody.quote.decision_note, 'Budget too small for this scope.');
  });

  it('creates an invoice without 30% margin, supports pending/paid status updates, and downloads a valid PDF', async () => {
    const res = await fetch(`${base}/api/proposals`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        clientName: 'Alpha Ventures Ltd',
        clientEmail: 'contact@alphaventures.com',
        companySize: '10-20',
        channel: 'website',
        status: 'pending',
        marginPercent: 30,
        termsAndConditions: '1. Standard 14-day validity.\n2. 50% advance payment.',
        notes: 'Includes expedited setup and WhatsApp automation.',
        items: [
          {
            description: 'WhatsApp Agent Services',
            quantity: 1,
            unit: 'instance',
            unitPricePaise: 5500000,
            lineTotalPaise: 5500000,
          },
          {
            description: 'Workflow Automation',
            quantity: 2,
            unit: 'workflow',
            unitPricePaise: 2500000,
            lineTotalPaise: 5000000,
          },
        ],
      }),
    });

    assert.equal(res.status, 201);
    const invoice = (await res.json()) as any;
    assert.ok(invoice.id);
    assert.ok(invoice.quote_number.startsWith('INV-'));
    assert.equal(invoice.client_name, 'Alpha Ventures Ltd');
    assert.equal(invoice.margin_percent, 0);
    assert.equal(invoice.margin_paise, 0);
    assert.equal(invoice.status, 'pending');
    assert.equal(invoice.total_paise, 10500000);

    const statusPatch: Response = await fetch(`${base}/api/quotes/${invoice.id}/status`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ status: 'paid' }),
    });
    assert.equal(statusPatch.status, 200);
    const paidInvoice = (await statusPatch.json()) as { status: string };
    assert.equal(paidInvoice.status, 'paid');

    // Test PDF download
    const pdfRes = await fetch(`${base}/api/quotes/${invoice.id}/pdf`, {
      headers: { cookie },
    });
    assert.equal(pdfRes.status, 200);
    assert.equal(pdfRes.headers.get('content-type'), 'application/pdf');
    const pdfBuffer = Buffer.from(await pdfRes.arrayBuffer());
    assert.ok(pdfBuffer.length > 1000);
    assert.equal(pdfBuffer.subarray(0, 5).toString('ascii'), '%PDF-');
  });

  it('auto-detects lead work email across website leads and chat messages', async () => {
    const webLeadRes = await fetch(`${base}/api/leads`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        company_name: 'BioNova Research',
        contact_person: 'Meera Nair',
        email: 'meera@bionova.io',
        phone: '+919988776655',
        service_name: 'Workflow Automation',
      }),
    });
    assert.equal(webLeadRes.status, 201);

    const chatSim = await fetch(`${base}/api/chat/simulate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        channel: 'whatsapp',
        externalUserId: '917766554433',
        text: 'Company: Delta Systems; Size: 12; Tools: Notion; Service: Workflow Automation; my email is team@deltasystems.in',
      }),
    });
    assert.equal(chatSim.status, 200);

    const intakesRes = await fetch(`${base}/api/intakes`, { headers: { cookie } });
    assert.equal(intakesRes.status, 200);
    const intakes = (await intakesRes.json()) as Array<{
      company_name: string;
      email?: string;
      contact_person?: string;
    }>;

    const webIntake = intakes.find((i) => i.company_name === 'BioNova Research');
    assert.ok(webIntake);
    assert.equal(webIntake.email, 'meera@bionova.io');
    assert.equal(webIntake.contact_person, 'Meera Nair');

    const waIntake = intakes.find((i) => i.company_name === 'Delta Systems');
    assert.ok(waIntake);
    assert.equal(waIntake.email, 'team@deltasystems.in');
  });

  it('manages proposal settings, standalone contract proposals, status transitions, and inline/download PDFs', async () => {
    const defaultSettingsRes = await fetch(`${base}/api/proposal-settings`, { headers: { cookie } });
    assert.equal(defaultSettingsRes.status, 200);
    const defaultSettings = (await defaultSettingsRes.json()) as {
      ourCompanyName: string;
      defaultDataPrivacy: string;
    };
    assert.equal(defaultSettings.ourCompanyName, 'Cosmiq OS');
    assert.ok(defaultSettings.defaultDataPrivacy.length > 20);

    const sampleSig =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

    const saveSettingsRes = await fetch(`${base}/api/proposal-settings`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        signerName: 'Rinshid VP',
        signerDesignation: 'Co-Founder',
        signerSignatureData: sampleSig,
        defaultDataPrivacy: 'Custom strict NDA and data isolation policy.',
      }),
    });
    assert.equal(saveSettingsRes.status, 200);
    const savedSettings = (await saveSettingsRes.json()) as {
      signerName: string;
      defaultDataPrivacy: string;
      signerSignatureData: string;
    };
    assert.equal(savedSettings.signerName, 'Rinshid VP');
    assert.equal(savedSettings.signerSignatureData, sampleSig);
    assert.equal(savedSettings.defaultDataPrivacy, 'Custom strict NDA and data isolation policy.');

    const createRes = await fetch(`${base}/api/contract-proposals`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        clientCompany: 'FQLab and Research Centre Pvt Ltd',
        clientName: 'Dr. Anand',
        clientEmail: 'anand@fqlabs.in',
        scopeOfProject: 'Build automation platform for quotations.',
        phasesAndTimeline: '60 days build + 4 week pilot.',
        paymentSchedules: 'Rs 15,000 phase 1; Rs 15,000 phase 2.',
        dataPrivacy: savedSettings.defaultDataPrivacy,
        includeSigning: true,
        signerName: savedSettings.signerName,
        signerSignatureData: savedSettings.signerSignatureData,
        status: 'pending',
      }),
    });
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()) as { id: number; proposal_number: string; status: string };
    assert.ok(created.proposal_number.startsWith('PROP-'));
    assert.equal(created.status, 'pending');

    const listRes = await fetch(`${base}/api/contract-proposals`, { headers: { cookie } });
    assert.equal(listRes.status, 200);
    const listBody = (await listRes.json()) as { proposals: Array<{ id: number; client_company: string }> };
    assert.ok(listBody.proposals.some((p) => p.id === created.id && p.client_company === 'FQLab and Research Centre Pvt Ltd'));

    for (const nextStatus of ['sent', 'accepted', 'rejected'] as const) {
      const patchRes: Response = await fetch(`${base}/api/contract-proposals/${created.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({ status: nextStatus }),
      });
      assert.equal(patchRes.status, 200);
      assert.equal(((await patchRes.json()) as { status: string }).status, nextStatus);
    }

    const viewPdf = await fetch(`${base}/api/contract-proposals/${created.id}/pdf`, { headers: { cookie } });
    assert.equal(viewPdf.status, 200);
    assert.match(viewPdf.headers.get('content-disposition') ?? '', /^inline;/);
    const viewBuf = Buffer.from(await viewPdf.arrayBuffer());
    assert.equal(viewBuf.subarray(0, 5).toString('ascii'), '%PDF-');

    const dlPdf = await fetch(`${base}/api/contract-proposals/${created.id}/pdf?download=1`, { headers: { cookie } });
    assert.equal(dlPdf.status, 200);
    assert.match(dlPdf.headers.get('content-disposition') ?? '', /^attachment;/);
  });

  it('generates AI proposal drafts and persists custom sections and tables', async () => {
    const generateRes = await fetch(`${base}/api/contract-proposals/generate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        brief: 'Create a proposal for an AI support agent covering phases and payments.',
        clientCompany: 'Acme AI Pvt Ltd',
        serviceName: 'WhatsApp Agent Services',
      }),
    });
    assert.equal(generateRes.status, 200);
    const draft = (await generateRes.json()) as {
      scopeOfProject: string;
      phasesTable: unknown[];
      paymentsTable: unknown[];
      customSections: unknown[];
    };
    assert.ok(draft.scopeOfProject.length > 0);
    assert.ok(Array.isArray(draft.phasesTable));
    assert.ok(Array.isArray(draft.paymentsTable));
    assert.ok(Array.isArray(draft.customSections));

    const createRes = await fetch(`${base}/api/contract-proposals`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        clientCompany: 'Acme AI Pvt Ltd',
        customSections: [{ heading: 'Assumptions', content: 'Access within one week.' }],
        phasesTable: [{ phase: 'Discovery', activities: 'Workshops', timeline: 'Week 1' }],
        paymentsTable: [{ milestone: 'Kick-off', trigger: 'Signature', amount: 'As agreed', due: 'Day 1' }],
      }),
    });
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()) as { id: number };

    const getRes = await fetch(`${base}/api/contract-proposals/${created.id}`, { headers: { cookie } });
    assert.equal(getRes.status, 200);
    const stored = (await getRes.json()) as {
      custom_sections: Array<{ heading: string; content: string }>;
      section_tables: { phases?: unknown[]; payments?: unknown[] };
    };
    assert.deepEqual(stored.custom_sections, [{ heading: 'Assumptions', content: 'Access within one week.' }]);
    assert.equal(stored.section_tables.phases?.length, 1);
    assert.equal(stored.section_tables.payments?.length, 1);
  });
});

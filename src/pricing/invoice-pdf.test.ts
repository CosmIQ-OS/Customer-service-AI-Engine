import assert from 'node:assert/strict';
import test from 'node:test';
import { inflateSync } from 'node:zlib';
import { openDatabase } from '../db/database.js';
import * as quotes from '../db/repositories/quotes.js';
import { decodeInvoiceLogo, DEFAULT_INVOICE_BRAND, InvalidInvoiceLogo } from './invoice-brand.js';
import { generateProposalPdf } from './proposal-pdf.js';

const logoData = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

test('branded invoice PDF renders the official logo treatment and issuer snapshot', async () => {
  const pdf = await generateProposalPdf({
    quoteNumber: 'INV-2026-0001', date: '2026-12-26', status: 'pending',
    clientName: 'Example Customer', clientEmail: 'billing@example.test',
    items: [{ description: 'Verified service', quantity: 2, unit: 'unit', unitPricePaise: 15000, lineTotalPaise: 30000 }],
    subtotalPaise: 30000, totalPaise: 30000,
  });
  assert.equal(pdf.subarray(0, 5).toString('ascii'), '%PDF-');
  const source = pdf.toString('latin1');
  assert.equal(source.match(/\/Type \/Page\b/g)?.length, 1);
  const content = /stream\n([\s\S]*?)\nendstream/.exec(source);
  assert.ok(content);
  const commands = inflateSync(Buffer.from(content[1], 'latin1')).toString();
  assert.match(commands, /34\.53 58 m\n100 20\.2 l/);
  // PDFKit splits text runs at kerning adjustments.
  const text = Array.from(commands.matchAll(/<([\da-f]+)>/gi), ([, hex]) => Buffer.from(hex, 'hex').toString('latin1')).join('');
  assert.match(text, /support@cosmiqos\.com/);
  assert.match(text, /Automation where required\. Humans where it matters\./);
});

test('invoice logos reject malformed, truncated, corrupt and mislabeled files', async () => {
  for (const invalid of [
    'data:image/png;base64,bm90YW5pbWFnZQ==', 'data:image/jpeg;base64,/9j/2Q==',
    logoData.replace('png', 'jpeg'), logoData.slice(0, -8), logoData.replace('mNk', 'mNq'), `${logoData}=`,
  ]) assert.throws(() => decodeInvoiceLogo(invalid), InvalidInvoiceLogo);
  const pdf = await generateProposalPdf({
    quoteNumber: 'INV-2026-0003', date: '2026-12-26', clientName: 'Example',
    issuer: { name: 'Example Issuer', details: '', email: 'issuer@example.test', logoData },
    items: [{ description: 'Work', quantity: 1, unitPricePaise: 100, lineTotalPaise: 100 }],
    subtotalPaise: 100, totalPaise: 100,
  });
  assert.match(pdf.toString('latin1'), /\/Subtype \/Image/);
  assert.match(pdf.toString('latin1'), /\/Author \d+ 0 R/);
  assert.match(pdf.toString('latin1'), /Example Issuer/);
});

test('invoice PDF paginates long line items and notes without overflowing pages', async () => {
  const items = Array.from({ length: 65 }, (_, index) => ({
    description: `Service ${index + 1}: ${'Detailed deliverable description '.repeat(3)}`,
    quantity: 1, unit: 'project', unitPricePaise: 10000, lineTotalPaise: 10000,
  }));
  const pdf = await generateProposalPdf({
    quoteNumber: 'INV-2026-0002', date: '2026-12-26', clientName: 'Example Customer',
    items, subtotalPaise: 650000, totalPaise: 650000,
    notes: 'Operational notes.\n'.repeat(300),
    termsAndConditions: 'Terms for this invoice. '.repeat(1000),
  });
  const source = pdf.toString('latin1');
  assert.equal(source.slice(0, 5), '%PDF-');
  const pageCount = Number(/\/Count (\d+)/.exec(source)?.[1] ?? 0);
  assert.ok(pageCount >= 4, `expected several pages, got ${pageCount}`);
  assert.match(source, /\/Type \/Page\b/);
});

test('invoices snapshot branding, calculate amounts, and isolate payment changes from quotes', async (t) => {
  const db = await openDatabase(':memory:');
  t.after(() => db.close());
  const defaults = await quotes.getInvoiceBranding(db);
  assert.deepEqual(defaults, { ...DEFAULT_INVOICE_BRAND, logoData: '' });
  const custom = { ...defaults, name: 'Example Issuer', logoData };
  await quotes.setInvoiceBranding(db, custom, null);
  await assert.rejects(quotes.setInvoiceBranding(db, { ...defaults, logoData: 'invalid' }, null), InvalidInvoiceLogo);
  const item = { description: 'Example', unitPricePaise: 100, quantity: 1.005, lineTotalPaise: 999 };
  const input = { clientName: 'Example Customer', items: [item] };
  const invoice = await quotes.createProposal(db, input);
  assert.equal(invoice.total_paise, 101);
  assert.equal((await quotes.listQuoteItems(db, invoice.id))[0].line_total_paise, 101);
  await quotes.setInvoiceBranding(db, defaults, null);
  const snapshot = await quotes.getQuote(db, invoice.id);
  assert.equal(snapshot?.issuer_name, custom.name);
  assert.equal(snapshot?.issuer_logo_data, logoData);
  const other = await quotes.createProposal(db, input);
  await db.query("UPDATE quotes SET quote_number = 'Q-2026-0001' WHERE id = $1", [other.id]);
  assert.equal(await quotes.updateInvoiceStatus(db, other.id, 'paid'), undefined);
  assert.equal((await quotes.updateInvoiceStatus(db, invoice.id, 'paid'))?.status, 'paid');
  assert.equal((await quotes.updateInvoiceStatus(db, invoice.id, 'pending'))?.status, 'pending');
  assert.deepEqual((await quotes.listQuotes(db, 1, true)).map((row) => row.id), [invoice.id]);
  const all = await quotes.listQuotes(db);
  assert.equal(all.length, 2);
  assert.ok(all.every((row) => !('issuer_logo_data' in row)));
  const large = { ...item, unitPricePaise: 1_000_000_000_000, quantity: 100 };
  await assert.rejects(quotes.createProposal(db, { ...input, items: [{ ...large, quantity: 100_000 }] }), /line total/);
  await assert.rejects(quotes.createProposal(db, { ...input, items: Array(100).fill(large) }), /Invoice total/);
  assert.equal((await quotes.listQuotes(db)).length, 2);
});

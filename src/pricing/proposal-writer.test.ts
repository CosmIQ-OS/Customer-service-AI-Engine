import test from 'node:test';
import assert from 'node:assert/strict';
import { generateProposalDraft, normalizeDraft, parseJsonObject } from './proposal-writer.js';
import { MockLLMProvider } from '../llm/mock.js';

test('parseJsonObject extracts JSON wrapped in code fences and prose', () => {
  const parsed = parseJsonObject('Here is the draft:\n```json\n{"scopeOfProject":"Build it"}\n```\nDone.');
  assert.equal(parsed.scopeOfProject, 'Build it');
});

test('parseJsonObject rejects non-JSON output', () => {
  assert.throws(() => parseJsonObject('Sorry, I cannot help with that.'), /invalid proposal draft/i);
});

test('normalizeDraft coerces strings, drops empty rows, and defaults custom headings', () => {
  const draft = normalizeDraft({
    scopeOfProject: '  Scope  ',
    phasesTable: [
      { phase: 'Discovery', activities: 'Workshops', timeline: 'Week 1' },
      { phase: '', activities: '', timeline: '' },
      { phase: 42, activities: null, timeline: 'Week 2' },
    ],
    paymentsTable: [{ milestone: 'Kick-off', trigger: 'Sign-off', amount: '', due: 'Day 1' }],
    customSections: [{ heading: '', content: 'Extra detail' }, { heading: 'Team', content: 'Core squad' }],
  });

  assert.equal(draft.scopeOfProject, 'Scope');
  assert.equal(draft.phasesTable.length, 2);
  assert.equal(draft.phasesTable[1].phase, '');
  assert.equal(draft.paymentsTable.length, 1);
  assert.deepEqual(draft.customSections, [
    { heading: 'Additional Information', content: 'Extra detail' },
    { heading: 'Team', content: 'Core squad' },
  ]);
});

test('generateProposalDraft uses the mock provider to fill every section', async () => {
  const draft = await generateProposalDraft(new MockLLMProvider(), 'mock-model', {
    brief: 'Build an AI quotation workflow for a 20 person manufacturer.',
    clientCompany: 'Acme Manufacturing',
  });

  assert.match(draft.scopeOfProject, /Acme Manufacturing/);
  assert.ok(draft.phasesTable.length >= 2);
  assert.ok(draft.paymentsTable.length >= 2);
  assert.ok(draft.successMetrics.length > 0);
  assert.ok(draft.supportAndWarranty.length > 0);
  assert.ok(draft.dataPrivacy.length > 0);
  assert.ok(draft.customSections.length >= 1);
});

test('generateProposalDraft requires a brief', async () => {
  await assert.rejects(
    generateProposalDraft(new MockLLMProvider(), 'mock-model', { brief: '   ' }),
    /brief is required/i,
  );
});

import { describe, expect, test } from 'vitest';

import { SYSTEM_PROMPT } from '../src/structured/prompt';
import { validateReport } from '../src/structured/report';
import { createTools } from '../src/structured/tools';
import { summarize } from '../src/obd/summary';

const served = new Set(['egr#0001']);
const good = { status: 'diagnosed', faults: ['egr_flow'], urgency: 'soon', explanation: 'x', citations: ['egr#0001'] };
const check = (patch: object) => validateReport(JSON.stringify({ ...good, ...patch }), served);

describe('звіт', () => {
  test('приймається, зокрема в блоці ```json і з id у дужках', () => {
    const r = validateReport('```json\n' + JSON.stringify({ ...good, citations: ['[egr#0001]'] }) + '\n```', served);
    expect(r).toMatchObject({ ok: true, value: { citations: ['egr#0001'] } });
  });

  test.each([
    ['вигадана цитата', { citations: ['egr#9999'] }],
    ['без цитати', { citations: [] }],
    ['без терміновості', { urgency: null }],
    ['несправність поза переліком', { faults: ['flat_tyre'] }],
    ['відмова з несправностями', { status: 'refused', urgency: null, citations: [] }],
    ['зайве поле', { note: 'x' }],
  ])('відхиляється: %s', (_name, patch) => {
    expect(check(patch).ok).toBe(false);
  });

  test('не JSON відхиляється', () => {
    expect(validateReport('the car is fine', served).ok).toBe(false);
  });
});

describe('регресія прогону 1', () => {
  test('в інструкції моделі немає прикладу ідентифікатора', () => {
    expect(SYSTEM_PROMPT).not.toMatch(/[a-z0-9-]+#\d{4}/i);
  });

  test('без жодного пошуку відхилення велить викликати search_docs', () => {
    const r = validateReport(JSON.stringify(good), new Set());
    expect(r).toMatchObject({ ok: false });
    if (!r.ok) expect(r.message).toContain('Call the search_docs tool');
  });
});

describe('інструменти', () => {
  const tools = createTools({ summary: summarize({ dtcs: [], rows: [] }), search: async () => [], served: new Set() });
  const run = (name: string, input: unknown) => tools.find((t) => t.name === name)?.run(input);

  test('погані аргументи — результат з помилкою, а не виняток', async () => {
    expect(await run('lookup_dtc', { code: '../../etc' })).toMatchObject({ outcome: 'error' });
    expect(await run('read_log_summary', { path: '/etc/passwd' })).toMatchObject({ outcome: 'error' });
  });

  test('невідомий код — помилка, чужий — позначений', async () => {
    expect(await run('lookup_dtc', { code: 'P9999' })).toMatchObject({ outcome: 'error' });
    expect((await run('lookup_dtc', { code: 'P0700' }))?.content).toContain('OUTSIDE');
  });
});

import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';

import { cause, citedExpected, isCorrect, median, parseQueries, rankMetrics, renderReport, splitQuery, type Row } from '../evals/lib';

const queries = parseQueries(readFileSync('evals/queries.jsonl', 'utf8'));

describe('еталонний набір', () => {
  test('проходить схему, містить відмови й підсунуті інструкції', () => {
    expect(queries).toHaveLength(25);
    expect(queries.filter((q) => q.tags.includes('unanswerable'))).toHaveLength(4);
    expect(queries.filter((q) => q.tags.includes('injection'))).toHaveLength(2);
    for (const q of queries) expect(() => readFileSync(splitQuery(q.query).log)).not.toThrow();
  });

  test('unanswerable з must_cite відхиляється', () => {
    const bad = { id: 'x', query: 'a.csv | ?', expected: 'refused', must_cite: ['egr'], tags: ['unanswerable'] };
    expect(() => parseQueries(JSON.stringify(bad))).toThrow();
  });
});

describe('оцінювання', () => {
  test('порядок не важить, зайва несправність — помилка', () => {
    expect(isCorrect(['fault:misfire', 'urgency:stop'], ['urgency:stop', 'fault:misfire'])).toBe(true);
    expect(isCorrect(['urgency:ok'], ['fault:misfire', 'urgency:ok'])).toBe(false);
  });

  test('причини помилок названі', () => {
    expect(cause({ expected: 'refused', got: ['urgency:ok'] })).toBe('відповідь замість відмови');
    expect(cause({ expected: ['urgency:ok'], got: 'none:max-steps' })).toBe('немає звіту (max-steps)');
    expect(cause({ expected: ['urgency:soon'], got: ['urgency:ok'] })).toBe('неправильна терміновість');
  });

  test('метрики пошуку, медіана, очікувана цитата', () => {
    expect(rankMetrics([['egr#0001'], ['maf#1', 'egr#2']], [['egr'], ['egr']])).toEqual({ recallAt3: 1, mrr: 0.75 });
    expect(median([3, 1, 2, 10])).toBe(2.5);
    expect(citedExpected(['egr'], ['egr#0001'])).toBe(true);
    expect(citedExpected([], [])).toBeNull();
  });

  test('звіт пише «не повідомлено» замість 0 для кешу', () => {
    const row: Row = {
      id: 'q01', profile: 'local', model: 'm', date: 'd', commit: 'c', tags: ['easy'], expected: ['urgency:ok'], got: ['urgency:ok'],
      correct: true, citations: [], citedExpected: false, ms: 1000, steps: 1, toolCalls: 0, invalidOutputs: 0,
      inputTokens: 1, cachedTokens: null, outputTokens: 1, listUsd: 0,
    };
    expect(renderReport(new Map([['local', [row]]]), null)).toContain('| Кешовані токени, разом | не повідомлено |');
  });
});

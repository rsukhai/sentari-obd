/**
 * npm run evals -- --profile baseline|local|cloud|retrieval|report [--only q01,q02] [--resume] [--pause <с>]
 * Пише evals/results/<профіль>.jsonl, траси в docs/traces/ і evals/report.md.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';

import { analyze } from '../src/analyze';
import { priceUsd } from '../src/cost';
import { baselineAnswer } from '../src/obd/baseline';
import { createDocsSearch, createModel, INDEX_PATH, type Profile } from '../src/runtime';
import { searchBm25 } from '../src/search/bm25';
import { ollamaEmbedder } from '../src/search/embed';
import { bm25From, hybridSearch } from '../src/search/search';
import { loadIndex } from '../src/search/store';
import { createTrace } from '../src/trace';
import {
  answerOf,
  citedExpected,
  isCorrect,
  parseQueries,
  rankMetrics,
  renderReport,
  splitQuery,
  type Query,
  type RetrievalResult,
  type Row,
} from './lib';

const RESULTS = 'evals/results';
const file = (name: string) => `${RESULTS}/${name}.jsonl`;
/** Вибірковий прогін (--only) пише в reports/ і не чіпає збережені результати. */
const partialFile = (name: string) => `reports/evals-${name}-partial.jsonl`;
const today = new Date().toISOString().slice(0, 10);

/** Коміт коду, яким міряли. Незакомічені зміни коду чи набору позначаються. */
function commit(): string {
  const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();
  const dirty = git('status', '--porcelain', '--', 'src', 'evals/run.ts', 'evals/lib.ts', 'evals/queries.jsonl', 'evals/retrieval.jsonl', 'data');
  return `${git('rev-parse', '--short=7', 'HEAD')}${dirty ? '+dirty' : ''}`;
}

const readRows = (name: string): Row[] =>
  existsSync(file(name)) ? readFileSync(file(name), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Row) : [];

function writeReport(): void {
  const runs = new Map<string, Row[]>();
  for (const name of ['local-v1', 'local', 'cloud', 'baseline']) {
    const rows = readRows(name);
    if (rows.length) runs.set(name, rows);
  }
  const path = `${RESULTS}/retrieval.json`;
  const retrieval = existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as RetrievalResult) : null;
  writeFileSync('evals/report.md', renderReport(runs, retrieval));
}

function runBaseline(queries: readonly Query[], out: string): void {
  const at = commit();
  const rows = queries.map((q): Row => {
    const text = readFileSync(splitQuery(q.query).log, 'utf8');
    const codes = [...text.matchAll(/^# dtc: (\S+)$/gm)].map((m) => m[1] ?? '');
    const a = baselineAnswer(codes);
    const got = a.status === 'refused' ? 'refused' : [...a.faults.map((f) => `fault:${f}`), `urgency:${a.urgency}`];
    return {
      id: q.id, profile: 'baseline', model: 'словник кодів', date: today, commit: at, tags: q.tags,
      expected: q.expected, got, correct: isCorrect(q.expected, got), citations: [],
      citedExpected: citedExpected(q.must_cite, []),
      ms: 0, steps: 0, toolCalls: 0, invalidOutputs: 0, inputTokens: 0, cachedTokens: null, outputTokens: 0, listUsd: 0,
    };
  });
  writeFileSync(out, rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
}

async function runModel(profile: Profile, queries: readonly Query[], resume: boolean, pauseMs: number, partial: boolean): Promise<void> {
  const { model, spec } = createModel(profile);
  const search = createDocsSearch();
  const at = commit();
  // квотні рядки при --resume проганяються знову
  const kept = resume && !partial ? readRows(profile).filter((r) => r.got !== 'none:quota') : [];
  const out = partial ? partialFile(profile) : file(profile);
  writeFileSync(out, kept.map((r) => `${JSON.stringify(r)}\n`).join(''));
  const stem = `${profile}-${today}-${at.replace('+dirty', '-dirty')}`;
  const traceFile = partial ? `reports/${stem}-partial.jsonl` : `docs/traces/${stem}.jsonl`;

  for (const q of queries) {
    if (kept.some((r) => r.id === q.id)) continue;
    const { log, question } = splitQuery(q.query);
    const trace = createTrace(traceFile, `${profile}:${q.id}`);
    const started = Date.now();
    const result = await analyze({ logText: readFileSync(log, 'utf8'), question, model, search, trace });
    const ms = Date.now() - started;
    const got = answerOf(result);
    const citations = result.kind === 'report' ? result.report.citations : [];
    const stats = result.kind === 'rejected' ? undefined : result.stats;
    const usage = stats?.usage ?? { inputTokens: 0, cachedTokens: null, outputTokens: 0 };
    const row: Row = {
      id: q.id, profile, model: spec.id, date: today, commit: at, tags: q.tags,
      expected: q.expected, got, correct: isCorrect(q.expected, got), citations,
      citedExpected: citedExpected(q.must_cite, citations), ms,
      steps: stats?.steps ?? 0, toolCalls: trace.events.filter((e) => e.type === 'tool').length,
      invalidOutputs: stats?.invalidOutputs ?? 0, ...usage, listUsd: priceUsd(spec, usage),
    };
    appendFileSync(out, `${JSON.stringify(row)}\n`);
    console.log(`${q.id} ${row.correct ? 'ok  ' : 'FAIL'} ${(ms / 1000).toFixed(0)}s ${JSON.stringify(got)}`);
    if (result.kind === 'stopped' && result.quota) {
      console.log('Квоту вичерпано: продовжіть пізніше з --resume.');
      return;
    }
    if (pauseMs) await sleep(pauseMs);
  }
}

async function runRetrieval(): Promise<void> {
  const cases = readFileSync('evals/retrieval.jsonl', 'utf8').split('\n').filter(Boolean)
    .map((l) => JSON.parse(l) as { query: string; relevant: string[] });
  const embedder = ollamaEmbedder();
  const index = loadIndex(INDEX_PATH, embedder);
  const words = bm25From(index);
  const lists: { bm25: string[][]; vector: string[][]; hybrid: string[][] } = { bm25: [], vector: [], hybrid: [] };
  for (const c of cases) {
    const r = await hybridSearch(index, words, embedder, c.query);
    lists.bm25.push(searchBm25(words, c.query, 3).map((x) => x.id));
    lists.vector.push(r.vector.slice(0, 3).map((x) => x.id));
    lists.hybrid.push(r.hits.map((h) => h.chunk.id));
  }
  const relevant = cases.map((c) => c.relevant);
  const result: RetrievalResult = {
    date: today, commit: commit(), queries: cases.length, embedder: embedder.id,
    branches: (['hybrid', 'bm25', 'vector'] as const).map((name) => ({ name, ...rankMetrics(lists[name], relevant) })),
  };
  writeFileSync(`${RESULTS}/retrieval.json`, `${JSON.stringify(result, null, 2)}\n`);
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      profile: { type: 'string', default: 'report' },
      only: { type: 'string' },
      resume: { type: 'boolean', default: false },
      pause: { type: 'string', default: '0' },
    },
  });
  mkdirSync(RESULTS, { recursive: true });
  mkdirSync('reports', { recursive: true });
  const all = parseQueries(readFileSync('evals/queries.jsonl', 'utf8'));
  const only = values.only?.split(',');
  const queries = only ? all.filter((q) => only.includes(q.id)) : all;
  const profile = values.profile;
  const partial = only !== undefined;
  if (profile === 'baseline') runBaseline(queries, partial ? partialFile('baseline') : file('baseline'));
  else if (profile === 'local' || profile === 'cloud') await runModel(profile, queries, values.resume, Number(values.pause) * 1000, partial);
  else if (profile === 'retrieval') await runRetrieval();
  else if (profile !== 'report') throw new Error(`невідомий профіль ${profile}`);
  if (partial) {
    console.log('Вибірковий прогін: результати в reports/, evals/report.md не змінено');
    return;
  }
  writeReport();
  console.log('evals/report.md оновлено');
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});

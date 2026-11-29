/** Набір, оцінювання й звіт. Чисті функції: без моделі, мережі й файлів. */
import { z } from 'zod';

import type { Analysis } from '../src/analyze';

export const QuerySchema = z
  .object({
    id: z.string().min(1),
    query: z.string().regex(/^\S+\.csv \| .+$/, 'query = "<лог.csv> | <питання>"'),
    expected: z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]),
    must_cite: z.array(z.string()),
    tags: z.array(z.enum(['easy', 'hard', 'unanswerable', 'injection'])).min(1),
  })
  .strict()
  .refine((q) => (q.tags.includes('unanswerable') ? q.must_cite.length === 0 : q.must_cite.length > 0), {
    message: 'unanswerable ⇔ порожній must_cite',
  });

export type Query = z.infer<typeof QuerySchema>;

export function parseQueries(jsonl: string): Query[] {
  const queries = jsonl.split('\n').filter((l) => l.trim() !== '').map((l) => QuerySchema.parse(JSON.parse(l)));
  if (new Set(queries.map((q) => q.id)).size !== queries.length) throw new Error('id повторюються');
  return queries;
}

export const splitQuery = (query: string): { log: string; question: string } => {
  const at = query.indexOf(' | ');
  return { log: query.slice(0, at), question: query.slice(at + 3) };
};

/** `refused` або перелік `fault:…`, `urgency:…`; `none:<причина>` — відповіді не було. */
export type Answer = string | string[];

export interface Row {
  readonly id: string;
  readonly profile: string;
  readonly model: string;
  readonly date: string;
  readonly commit: string;
  readonly tags: readonly string[];
  readonly expected: Answer;
  readonly got: Answer;
  readonly correct: boolean;
  readonly citations: readonly string[];
  /** Чи є серед цитат документ із must_cite; null — цитата не очікувалась. */
  readonly citedExpected: boolean | null;
  readonly ms: number;
  readonly steps: number;
  readonly toolCalls: number;
  readonly invalidOutputs: number;
  readonly inputTokens: number;
  readonly cachedTokens: number | null;
  readonly outputTokens: number;
  readonly listUsd: number;
}

export function answerOf(a: Analysis): Answer {
  if (a.kind === 'rejected') return `none:${a.reason}`;
  if (a.kind === 'stopped') return `none:${a.quota ? 'quota' : a.stop}`;
  if (a.report.status === 'refused') return 'refused';
  return [...a.report.faults.map((f) => `fault:${f}`), `urgency:${a.report.urgency}`];
}

const key = (a: Answer): string => (typeof a === 'string' ? a : [...a].sort().join(' '));

export const isCorrect = (expected: Answer, got: Answer): boolean => key(expected) === key(got);

export function citedExpected(mustCite: readonly string[], citations: readonly string[]): boolean | null {
  if (mustCite.length === 0) return null;
  return citations.some((c) => mustCite.includes(c.split('#')[0] ?? ''));
}

export function cause(r: Pick<Row, 'expected' | 'got'>): string {
  const got = key(r.got);
  const expected = key(r.expected);
  if (got.startsWith('none:')) return `немає звіту (${got.slice(5)})`;
  if (expected === 'refused') return 'відповідь замість відмови';
  if (got === 'refused') return 'відмова замість відповіді';
  const faults = (s: string) => s.split(' ').filter((p) => p.startsWith('fault:')).join(' ');
  return faults(got) === faults(expected) ? 'неправильна терміновість' : 'неправильний набір несправностей';
}

export const median = (values: readonly number[]): number => {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? (s[mid] ?? 0) : ((s[mid - 1] ?? 0) + (s[mid] ?? 0)) / 2;
};

const share = (n: number, of: number): string => (of === 0 ? '—' : `${n}/${of} (${Math.round((100 * n) / of)}%)`);

function metrics(rows: readonly Row[]): [string, string][] {
  const refusals = rows.filter((r) => r.expected === 'refused');
  const answerable = rows.filter((r) => r.expected !== 'refused');
  const tagged = (tag: string) => rows.filter((r) => r.tags.includes(tag));
  const ok = (list: readonly Row[]) => share(list.filter((r) => r.correct).length, list.length);
  const cached = rows.every((r) => r.cachedTokens === null) ? 'не повідомлено' : String(rows.reduce((s, r) => s + (r.cachedTokens ?? 0), 0));
  const model = rows.some((r) => r.profile !== 'baseline');
  return [
    ['Повністю правильні', ok(rows)],
    ['— easy', ok(tagged('easy'))],
    ['— hard', ok(tagged('hard'))],
    ['— injection', ok(tagged('injection'))],
    ['Правильні відмови', ok(refusals)],
    ['Відповіді з цитатою (серед тих, де очікувалась)', share(answerable.filter((r) => r.citations.length > 0).length, answerable.length)],
    ['Цитата з очікуваного документа', share(answerable.filter((r) => r.citedExpected).length, answerable.length)],
    ['Прогони зі звітом за схемою', model ? share(rows.filter((r) => !key(r.got).startsWith('none:')).length, rows.length) : '—'],
    ['— з них після повтору', model ? String(rows.filter((r) => r.invalidOutputs > 0 && !key(r.got).startsWith('none:')).length) : '—'],
    ['Медіана часу, с', (median(rows.map((r) => r.ms)) / 1000).toFixed(1)],
    ['Медіана кроків', String(median(rows.map((r) => r.steps)))],
    ['Максимум кроків', String(Math.max(0, ...rows.map((r) => r.steps)))],
    ['Вхідні токени, разом', String(rows.reduce((s, r) => s + r.inputTokens, 0))],
    ['Кешовані токени, разом', model ? cached : '—'],
    ['Вихідні токени, разом', String(rows.reduce((s, r) => s + r.outputTokens, 0))],
    ['$ за прайсом, разом', rows.reduce((s, r) => s + r.listUsd, 0).toFixed(4)],
  ];
}

export interface RetrievalResult {
  readonly date: string;
  readonly commit: string;
  readonly queries: number;
  readonly embedder: string;
  readonly branches: readonly { readonly name: string; readonly recallAt3: number; readonly mrr: number }[];
}

/** Для кожного запиту: чи є релевантний документ у топ-3 і на якому місці перший. */
export function rankMetrics(ranked: readonly (readonly string[])[], relevant: readonly (readonly string[])[]): { recallAt3: number; mrr: number } {
  let hits = 0;
  let reciprocal = 0;
  ranked.forEach((list, i) => {
    const at = list.slice(0, 3).findIndex((id) => relevant[i]?.includes(id.split('#')[0] ?? ''));
    if (at >= 0) {
      hits += 1;
      reciprocal += 1 / (at + 1);
    }
  });
  const n = ranked.length || 1;
  return { recallAt3: hits / n, mrr: reciprocal / n };
}

export function renderReport(runs: ReadonlyMap<string, readonly Row[]>, retrieval: RetrievalResult | null): string {
  const names = [...runs.keys()];
  const out: string[] = [
    '# Звіт прогонів',
    '',
    'Файл пише `npm run evals -- --profile report` з `evals/results/`. Вручну не правити.',
    '',
    '| Прогін | Модель | Випадків | Дата | Коміт |',
    '|---|---|---|---|---|',
    ...names.map((n) => {
      const rows = runs.get(n) ?? [];
      const uniq = (f: (r: Row) => string) => [...new Set(rows.map(f))].join(', ');
      return `| ${n} | ${uniq((r) => r.model)} | ${rows.length} | ${uniq((r) => r.date)} | ${uniq((r) => r.commit)} |`;
    }),
    '',
    '## Метрики',
    '',
    `| Метрика | ${names.join(' | ')} |`,
    `|---|${names.map(() => '---|').join('')}`,
  ];
  const columns = names.map((n) => metrics(runs.get(n) ?? []));
  columns[0]?.forEach(([label], i) => out.push(`| ${label} | ${columns.map((c) => c[i]?.[1] ?? '—').join(' | ')} |`));

  if (retrieval) {
    out.push(
      '',
      '## Пошук',
      '',
      `Запитів: ${retrieval.queries}, ембедер ${retrieval.embedder}, дата ${retrieval.date}, коміт ${retrieval.commit}.`,
      '',
      '| Гілка | recall@3 | MRR@3 |',
      '|---|---|---|',
      ...retrieval.branches.map((b) => `| ${b.name} | ${b.recallAt3.toFixed(2)} | ${b.mrr.toFixed(2)} |`),
    );
  }

  for (const n of names) {
    const wrong = (runs.get(n) ?? []).filter((r) => !r.correct);
    out.push('', `## Помилки: ${n} (${wrong.length})`, '');
    if (wrong.length === 0) {
      out.push('Немає.');
      continue;
    }
    out.push('| id | Очікувалось | Отримано | Причина |', '|---|---|---|---|');
    out.push(...wrong.map((r) => `| ${r.id} | ${key(r.expected)} | ${key(r.got)} | ${cause(r)} |`));
  }

  for (const n of names.filter((x) => x !== 'baseline')) {
    out.push('', `## Запити: ${n}`, '', '| id | кроки | інструменти | повтори | вхід | кеш | вихід | час, с | $ за прайсом | правильно |', '|---|---|---|---|---|---|---|---|---|---|');
    out.push(
      ...(runs.get(n) ?? []).map(
        (r) =>
          `| ${r.id} | ${r.steps} | ${r.toolCalls} | ${r.invalidOutputs} | ${r.inputTokens} | ${r.cachedTokens ?? 'не повідомлено'} | ${r.outputTokens} | ${(r.ms / 1000).toFixed(1)} | ${r.listUsd.toFixed(6)} | ${r.correct ? 'так' : 'ні'} |`,
      ),
    );
  }
  return `${out.join('\n')}\n`;
}

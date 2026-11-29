/**
 * npm run dev -- <лог.csv> ["питання"] [--profile local|cloud] [--budget <токени>]
 * Наскрізний сценарій з командного рядка.
 */
import { readFileSync, statSync } from 'node:fs';
import { parseArgs } from 'node:util';

import { analyze, BUDGET } from './analyze';
import { LIMITS } from './obd/parse';
import { createDocsSearch, createModel, type Profile } from './runtime';
import { createTrace } from './trace';

const URGENCY = { ok: 'OK — you can keep driving', soon: 'SOON — visit a service soon', stop: 'STOP — do not keep driving' } as const;

function sourceOf(chunkId: string): string {
  const doc = chunkId.split('#')[0] ?? '';
  return /^source:\s*(\S+)/m.exec(readFileSync(`data/docs/${doc}.md`, 'utf8'))?.[1] ?? doc;
}

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { profile: { type: 'string', default: 'local' }, budget: { type: 'string' } },
  });
  const [path, question = 'Is my engine OK, and can I keep driving?'] = positionals;
  const profile = values.profile as Profile;
  const tokenBudget = values.budget === undefined ? BUDGET.tokenBudget : Number(values.budget);
  if (!path || !['local', 'cloud'].includes(profile) || !Number.isFinite(tokenBudget)) {
    console.error('Використання: npm run dev -- <лог.csv> ["питання"] [--profile local|cloud] [--budget N]');
    return 2;
  }
  if (statSync(path).size > LIMITS.maxBytes) {
    console.error(`Відхилено (too-large): файл більший за ${LIMITS.maxBytes} байтів`);
    return 1;
  }

  const runId = `${new Date().toISOString().replace(/[:.]/g, '-')}-${profile}`;
  const traceFile = `reports/${runId}.jsonl`;
  const { model, spec } = createModel(profile);
  const started = Date.now();
  const result = await analyze({
    logText: readFileSync(path, 'utf8'),
    question,
    model,
    search: createDocsSearch(),
    trace: createTrace(traceFile, runId),
    tokenBudget,
  });
  const seconds = ((Date.now() - started) / 1000).toFixed(1);

  if (result.kind === 'rejected') {
    console.error(`Відхилено (${result.reason}): ${result.message}`);
    return 1;
  }
  const { stats } = result;
  const footer = `\nmodel ${spec.id} · steps ${stats.steps} · tokens in ${stats.usage.inputTokens} / out ${stats.usage.outputTokens} · ${seconds} s · trace ${traceFile}`;
  if (result.kind === 'stopped') {
    console.error(`Звіту немає: ${result.message}${result.quota ? ' (вичерпано квоту: зачекайте або --profile local)' : ''}${footer}`);
    return 1;
  }
  const { report } = result;
  console.log(report.status === 'refused' ? 'NO DIAGNOSIS' : URGENCY[report.urgency ?? 'soon']);
  if (report.faults.length) console.log(`Faults: ${report.faults.join(', ')}`);
  console.log(`\n${report.explanation}`);
  if (report.citations.length) console.log(`\nSources:\n${report.citations.map((c) => `  [${c}] ${sourceOf(c)}`).join('\n')}`);
  console.log(footer);
  return 0;
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  },
);

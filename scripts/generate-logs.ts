/** npm run generate — перезаписує data/sample/ і evals/queries.jsonl з scripts/cases.ts. */
import { mkdirSync, writeFileSync } from 'node:fs';

import { generateLog } from '../src/obd/synth';
import { DEV_CASES, EVAL_CASES } from './cases';

mkdirSync('data/sample/eval', { recursive: true });
mkdirSync('data/sample/dev', { recursive: true });
for (const c of EVAL_CASES) writeFileSync(`data/sample/eval/${c.id}.csv`, generateLog(c.scenario));
for (const c of DEV_CASES) writeFileSync(`data/sample/dev/${c.name}.csv`, generateLog(c.scenario));

// назва файлу не підказує відповідь: модель бачить лише ознаки, а не шлях
const lines = EVAL_CASES.map((c) =>
  JSON.stringify({
    id: c.id,
    query: `data/sample/eval/${c.id}.csv | ${c.question}`,
    expected: c.expected,
    must_cite: c.must_cite,
    tags: c.tags,
  }),
);
writeFileSync('evals/queries.jsonl', `${lines.join('\n')}\n`);
console.log(`логів: ${EVAL_CASES.length} еталонних і ${DEV_CASES.length} налагоджувальних`);

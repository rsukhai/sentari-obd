/** npm run index — індекс колекції data/docs/ локальним ембедером (потрібна Ollama). */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';

import { chunkDocument, normalize, RULE } from '../src/search/chunk';
import { ollamaEmbedder } from '../src/search/embed';
import { round6, saveIndex, sha256, type IndexedChunk, type IndexFile } from '../src/search/store';

const CORPUS = 'data/docs';
export const INDEX_PATH = 'data/index.json';

const embedder = ollamaEmbedder();
const started = performance.now();
const documents: IndexFile['documents'] = [];
const chunks: IndexedChunk[] = [];

for (const file of readdirSync(CORPUS).filter((f) => f.endsWith('.md')).sort()) {
  const docId = file.replace(/\.md$/, '');
  const text = normalize(readFileSync(join(CORPUS, file), 'utf8'));
  const parts = chunkDocument(docId, text, RULE);
  const vectors = await embedder.embedDocuments(parts.map((p) => p.text));
  parts.forEach((part, i) => chunks.push({ ...part, vector: (vectors[i] ?? []).map(round6) }));
  documents.push({ id: docId, path: join(CORPUS, file), chars: text.length, sha256: sha256(text) });
}

saveIndex(INDEX_PATH, {
  version: 1,
  builtAt: new Date().toISOString(),
  embedder: embedder.id,
  dimensions: embedder.dimensions,
  rule: RULE,
  normalization: 'BOM прибрано, CRLF→LF, пробіли в кінці рядків прибрано',
  documents,
  chunks,
});
console.log(
  `документів ${documents.length}, фрагментів ${chunks.length}, ${((performance.now() - started) / 1000).toFixed(1)} с → ${INDEX_PATH}`,
);

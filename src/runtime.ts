/** Справжні залежності сценарію: модель за профілем і пошук по індексу. Тут є мережа й файли. */
import { existsSync } from 'node:fs';

import { chatCompletionsModel, GEMINI_URL, ollamaModel } from './agent-loop/adapters';
import type { Model } from './agent-loop/loop';
import { MODELS, ollamaBaseUrl, type ModelSpec } from './models';
import { createSearcher, type Searcher } from './search';
import { ollamaEmbedder } from './search/embed';
import { loadIndex } from './search/store';

export type Profile = 'local' | 'cloud';

export const INDEX_PATH = 'data/index.json';

export function createModel(profile: Profile): { model: Model; spec: ModelSpec } {
  if (profile === 'local') {
    return { spec: MODELS.local, model: ollamaModel({ baseUrl: ollamaBaseUrl(), model: MODELS.local.id }) };
  }
  const apiKey = process.env.GOOGLE_GENERATIVE_AI_API_KEY;
  if (!apiKey) throw new Error('Для --profile cloud задайте змінну GOOGLE_GENERATIVE_AI_API_KEY (див. README)');
  return { spec: MODELS.cloud, model: chatCompletionsModel({ url: GEMINI_URL, model: MODELS.cloud.id, apiKey }) };
}

export function createDocsSearch(): Searcher {
  if (!existsSync(INDEX_PATH)) throw new Error(`Немає ${INDEX_PATH}: спершу запустіть npm run index`);
  const embedder = ollamaEmbedder();
  return createSearcher(loadIndex(INDEX_PATH, embedder), embedder);
}

// src/lib/lineup/localStages.ts
//
// What the local provider reads from a stored line-up: whether translation
// goes to Bing, to the user's LLM API or to a model on this machine, and
// whether speech goes to Edge or to a model on this machine.
import { runOf } from './catalog';
import type { LineUp } from './types';

export interface LocalStages { translation: 'bing' | 'llm' | 'local'; speech: 'edge' | 'local' }

/** Null when no line-up is stored or the line-up does not run on the local provider: then it resolves as today. */
export function localStagesOf(lineUp: LineUp | null): LocalStages | null {
  if (!lineUp) return null;
  const run = runOf(lineUp);
  if (!run.ok || run.provider !== 'local_inference') return null;
  const translation = lineUp.translation === 'bing' ? 'bing' : lineUp.translation === 'llm_api' ? 'llm' : 'local';
  return { translation, speech: lineUp.speech === 'edge' ? 'edge' : 'local' };
}

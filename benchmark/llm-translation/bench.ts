#!/usr/bin/env -S npx tsx
/**
 * Benchmark harness for BYOK LLM translation context modes, running the app's
 * real production code (`buildMeetingPrompt`, `translateWithLlm`,
 * `LlmSessionContext`, `maybeRefreshRollingSummary`).
 *
 * Compares:
 *   - baseline        : stateless per-sentence (previous behavior)
 *   - sliding         : Step 1 — 4-turn sliding window + recent-term carry-over
 *   - sliding+summary : Step 1 + Step 2 — sliding window + background rolling summary
 *
 * Usage:
 *   npx tsx benchmark/llm-translation/bench.ts \
 *     --base-url https://your-endpoint/v1 \
 *     --model inkling-2-mini \
 *     --api-key "$LLM_API_KEY" \
 *     [--dataset benchmark/llm-translation/fixture-ja-vi.json] \
 *     [--thinking-budget 64] \
 *     [--modes baseline,sliding,sliding+summary]
 *
 * Offline verification (no API calls):
 *   npx tsx benchmark/llm-translation/bench.ts --dry-run
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { translateWithLlm } from '../../src/lib/llm-translation/client';
import {
  DEFAULT_THINKING_BUDGET,
  LLM_REQUEST_TIMEOUT_MS,
  type LlmConnection,
} from '../../src/lib/llm-translation/connection';
import {
  collapseAsrRepetition,
  DEFAULT_SLIDING_WINDOW_TURNS,
  DEFAULT_SUMMARY_EVERY_N_TURNS,
  DEFAULT_TERM_HISTORY_TURNS,
  formatTranslationInput,
  LlmSessionContext,
  maybeRefreshRollingSummary,
} from '../../src/lib/llm-translation/context';
import { buildMeetingPrompt, type PromptWords } from '../../src/lib/llm-translation/prompt';
import type { WordEntry } from '../../src/lib/words/list';

type ModeName = 'baseline' | 'sliding' | 'sliding+summary';

interface DatasetSegment {
  id: number | string;
  text: string;
  note?: string;
  expectedTerms?: string[];
}

interface Dataset {
  name: string;
  source: string;
  target: string;
  background?: string;
  entries?: WordEntry[];
  segments: DatasetSegment[];
}

interface SegmentRun {
  id: number | string;
  source: string;
  note?: string;
  translation: string;
  error?: string;
  latencyMs: number;
  promptChars: number;
  historyTurns: number;
  usedSummary: boolean;
  expectedTerms: string[];
  matchedTerms: string[];
}

interface ModeReport {
  mode: ModeName;
  segments: SegmentRun[];
  meanMs: number;
  p50Ms: number;
  p90Ms: number;
  maxMs: number;
  errors: number;
  avgPromptChars: number;
  termsMatched: number;
  termsTotal: number;
  summaryRefreshes: number;
  summaryMeanMs: number;
  summarySnapshots: Array<{ afterId: number | string; text: string; latencyMs: number }>;
  finalSummary: string;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');
const DEFAULT_DATASET = path.join(__dirname, 'fixture-ja-vi.json');
const RESULTS_DIR = path.join(__dirname, 'results');

/** Loads `.env.local` / `.env` from the repo root if present (without overriding existing process.env). */
function loadLocalEnv() {
  for (const file of ['.env.local', '.env']) {
    const full = path.join(REPO_ROOT, file);
    if (!fs.existsSync(full)) continue;
    const raw = fs.readFileSync(full, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (!(key in process.env)) process.env[key] = val;
    }
  }
}

function parseArgs(argv: string[]) {
  const get = (flag: string): string | undefined => {
    const idx = argv.indexOf(flag);
    return idx >= 0 && idx + 1 < argv.length ? argv[idx + 1] : undefined;
  };
  const has = (flag: string) => argv.includes(flag);

  const dryRun = has('--dry-run');
  const baseUrl = get('--base-url') ?? process.env.LLM_BASE_URL ?? process.env.OPENAI_BASE_URL ?? '';
  const model = get('--model') ?? process.env.LLM_MODEL ?? process.env.OPENAI_MODEL ?? '';
  const apiKey = get('--api-key') ?? process.env.LLM_API_KEY ?? process.env.OPENAI_API_KEY ?? '';
  const datasetPath = get('--dataset') ?? DEFAULT_DATASET;
  const rawTranscriptPath = get('--raw-transcript');
  const glossaryPath = get('--glossary');
  const startIdx = Math.max(0, Number(get('--start') ?? 0));
  const limit = Number(get('--limit') ?? 40);
  const rawBudget = get('--thinking-budget');
  const thinkingBudget = rawBudget === 'none'
    ? undefined
    : rawBudget !== undefined
      ? Math.max(1, Math.round(Number(rawBudget)))
      : DEFAULT_THINKING_BUDGET;
  const windowTurns = Number(get('--window') ?? DEFAULT_SLIDING_WINDOW_TURNS);
  const summaryEvery = Number(get('--summary-every') ?? DEFAULT_SUMMARY_EVERY_N_TURNS);
  const modesRaw = (get('--modes') ?? 'baseline,sliding,sliding+summary').split(',').map((s) => s.trim()).filter(Boolean);
  const modes = modesRaw as ModeName[];
  const waitSummary = has('--wait-summary');

  return {
    dryRun, baseUrl, model, apiKey, datasetPath, rawTranscriptPath, glossaryPath, startIdx, limit,
    thinkingBudget, windowTurns, summaryEvery, modes, waitSummary,
  };
}

/** Loads a raw namdv-trans/Sokuji, Teams/Groq markdown, or corrected `【JP】` transcript + glossary JSON into a benchmark Dataset. */
function loadRawDataset(transcriptPath: string, glossaryPath: string | undefined, startIdx: number, limit: number): Dataset {
  const glossary = glossaryPath
    ? JSON.parse(fs.readFileSync(glossaryPath, 'utf8')) as { name?: string; background?: string; entries?: WordEntry[] }
    : {};
  const entries = glossary.entries ?? [];
  const raw = fs.readFileSync(transcriptPath, 'utf8');
  const hasJa = (s: string) => /[\u3040-\u30ff\u4e00-\u9faf]/.test(s);

  let jpSegments: Array<{ ts: string; text: string }> = [];
  // Format 1: Teams / Groq transcript (`[HH:MM:SS] ...\n> <text>`)
  const teamsMatches = [...raw.matchAll(/^\[(\d{2}:\d{2}:\d{2})\][^\n]*\n>\s*(.+)/gm)]
    .filter((m) => hasJa(m[2]))
    .map((m) => ({ ts: m[1], text: m[2].trim() }));
  // Format 2: namdv-trans / Sokuji export (`[HH:MM:SS] Đối phương\n  <text>`)
  const sokujiMatches = [...raw.matchAll(/^\[(\d{2}:\d{2}:\d{2})\]\s*(.+)\n\s{2}(.+)/gm)]
    .filter((m) => m[2].trim() === 'Đối phương' && hasJa(m[3]))
    .map((m) => ({ ts: m[1], text: m[3].trim() }));
  // Format 3: Corrected transcript (`【JP】<text>`)
  const correctedMatches = [...raw.matchAll(/^【JP】(.+)/gm)]
    .filter((m) => hasJa(m[1]))
    .map((m, idx) => ({ ts: `#${idx + 1}`, text: m[1].trim() }));

  if (teamsMatches.length >= sokujiMatches.length && teamsMatches.length >= correctedMatches.length && teamsMatches.length > 0) {
    jpSegments = teamsMatches;
  } else if (sokujiMatches.length >= correctedMatches.length && sokujiMatches.length > 0) {
    jpSegments = sokujiMatches;
  } else {
    jpSegments = correctedMatches;
  }
  const slice = jpSegments.slice(startIdx, startIdx + limit);

  const head = (t: string) => t.replace(/\s*[(（].*[)）]\s*$/, '').trim();
  const segments: DatasetSegment[] = slice.map((s, idx) => {
    const low = s.text.toLowerCase();
    const expectedTerms: string[] = [];
    for (const e of entries) {
      const forms = [e.written, ...(e.heardAs ? e.heardAs.split(',').map((x) => x.trim()).filter(Boolean) : [])];
      if (!forms.some((f) => f.length > 1 && low.includes(f.toLowerCase()))) continue;
      const want = e.translation ? head(e.translation) : e.written;
      if (want && !expectedTerms.includes(want)) expectedTerms.push(want);
    }
    return {
      id: `${startIdx + idx + 1} (${s.ts})`,
      text: s.text,
      expectedTerms,
    };
  });

  return {
    name: `${path.basename(transcriptPath)} [${startIdx}..${startIdx + slice.length - 1}]`,
    source: 'ja',
    target: 'vi',
    background: glossary.background ?? '',
    entries,
    segments,
  };
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function makeDryRunFetch(): typeof fetch {
  return (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as { messages?: Array<{ role: string; content: string }> };
    const msgs = body.messages ?? [];
    const sys = msgs[0]?.content ?? '';
    const lastUser = msgs[msgs.length - 1]?.content ?? '';
    const isSummary = sys.includes('running topic summary');
    const content = isSummary
      ? 'Đang trao đổi về lịch kiểm thử Gevanni, lỗi thông báo đẩy myppli trên iOS và chi phí kiểm thử tải.'
      : `[dry-run vi | hist=${Math.floor((msgs.length - 2) / 2)} | sum=${sys.includes('Topic so far:') ? 'yes' : 'no'}] ${lastUser}`;
    return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
}

async function runMode(
  mode: ModeName,
  dataset: Dataset,
  connection: LlmConnection,
  opts: {
    thinkingBudget?: number;
    windowTurns: number;
    summaryEvery: number;
    waitSummary: boolean;
    fetchImpl?: typeof fetch;
  },
): Promise<ModeReport> {
  const words: PromptWords = {
    entries: dataset.entries ?? [],
    background: dataset.background ?? '',
  };
  const ctx = new LlmSessionContext(
    mode === 'baseline'
      ? { windowTurns: 0, termHistoryTurns: 0, summaryEveryNTurns: 0 }
      : mode === 'sliding'
        ? { windowTurns: opts.windowTurns, termHistoryTurns: DEFAULT_TERM_HISTORY_TURNS, summaryEveryNTurns: 0 }
        : { windowTurns: opts.windowTurns, termHistoryTurns: DEFAULT_TERM_HISTORY_TURNS, summaryEveryNTurns: opts.summaryEvery },
  );

  let activeThinkingBudget = opts.thinkingBudget;
  const segmentRuns: SegmentRun[] = [];
  const summarySnapshots: Array<{ afterId: number | string; text: string; latencyMs: number }> = [];
  const pendingSummaries: Promise<void>[] = [];

  for (const seg of dataset.segments) {
    const cleanText = mode === 'baseline' ? seg.text : collapseAsrRepetition(seg.text);
    const recentTurns = ctx.recentTurns(dataset.source, dataset.target);
    const recentSources = ctx.recentSources(dataset.source, dataset.target);
    const summary = ctx.summary;
    const hasContext = recentTurns.length > 0;
    const userContent = formatTranslationInput(cleanText, recentTurns);
    const systemPrompt = buildMeetingPrompt(dataset.source, dataset.target, cleanText, words, {
      summary,
      recentSources,
      hasContext,
    });
    const promptChars = systemPrompt.length + userContent.length;

    const start = performance.now();
    let translation = '';
    let error: string | undefined;
    let latencyMs = 0;
    try {
      translation = await translateWithLlm(
        connection,
        {
          systemPrompt,
          userContent,
          timeoutMs: LLM_REQUEST_TIMEOUT_MS,
          thinkingBudget: activeThinkingBudget,
          onReasoningFieldsRefused: () => { activeThinkingBudget = undefined; },
        },
        opts.fetchImpl,
      );
      latencyMs = performance.now() - start;
      ctx.record({
        source: cleanText,
        translation,
        sourceLang: dataset.source,
        targetLang: dataset.target,
      });

      if (mode === 'sliding+summary') {
        const sumStart = performance.now();
        const task = maybeRefreshRollingSummary({
          connection,
          context: ctx,
          sourceLang: dataset.source,
          targetLang: dataset.target,
          background: words.background,
          thinkingBudget: activeThinkingBudget,
          onReasoningFieldsRefused: () => { activeThinkingBudget = undefined; },
          fetchImpl: opts.fetchImpl,
        }).then((updated) => {
          if (updated) {
            summarySnapshots.push({ afterId: seg.id, text: updated, latencyMs: performance.now() - sumStart });
          }
        });
        pendingSummaries.push(task);
        if (opts.waitSummary) await task;
      }
    } catch (err) {
      latencyMs = performance.now() - start;
      error = err instanceof Error ? err.message : String(err);
    }

    const expectedTerms = seg.expectedTerms ?? [];
    const lowOut = translation.toLowerCase();
    const matchedTerms = expectedTerms.filter((t) => lowOut.includes(t.toLowerCase()));

    segmentRuns.push({
      id: seg.id,
      source: seg.text,
      note: seg.note,
      translation,
      error,
      latencyMs,
      promptChars,
      historyTurns: recentTurns.length,
      usedSummary: Boolean(summary),
      expectedTerms,
      matchedTerms,
    });
  }

  await Promise.all(pendingSummaries);

  const okLatencies = segmentRuns.filter((r) => !r.error).map((r) => r.latencyMs);
  const meanMs = okLatencies.length ? okLatencies.reduce((a, b) => a + b, 0) / okLatencies.length : 0;
  const avgPromptChars = segmentRuns.length
    ? segmentRuns.reduce((a, b) => a + b.promptChars, 0) / segmentRuns.length
    : 0;

  return {
    mode,
    segments: segmentRuns,
    meanMs,
    p50Ms: percentile(okLatencies, 50),
    p90Ms: percentile(okLatencies, 90),
    maxMs: okLatencies.length ? Math.max(...okLatencies) : 0,
    errors: segmentRuns.filter((r) => r.error).length,
    avgPromptChars,
    termsMatched: segmentRuns.reduce((a, b) => a + b.matchedTerms.length, 0),
    termsTotal: segmentRuns.reduce((a, b) => a + b.expectedTerms.length, 0),
    summaryRefreshes: summarySnapshots.length,
    summaryMeanMs: summarySnapshots.length
      ? summarySnapshots.reduce((a, b) => a + b.latencyMs, 0) / summarySnapshots.length
      : 0,
    summarySnapshots,
    finalSummary: ctx.summary,
  };
}

function formatMarkdown(dataset: Dataset, reports: ModeReport[], meta: { model: string; thinkingBudget?: number; dryRun: boolean }): string {
  const lines: string[] = [];
  lines.push(`# LLM Translation Context Benchmark — ${dataset.name}`);
  lines.push('');
  lines.push(`- Model: \`${meta.dryRun ? 'dry-run (mock)' : meta.model}\` · thinkingBudget: \`${meta.thinkingBudget ?? 'unset'}\` · segments: \`${dataset.segments.length}\``);
  lines.push('');
  lines.push('## Summary Metrics');
  lines.push('');
  lines.push('| Mode | Mean (ms) | p50 (ms) | p90 (ms) | Max (ms) | Errors | Avg Input Chars (~tok) | Terms | Summary Refreshes |');
  lines.push('|---|---:|---:|---:|---:|---:|---:|---:|---:|');
  for (const r of reports) {
    const tok = Math.round(r.avgPromptChars / 3.5);
    const terms = r.termsTotal > 0 ? `${r.termsMatched}/${r.termsTotal}` : '—';
    const sum = r.summaryRefreshes > 0 ? `${r.summaryRefreshes} (${Math.round(r.summaryMeanMs)} ms)` : '0';
    lines.push(`| \`${r.mode}\` | ${Math.round(r.meanMs)} | ${Math.round(r.p50Ms)} | ${Math.round(r.p90Ms)} | ${Math.round(r.maxMs)} | ${r.errors} | ${Math.round(r.avgPromptChars)} (~${tok}) | ${terms} | ${sum} |`);
  }

  const withSummary = reports.find((r) => r.summarySnapshots.length > 0);
  if (withSummary) {
    lines.push('');
    lines.push('## Rolling Summary Evolution (`sliding+summary`)');
    lines.push('');
    for (const snap of withSummary.summarySnapshots) {
      lines.push(`- **After #${snap.afterId}** (${Math.round(snap.latencyMs)} ms): ${snap.text}`);
    }
  }

  lines.push('');
  lines.push('## Side-by-Side Translations');
  lines.push('');
  const headerModes = reports.map((r) => `\`${r.mode}\``).join(' | ');
  const sepModes = reports.map(() => '---').join(' | ');
  lines.push(`| # | Source (${dataset.source}) | ${headerModes} |`);
  lines.push(`|---:|---|${sepModes}|`);
  for (let i = 0; i < dataset.segments.length; i++) {
    const seg = dataset.segments[i];
    const esc = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');
    const cols = reports.map((r) => {
      const row = r.segments[i];
      if (!row) return '';
      if (row.error) return `ERROR: ${esc(row.error)}`;
      const tag = row.usedSummary ? ' *(+sum)*' : '';
      return `${esc(row.translation)}${tag}`;
    });
    const note = seg.note ? `<br><sub>${esc(seg.note)}</sub>` : '';
    lines.push(`| ${seg.id} | ${esc(seg.text)}${note} | ${cols.join(' | ')} |`);
  }
  lines.push('');
  return lines.join('\n');
}

async function main() {
  loadLocalEnv();
  const args = parseArgs(process.argv.slice(2));
  if (!args.dryRun && (!args.baseUrl || !args.model)) {
    console.error('Missing --base-url / --model (or set LLM_BASE_URL & LLM_MODEL). Pass --dry-run for offline check.');
    process.exit(1);
  }

  const dataset = args.rawTranscriptPath
    ? loadRawDataset(args.rawTranscriptPath, args.glossaryPath, args.startIdx, args.limit)
    : JSON.parse(fs.readFileSync(args.datasetPath, 'utf8')) as Dataset;
  const connection: LlmConnection = args.dryRun
    ? { baseUrl: 'https://dry-run.local/v1', model: 'dry-run', apiKey: '' }
    : { baseUrl: args.baseUrl, model: args.model, apiKey: args.apiKey };
  const fetchImpl = args.dryRun ? makeDryRunFetch() : undefined;

  console.log(`Dataset: ${dataset.name} (${dataset.segments.length} segments, ${dataset.source}→${dataset.target})`);
  console.log(`Modes: ${args.modes.join(', ')} | thinkingBudget=${args.thinkingBudget ?? 'unset'} | window=${args.windowTurns} | summaryEvery=${args.summaryEvery}`);

  const reports: ModeReport[] = [];
  for (const mode of args.modes) {
    process.stdout.write(`Running mode "${mode}"... `);
    const report = await runMode(mode, dataset, connection, {
      thinkingBudget: args.thinkingBudget,
      windowTurns: args.windowTurns,
      summaryEvery: args.summaryEvery,
      waitSummary: args.waitSummary,
      fetchImpl,
    });
    reports.push(report);
    console.log(
      `done (mean ${Math.round(report.meanMs)}ms, p90 ${Math.round(report.p90Ms)}ms, `
      + `avgInput ${Math.round(report.avgPromptChars)} chars, errors ${report.errors}`
      + `${report.termsTotal ? `, terms ${report.termsMatched}/${report.termsTotal}` : ''}`
      + `${report.summaryRefreshes ? `, summaries ${report.summaryRefreshes}` : ''})`,
    );
  }

  fs.mkdirSync(RESULTS_DIR, { recursive: true });
  const md = formatMarkdown(dataset, reports, {
    model: connection.model,
    thinkingBudget: args.thinkingBudget,
    dryRun: args.dryRun,
  });
  const mdPath = path.join(RESULTS_DIR, 'latest.md');
  const jsonPath = path.join(RESULTS_DIR, 'latest.json');
  fs.writeFileSync(mdPath, md, 'utf8');
  fs.writeFileSync(jsonPath, JSON.stringify({ dataset: dataset.name, reports }, null, 2), 'utf8');
  console.log(`\nReport written to:\n  ${mdPath}\n  ${jsonPath}`);
}

void main();

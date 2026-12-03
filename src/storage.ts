import { DEFAULT_SCRAPE_FEED_URL, scrapeKeralaPscFeedPage } from "./scraper.ts";
import type { BotEnv, QuizQuestion, StoredState } from "./types.ts";

const STATE_KEY = "psc_quiz_state_v1";
const MAX_POOL_SIZE = 600;
const MAX_POSTED_HISTORY = 10000;
const LOW_POOL_THRESHOLD = 10;

// Warm-instance fallback when Upstash Redis / Vercel KV is not configured.
let memoryState: StoredState | null = null;

export function createEmptyState(): StoredState {
  return {
    pool: [],
    postedIds: [],
    nextStartIndex: 1,
    totalScrapedCount: 0,
  };
}

function getRedisConfig(env: BotEnv): { url: string; token: string } | null {
  const url = (env.UPSTASH_REDIS_REST_URL ?? env.KV_REST_API_URL)?.trim();
  const token = (env.UPSTASH_REDIS_REST_TOKEN ?? env.KV_REST_API_TOKEN)?.trim();
  if (!url || !token) return null;
  return { url: url.replace(/\/+$/, ""), token };
}

export function isPersistentStorageConfigured(env: BotEnv): boolean {
  return getRedisConfig(env) !== null;
}

function normalizeState(raw: unknown): StoredState {
  if (!raw || typeof raw !== "object") {
    return createEmptyState();
  }
  const parsed = raw as Partial<StoredState>;
  return {
    pool: Array.isArray(parsed.pool) ? parsed.pool : [],
    postedIds: Array.isArray(parsed.postedIds) ? parsed.postedIds : [],
    nextStartIndex:
      typeof parsed.nextStartIndex === "number" && parsed.nextStartIndex >= 1
        ? parsed.nextStartIndex
        : 1,
    totalScrapedCount:
      typeof parsed.totalScrapedCount === "number" ? parsed.totalScrapedCount : 0,
    lastScrapedAt: parsed.lastScrapedAt,
    lastPostedAt: parsed.lastPostedAt,
  };
}

export async function loadState(
  env: BotEnv,
  fetchFn: typeof fetch = fetch
): Promise<StoredState> {
  const redis = getRedisConfig(env);
  if (!redis) {
    return memoryState ? normalizeState(structuredClone(memoryState)) : createEmptyState();
  }

  const res = await fetchFn(`${redis.url}/get/${encodeURIComponent(STATE_KEY)}`, {
    headers: { Authorization: `Bearer ${redis.token}` },
  });
  if (!res.ok) {
    throw new Error(`Upstash Redis GET failed (${res.status})`);
  }
  const data = (await res.json()) as { result?: string | null };
  if (!data.result) {
    return createEmptyState();
  }

  try {
    return normalizeState(JSON.parse(data.result));
  } catch {
    return createEmptyState();
  }
}

export async function saveState(
  env: BotEnv,
  state: StoredState,
  fetchFn: typeof fetch = fetch
): Promise<void> {
  const trimmed: StoredState = {
    ...state,
    pool: state.pool.slice(0, MAX_POOL_SIZE),
    postedIds: state.postedIds.slice(-MAX_POSTED_HISTORY),
  };

  const redis = getRedisConfig(env);
  if (!redis) {
    memoryState = trimmed;
    return;
  }

  const res = await fetchFn(`${redis.url}/set/${encodeURIComponent(STATE_KEY)}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${redis.token}`,
      "Content-Type": "text/plain; charset=utf-8",
    },
    body: JSON.stringify(trimmed),
  });
  if (!res.ok) {
    throw new Error(`Upstash Redis SET failed (${res.status})`);
  }
}

export function resetMemoryStateForTests(): void {
  memoryState = null;
}

export interface RefillResult {
  added: number;
  papersProcessed: number;
  totalResults: number;
  poolSize: number;
}

/** Scrape the next page of Kerala PSC papers and append unposted questions to the pool. */
export async function scrapeIntoState(
  env: BotEnv,
  state: StoredState,
  maxPapers: number = 6,
  fetchFn: typeof fetch = fetch
): Promise<RefillResult> {
  const feedUrl = env.SCRAPE_FEED_URL?.trim() || DEFAULT_SCRAPE_FEED_URL;
  const page = await scrapeKeralaPscFeedPage(
    feedUrl,
    state.nextStartIndex,
    maxPapers,
    fetchFn
  );

  const postedSet = new Set(state.postedIds);
  const poolSet = new Set(state.pool.map((q) => q.id));

  let added = 0;
  for (const q of page.questions) {
    if (state.pool.length >= MAX_POOL_SIZE) break;
    if (!postedSet.has(q.id) && !poolSet.has(q.id)) {
      state.pool.push(q);
      poolSet.add(q.id);
      added++;
    }
  }

  state.nextStartIndex = page.nextStartIndex;
  state.totalScrapedCount += added;
  state.lastScrapedAt = new Date().toISOString();

  return {
    added,
    papersProcessed: page.papersProcessed,
    totalResults: page.totalResults,
    poolSize: state.pool.length,
  };
}

/**
 * Pick an unposted Kerala PSC question from the state pool, refilling via scraper if low.
 */
export async function takeNextQuestion(
  env: BotEnv,
  state: StoredState,
  fetchFn: typeof fetch = fetch
): Promise<QuizQuestion | null> {
  if (state.pool.length < LOW_POOL_THRESHOLD) {
    await scrapeIntoState(env, state, 6, fetchFn);
  }

  if (state.pool.length === 0) {
    await scrapeIntoState(env, state, 10, fetchFn);
  }

  // Fallback when archive was fully traversed: live scrape without dedupe
  if (state.pool.length === 0) {
    const feedUrl = env.SCRAPE_FEED_URL?.trim() || DEFAULT_SCRAPE_FEED_URL;
    const page = await scrapeKeralaPscFeedPage(
      feedUrl,
      state.nextStartIndex,
      4,
      fetchFn
    );
    state.nextStartIndex = page.nextStartIndex;
    if (page.questions.length === 0) return null;
    const randomIdx = Math.floor(Math.random() * page.questions.length);
    return page.questions[randomIdx];
  }

  const pickIndex = Math.floor(Math.random() * state.pool.length);
  const [picked] = state.pool.splice(pickIndex, 1);
  return picked ?? null;
}

export function markQuestionPosted(state: StoredState, questionId: string): void {
  if (!state.postedIds.includes(questionId)) {
    state.postedIds.push(questionId);
  }
  state.lastPostedAt = new Date().toISOString();
}

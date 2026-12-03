import type { QuizQuestion, ScrapePageResult } from "./types.js";

export const DEFAULT_SCRAPE_FEED_URL =
  "https://keralapscgk.com/feeds/posts/default/-/Mock%20Test";

const TELEGRAM_MAX_QUESTION_LEN = 300;
const TELEGRAM_MAX_OPTION_LEN = 100;
const TELEGRAM_MIN_OPTIONS = 2;
const TELEGRAM_MAX_OPTIONS = 10;

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  hellip: "…",
  deg: "°",
  times: "×",
  divide: "÷",
  plusmn: "±",
};

/** Decode HTML named and numeric character entities. */
export function decodeHtmlEntities(input: string): string {
  return input.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (match, entity: string) => {
    if (entity.startsWith("#x") || entity.startsWith("#X")) {
      const code = Number.parseInt(entity.slice(2), 16);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : match;
    }
    if (entity.startsWith("#")) {
      const code = Number.parseInt(entity.slice(1), 10);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : match;
    }
    const named = NAMED_ENTITIES[entity.toLowerCase()];
    return named ?? match;
  });
}

/** Convert simple HTML fragments to normalized plain text for Telegram polls. */
export function cleanHtmlText(rawHtml: string): string {
  const withBreaks = rawHtml
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(?:p|div|li|tr)>/gi, "\n");
  const withoutTags = withBreaks.replace(/<[^>]+>/g, "");
  const decoded = decodeHtmlEntities(withoutTags);
  return decoded
    .replace(/\r/g, "")
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Deterministic 64-bit hex FNV-1a hash used to deduplicate questions across scrapes. */
export function hashQuestion(question: string, options: string[]): string {
  const payload = `${question.trim().toLowerCase()}||${options
    .map((o) => o.trim().toLowerCase())
    .join("|")}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < payload.length; i++) {
    const c = payload.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0)
    .toString(16)
    .padStart(8, "0")}`;
}

/**
 * Extract valid Telegram Quiz Poll questions from a Kerala PSC paper HTML body.
 * Enforces Telegram's sendPoll constraints (1-300 char question, 2-10 options <= 100 chars).
 */
export function extractQuestionsFromPaperHtml(
  htmlContent: string,
  sourceTitle: string,
  sourceUrl?: string
): QuizQuestion[] {
  const results: QuizQuestion[] = [];
  const seenLocal = new Set<string>();

  const blocks = htmlContent.split(
    /<div[^>]*class=["'][^"']*single-question-container[^"']*["'][^>]*>/i
  );

  for (let i = 1; i < blocks.length; i++) {
    const block = blocks[i];
    const questionMatch = block.match(
      /<div[^>]*class=["'][^"']*questionName[^"']*["'][^>]*>([\s\S]*?)<\/div>/i
    );
    if (!questionMatch) continue;

    const questionText = cleanHtmlText(questionMatch[1]);
    if (!questionText || questionText.length > TELEGRAM_MAX_QUESTION_LEN) {
      continue;
    }

    const optionMatches = [
      ...block.matchAll(
        /<div[^>]*class=["']([^"']*label-div[^"']*)["'][^>]*>([\s\S]*?)<\/div>/gi
      ),
    ];

    if (
      optionMatches.length < TELEGRAM_MIN_OPTIONS ||
      optionMatches.length > TELEGRAM_MAX_OPTIONS
    ) {
      continue;
    }

    const options: string[] = [];
    const correctIndices: number[] = [];

    for (let idx = 0; idx < optionMatches.length; idx++) {
      const classAttr = optionMatches[idx][1] ?? "";
      const optionText = cleanHtmlText(optionMatches[idx][2] ?? "");
      options.push(optionText);
      if (/\bcorrect\b/i.test(classAttr)) {
        correctIndices.push(idx);
      }
    }

    if (correctIndices.length !== 1) continue;
    if (options.some((opt) => !opt || opt.length > TELEGRAM_MAX_OPTION_LEN)) continue;
    if (new Set(options).size !== options.length) continue;

    const id = hashQuestion(questionText, options);
    if (seenLocal.has(id)) continue;
    seenLocal.add(id);

    results.push({
      id,
      question: questionText,
      options,
      correctOptionId: correctIndices[0],
      sourceTitle: cleanHtmlText(sourceTitle),
      sourceUrl,
    });
  }

  return results;
}

interface BloggerLink {
  rel?: string;
  href?: string;
}

interface BloggerEntry {
  title?: { $t?: string };
  content?: { $t?: string };
  link?: BloggerLink[];
}

interface BloggerFeedResponse {
  feed?: {
    openSearch$totalResults?: { $t?: string };
    entry?: BloggerEntry[];
  };
}

/**
 * Fetch and parse one page of Kerala PSC question papers from the Blogger JSON feed.
 */
export async function scrapeKeralaPscFeedPage(
  feedBaseUrl: string = DEFAULT_SCRAPE_FEED_URL,
  startIndex: number = 1,
  maxResults: number = 8,
  fetchFn: typeof fetch = fetch
): Promise<ScrapePageResult> {
  const safeStart = Math.max(1, startIndex);
  const safeMax = Math.max(1, Math.min(25, maxResults));
  const separator = feedBaseUrl.includes("?") ? "&" : "?";
  const url = `${feedBaseUrl}${separator}alt=json&start-index=${safeStart}&max-results=${safeMax}`;

  const response = await fetchFn(url, {
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
      Accept: "application/json,text/plain,*/*",
    },
  });

  if (!response.ok) {
    throw new Error(`Kerala PSC feed request failed (${response.status} ${response.statusText})`);
  }

  const data = (await response.json()) as BloggerFeedResponse;
  const totalResults = Number.parseInt(
    data.feed?.openSearch$totalResults?.$t ?? "0",
    10
  );
  const entries = data.feed?.entry ?? [];

  const allQuestions: QuizQuestion[] = [];
  const seen = new Set<string>();

  for (const entry of entries) {
    const title = entry.title?.$t ?? "Kerala PSC Mock Test";
    const content = entry.content?.$t ?? "";
    const altLink = entry.link?.find((l) => l.rel === "alternate")?.href;
    const extracted = extractQuestionsFromPaperHtml(content, title, altLink);

    for (const q of extracted) {
      if (!seen.has(q.id)) {
        seen.add(q.id);
        allQuestions.push(q);
      }
    }
  }

  const nextCandidate = safeStart + entries.length;
  const nextStartIndex =
    entries.length === 0 || (totalResults > 0 && nextCandidate > totalResults)
      ? 1
      : nextCandidate;

  return {
    questions: allQuestions,
    totalResults,
    nextStartIndex,
    papersProcessed: entries.length,
  };
}

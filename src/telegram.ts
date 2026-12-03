import type { QuizQuestion } from "./types.js";

const TELEGRAM_API_BASE = "https://api.telegram.org";
const TELEGRAM_MAX_EXPLANATION_LEN = 200;

export interface TelegramApiResponse<T = unknown> {
  ok: boolean;
  result?: T;
  description?: string;
  error_code?: number;
}

async function callTelegramApi<T>(
  botToken: string,
  method: string,
  payload: Record<string, unknown>,
  fetchFn: typeof fetch = fetch
): Promise<T> {
  const url = `${TELEGRAM_API_BASE}/bot${botToken}/${method}`;
  const response = await fetchFn(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });

  const data = (await response.json()) as TelegramApiResponse<T>;
  if (!response.ok || !data.ok) {
    throw new Error(
      `Telegram ${method} failed (${data.error_code ?? response.status}): ${
        data.description ?? "Unknown error"
      }`
    );
  }
  return data.result as T;
}

/** Build a Telegram explanation string within the 200-character limit. */
export function formatQuizExplanation(sourceTitle: string): string | undefined {
  const cleaned = sourceTitle
    .replace(/\|\s*Kerala PSC GK\s*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return undefined;
  const prefix = "Kerala PSC: ";
  const full = `${prefix}${cleaned}`;
  if (full.length <= TELEGRAM_MAX_EXPLANATION_LEN) return full;
  return `${full.slice(0, TELEGRAM_MAX_EXPLANATION_LEN - 1)}…`;
}

export interface SendQuizPollOptions {
  includeExplanation?: boolean;
  fetchFn?: typeof fetch;
}

/**
 * Post a native Telegram Anonymous Quiz Poll matching the channel quiz format.
 */
export async function sendQuizPoll(
  botToken: string,
  chatId: string | number,
  quiz: QuizQuestion,
  opts: SendQuizPollOptions = {}
): Promise<{ message_id: number }> {
  const payload: Record<string, unknown> = {
    chat_id: chatId,
    question: quiz.question,
    options: quiz.options.map((text) => ({ text })),
    type: "quiz",
    is_anonymous: true,
    correct_option_id: quiz.correctOptionId,
  };

  if (opts.includeExplanation !== false) {
    const explanation = formatQuizExplanation(quiz.sourceTitle);
    if (explanation) {
      payload.explanation = explanation;
    }
  }

  return callTelegramApi<{ message_id: number }>(
    botToken,
    "sendPoll",
    payload,
    opts.fetchFn
  );
}

export async function sendMessage(
  botToken: string,
  chatId: string | number,
  text: string,
  parseMode?: "HTML" | "MarkdownV2",
  fetchFn: typeof fetch = fetch
): Promise<{ message_id: number }> {
  const payload: Record<string, unknown> = {
    chat_id: chatId,
    text,
    disable_web_page_preview: true,
  };
  if (parseMode) {
    payload.parse_mode = parseMode;
  }
  return callTelegramApi<{ message_id: number }>(
    botToken,
    "sendMessage",
    payload,
    fetchFn
  );
}

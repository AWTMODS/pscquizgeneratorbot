import type { IncomingMessage, ServerResponse } from "node:http";
import {
  createEmptyState,
  isPersistentStorageConfigured,
  loadState,
  markQuestionPosted,
  saveState,
  scrapeIntoState,
  takeNextChannelQuestion,
  takeQuizForChat,
} from "./storage";
import { sendMessage, sendQuizPoll } from "./telegram";
import type { BotEnv, TelegramMessage, TelegramUpdate } from "./types";

export interface NodeApiRequest extends IncomingMessage {
  body?: unknown;
}

function findPrefixedEnvPair(
  urlSuffix: string,
  tokenSuffix: string
): { url?: string; token?: string } {
  for (const key of Object.keys(process.env)) {
    if (key.endsWith(urlSuffix)) {
      const prefix = key.slice(0, -urlSuffix.length);
      const tokenKey = `${prefix}${tokenSuffix}`;
      const url = process.env[key];
      const token = process.env[tokenKey];
      if (url && token) {
        return { url, token };
      }
    }
  }
  return {};
}

export function readBotEnv(): BotEnv {
  const prefixedKv = findPrefixedEnvPair("_KV_REST_API_URL", "_KV_REST_API_TOKEN");
  const prefixedRedis = findPrefixedEnvPair("_REDIS_REST_URL", "_REDIS_REST_TOKEN");

  return {
    TELEGRAM_BOT_TOKEN: process.env.TELEGRAM_BOT_TOKEN ?? "",
    TELEGRAM_WEBHOOK_SECRET: process.env.TELEGRAM_WEBHOOK_SECRET,
    CHANNEL_ID: process.env.CHANNEL_ID,
    POSTS_PER_CRON: process.env.POSTS_PER_CRON,
    SCRAPE_FEED_URL: process.env.SCRAPE_FEED_URL,
    INCLUDE_SOURCE_EXPLANATION: process.env.INCLUDE_SOURCE_EXPLANATION,
    ADMIN_CHAT_IDS: process.env.ADMIN_CHAT_IDS,
    CRON_SECRET: process.env.CRON_SECRET,
    UPSTASH_REDIS_REST_URL:
      process.env.UPSTASH_REDIS_REST_URL ?? prefixedRedis.url,
    UPSTASH_REDIS_REST_TOKEN:
      process.env.UPSTASH_REDIS_REST_TOKEN ?? prefixedRedis.token,
    KV_REST_API_URL: process.env.KV_REST_API_URL ?? prefixedKv.url,
    KV_REST_API_TOKEN: process.env.KV_REST_API_TOKEN ?? prefixedKv.token,
    PSCBOT_KV_REST_API_URL: process.env.PSCBOT_KV_REST_API_URL,
    PSCBOT_KV_REST_API_TOKEN: process.env.PSCBOT_KV_REST_API_TOKEN,
  };
}

export function getChannelId(env: BotEnv): string {
  return env.CHANNEL_ID?.trim() || "@kerala_pscquiz";
}

function shouldIncludeExplanation(env: BotEnv): boolean {
  return (env.INCLUDE_SOURCE_EXPLANATION ?? "true").toLowerCase() !== "false";
}

/**
 * Admin commands (/post, /scrape, /stats, /reset) require explicit ADMIN_CHAT_IDS.
 * Regular users can only use /quiz (and /start, /help).
 */
function isAdminAuthorized(message: TelegramMessage, env: BotEnv): boolean {
  const rawAdmins = env.ADMIN_CHAT_IDS?.trim();
  if (!rawAdmins) {
    return false;
  }
  const allowlist = new Set(
    rawAdmins
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
  );
  const userId = message.from?.id !== undefined ? String(message.from.id) : "";
  const chatId = String(message.chat.id);
  return allowlist.has(userId) || allowlist.has(chatId);
}

function parseCommand(text: string): { command: string; args: string[] } | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith("/")) return null;
  const parts = trimmed.split(/\s+/);
  const rawCmd = parts[0].slice(1).split("@")[0].toLowerCase();
  return { command: rawCmd, args: parts.slice(1) };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(payload));
}

function getHeader(req: IncomingMessage, name: string): string | undefined {
  const value = req.headers[name.toLowerCase()];
  if (Array.isArray(value)) return value[0];
  return value;
}

async function readJsonBody(req: NodeApiRequest): Promise<unknown> {
  if (req.body !== undefined) {
    if (typeof req.body === "string") {
      return JSON.parse(req.body);
    }
    return req.body;
  }

  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) {
    throw new Error("Empty body");
  }
  return JSON.parse(raw);
}

export async function postChannelQuizzes(
  env: BotEnv,
  targetChatId: string | number,
  count: number,
  fetchFn: typeof fetch = fetch
): Promise<{ posted: number; errors: string[] }> {
  const state = await loadState(env, fetchFn);
  const includeExplanation = shouldIncludeExplanation(env);
  let posted = 0;
  const errors: string[] = [];

  for (let i = 0; i < count; i++) {
    const question = await takeNextChannelQuestion(env, state, fetchFn);
    if (!question) {
      errors.push("No new Kerala PSC questions available right now.");
      break;
    }

    try {
      await sendQuizPoll(env.TELEGRAM_BOT_TOKEN, targetChatId, question, {
        includeExplanation,
        fetchFn,
      });
      markQuestionPosted(state, question.id);
      posted++;
      if (i < count - 1) {
        await sleep(600);
      }
    } catch (err) {
      state.pool.unshift(question);
      errors.push(err instanceof Error ? err.message : String(err));
      break;
    }
  }

  await saveState(env, state, fetchFn);
  return { posted, errors };
}

export async function handleTelegramCommand(
  message: TelegramMessage,
  env: BotEnv,
  fetchFn: typeof fetch = fetch
): Promise<void> {
  const text = message.text;
  if (!text) return;

  const parsed = parseCommand(text);
  if (!parsed) return;

  const chatId = message.chat.id;
  const channelId = getChannelId(env);
  const isAdmin = isAdminAuthorized(message, env);
  const hasRedis = isPersistentStorageConfigured(env);

  switch (parsed.command) {
    case "start":
    case "help": {
      const lines = [
        "<b>Kerala PSC Quiz Bot</b>",
        "",
        "Use /quiz to get a Kerala PSC quiz question.",
        `Channel: ${channelId} (auto-posted every 2 hours)`,
      ];
      if (isAdmin) {
        lines.push(
          "",
          "<b>Admin Commands:</b>",
          "/post [1-5] — Post quiz poll(s) to channel",
          "/scrape — Scrape next papers into pool",
          "/stats — Show pool & posted counts",
          "/reset — Clear history"
        );
      }
      await sendMessage(
        env.TELEGRAM_BOT_TOKEN,
        chatId,
        lines.join("\n"),
        "HTML",
        fetchFn
      );
      return;
    }

    case "quiz": {
      const state = await loadState(env, fetchFn);
      const question = await takeQuizForChat(env, state, chatId, fetchFn);
      if (!question) {
        await sendMessage(
          env.TELEGRAM_BOT_TOKEN,
          chatId,
          "Could not fetch a Kerala PSC quiz right now. Please try again.",
          undefined,
          fetchFn
        );
        return;
      }

      await sendQuizPoll(env.TELEGRAM_BOT_TOKEN, chatId, question, {
        includeExplanation: shouldIncludeExplanation(env),
        fetchFn,
      });
      await saveState(env, state, fetchFn);
      return;
    }

    case "post": {
      if (!isAdmin) {
        await sendMessage(
          env.TELEGRAM_BOT_TOKEN,
          chatId,
          "Only /quiz is available. Use /quiz to practice a Kerala PSC question.",
          undefined,
          fetchFn
        );
        return;
      }

      const requested = Number.parseInt(parsed.args[0] ?? "1", 10);
      const count = Number.isFinite(requested)
        ? Math.max(1, Math.min(5, requested))
        : 1;

      const result = await postChannelQuizzes(env, channelId, count, fetchFn);
      const reply =
        result.posted > 0
          ? `Posted ${result.posted} Kerala PSC quiz(zes) to ${channelId}.${
              result.errors.length ? `\nWarnings: ${result.errors.join("; ")}` : ""
            }`
          : `Failed to post to ${channelId}: ${result.errors.join("; ")}`;

      await sendMessage(env.TELEGRAM_BOT_TOKEN, chatId, reply, undefined, fetchFn);
      return;
    }

    case "scrape": {
      if (!isAdmin) {
        await sendMessage(
          env.TELEGRAM_BOT_TOKEN,
          chatId,
          "Only /quiz is available. Use /quiz to practice a Kerala PSC question.",
          undefined,
          fetchFn
        );
        return;
      }

      const state = await loadState(env, fetchFn);
      const refill = await scrapeIntoState(env, state, 10, fetchFn);
      await saveState(env, state, fetchFn);

      await sendMessage(
        env.TELEGRAM_BOT_TOKEN,
        chatId,
        [
          `Scraped ${refill.papersProcessed} Kerala PSC paper(s) (archive total: ${refill.totalResults}).`,
          `Added ${refill.added} new question(s).`,
          `Unposted pool size: ${refill.poolSize}${hasRedis ? "" : " (in-memory only)"}.`,
        ].join("\n"),
        undefined,
        fetchFn
      );
      return;
    }

    case "stats": {
      if (!isAdmin) {
        await sendMessage(
          env.TELEGRAM_BOT_TOKEN,
          chatId,
          "Only /quiz is available. Use /quiz to practice a Kerala PSC question.",
          undefined,
          fetchFn
        );
        return;
      }

      const state = await loadState(env, fetchFn);
      const lines = [
        "<b>Kerala PSC Quiz Bot Stats</b>",
        `Channel: <code>${channelId}</code>`,
        `Unposted pool: <b>${state.pool.length}</b>`,
        `Total posted to channel: <b>${state.postedIds.length}</b>`,
        `Next archive paper index: <b>${state.nextStartIndex}</b>`,
        `Last scraped: ${state.lastScrapedAt ?? "Never"}`,
        `Last posted: ${state.lastPostedAt ?? "Never"}`,
      ];
      await sendMessage(
        env.TELEGRAM_BOT_TOKEN,
        chatId,
        lines.join("\n"),
        "HTML",
        fetchFn
      );
      return;
    }

    case "reset": {
      if (!isAdmin) {
        await sendMessage(
          env.TELEGRAM_BOT_TOKEN,
          chatId,
          "Only /quiz is available. Use /quiz to practice a Kerala PSC question.",
          undefined,
          fetchFn
        );
        return;
      }
      await saveState(env, createEmptyState(), fetchFn);
      await sendMessage(
        env.TELEGRAM_BOT_TOKEN,
        chatId,
        "Cleared quiz pool and posted history.",
        undefined,
        fetchFn
      );
      return;
    }

    default: {
      await sendMessage(
        env.TELEGRAM_BOT_TOKEN,
        chatId,
        "Use /quiz to get a Kerala PSC quiz question.",
        undefined,
        fetchFn
      );
      return;
    }
  }
}

export async function handleWebhookNodeRequest(
  req: NodeApiRequest,
  res: ServerResponse,
  env: BotEnv,
  fetchFn: typeof fetch = fetch
): Promise<void> {
  if (req.method === "GET") {
    sendJson(res, 200, {
      ok: true,
      endpoint: "/api/webhook",
      message: "Send Telegram POST updates here.",
    });
    return;
  }

  if (req.method !== "POST") {
    sendJson(res, 405, { ok: false, error: "Method not allowed" });
    return;
  }

  if (!env.TELEGRAM_BOT_TOKEN) {
    sendJson(res, 500, {
      ok: false,
      error: "TELEGRAM_BOT_TOKEN is not configured",
    });
    return;
  }

  const expectedSecret = env.TELEGRAM_WEBHOOK_SECRET?.trim();
  if (expectedSecret) {
    const providedSecret = getHeader(req, "x-telegram-bot-api-secret-token");
    if (providedSecret !== expectedSecret) {
      sendJson(res, 401, { ok: false, error: "Unauthorized" });
      return;
    }
  }

  let update: TelegramUpdate;
  try {
    update = (await readJsonBody(req)) as TelegramUpdate;
  } catch {
    sendJson(res, 400, { ok: false, error: "Invalid JSON" });
    return;
  }

  const message = update.message ?? update.edited_message;
  if (message?.text) {
    try {
      await handleTelegramCommand(message, env, fetchFn);
    } catch (err) {
      console.error("Webhook command error:", err);
    }
  }

  sendJson(res, 200, { ok: true });
}

function isCronAuthorized(req: NodeApiRequest, cronSecret: string): boolean {
  const authHeader = getHeader(req, "authorization")?.trim();
  if (authHeader === `Bearer ${cronSecret}` || authHeader === cronSecret) {
    return true;
  }

  const headerSecret = getHeader(req, "x-cron-secret")?.trim();
  if (headerSecret === cronSecret) {
    return true;
  }

  try {
    const reqUrl = new URL(req.url ?? "/", "https://localhost");
    const querySecret = (
      reqUrl.searchParams.get("secret") ?? reqUrl.searchParams.get("token")
    )?.trim();
    if (querySecret === cronSecret) {
      return true;
    }
  } catch {
    // Ignore malformed request URL
  }

  return false;
}

export async function handleCronNodeRequest(
  req: NodeApiRequest,
  res: ServerResponse,
  env: BotEnv,
  fetchFn: typeof fetch = fetch
): Promise<void> {
  if (req.method !== "GET" && req.method !== "POST") {
    sendJson(res, 405, { ok: false, error: "Method not allowed" });
    return;
  }

  const cronSecret = env.CRON_SECRET?.trim();
  if (cronSecret && !isCronAuthorized(req, cronSecret)) {
    sendJson(res, 401, { ok: false, error: "Unauthorized" });
    return;
  }

  if (!env.TELEGRAM_BOT_TOKEN) {
    sendJson(res, 500, {
      ok: false,
      error: "TELEGRAM_BOT_TOKEN is not configured",
    });
    return;
  }

  const rawCount = Number.parseInt(env.POSTS_PER_CRON ?? "1", 10);
  const count = Number.isFinite(rawCount) ? Math.max(1, Math.min(5, rawCount)) : 1;
  const channelId = getChannelId(env);

  try {
    const result = await postChannelQuizzes(env, channelId, count, fetchFn);
    sendJson(res, 200, {
      ok: result.errors.length === 0 || result.posted > 0,
      channel: channelId,
      posted: result.posted,
      errors: result.errors,
    });
  } catch (err) {
    sendJson(res, 500, {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

export function handleHealthNodeRequest(
  _req: NodeApiRequest,
  res: ServerResponse,
  env: BotEnv
): void {
  sendJson(res, 200, {
    ok: true,
    service: "kerala-psc-quiz-bot",
    platform: "vercel",
    channel: getChannelId(env),
    botTokenConfigured: Boolean(env.TELEGRAM_BOT_TOKEN),
    webhookSecretConfigured: Boolean(env.TELEGRAM_WEBHOOK_SECRET),
    cronSecretConfigured: Boolean(env.CRON_SECRET),
    redisConfigured: isPersistentStorageConfigured(env),
  });
}

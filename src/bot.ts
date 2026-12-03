import {
  createEmptyState,
  isPersistentStorageConfigured,
  loadState,
  markQuestionPosted,
  saveState,
  scrapeIntoState,
  takeNextQuestion,
} from "./storage.js";
import { sendMessage, sendQuizPoll } from "./telegram.js";
import type { BotEnv, TelegramMessage, TelegramUpdate } from "./types.js";

export function readBotEnv(): BotEnv {
  return {
    TELEGRAM_BOT_TOKEN: process.env.TELEGRAM_BOT_TOKEN ?? "",
    TELEGRAM_WEBHOOK_SECRET: process.env.TELEGRAM_WEBHOOK_SECRET,
    CHANNEL_ID: process.env.CHANNEL_ID,
    POSTS_PER_CRON: process.env.POSTS_PER_CRON,
    SCRAPE_FEED_URL: process.env.SCRAPE_FEED_URL,
    INCLUDE_SOURCE_EXPLANATION: process.env.INCLUDE_SOURCE_EXPLANATION,
    ADMIN_CHAT_IDS: process.env.ADMIN_CHAT_IDS,
    CRON_SECRET: process.env.CRON_SECRET,
    UPSTASH_REDIS_REST_URL: process.env.UPSTASH_REDIS_REST_URL,
    UPSTASH_REDIS_REST_TOKEN: process.env.UPSTASH_REDIS_REST_TOKEN,
    KV_REST_API_URL: process.env.KV_REST_API_URL,
    KV_REST_API_TOKEN: process.env.KV_REST_API_TOKEN,
  };
}

export function getChannelId(env: BotEnv): string {
  return env.CHANNEL_ID?.trim() || "@kerala_pscquiz";
}

function shouldIncludeExplanation(env: BotEnv): boolean {
  return (env.INCLUDE_SOURCE_EXPLANATION ?? "true").toLowerCase() !== "false";
}

function isAdminAuthorized(message: TelegramMessage, env: BotEnv): boolean {
  const rawAdmins = env.ADMIN_CHAT_IDS?.trim();
  if (!rawAdmins) {
    return message.chat.type === "private";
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

export async function postQuizzesToTarget(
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
    const question = await takeNextQuestion(env, state, fetchFn);
    if (!question) {
      errors.push("No Kerala PSC questions could be scraped right now.");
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
  const hasRedis = isPersistentStorageConfigured(env);

  switch (parsed.command) {
    case "start":
    case "help": {
      const helpText = [
        "<b>Kerala PSC Quiz Bot</b>",
        "",
        `Target Channel: <code>${channelId}</code>`,
        `Storage: ${hasRedis ? "Upstash Redis (deduplication active)" : "In-memory (live-scrape mode)"}`,
        "",
        "<b>Commands:</b>",
        "/quiz — Try a Kerala PSC quiz here in this chat",
        "/post [1-5] — Scrape & post quiz poll(s) to the channel",
        "/scrape — Scrape fresh Kerala PSC question papers into the pool",
        "/stats — Show scraped pool & posted counts",
        "/reset — Clear posted history (admin only)",
      ].join("\n");
      await sendMessage(env.TELEGRAM_BOT_TOKEN, chatId, helpText, "HTML", fetchFn);
      return;
    }

    case "quiz": {
      const result = await postQuizzesToTarget(env, chatId, 1, fetchFn);
      if (result.posted === 0) {
        await sendMessage(
          env.TELEGRAM_BOT_TOKEN,
          chatId,
          `Could not send quiz: ${result.errors.join("; ")}`,
          undefined,
          fetchFn
        );
      }
      return;
    }

    case "post": {
      if (!isAdminAuthorized(message, env)) {
        await sendMessage(
          env.TELEGRAM_BOT_TOKEN,
          chatId,
          "Unauthorized. Only configured admins can post to the channel.",
          undefined,
          fetchFn
        );
        return;
      }

      const requested = Number.parseInt(parsed.args[0] ?? "1", 10);
      const count = Number.isFinite(requested)
        ? Math.max(1, Math.min(5, requested))
        : 1;

      const result = await postQuizzesToTarget(env, channelId, count, fetchFn);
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
      if (!isAdminAuthorized(message, env)) {
        await sendMessage(
          env.TELEGRAM_BOT_TOKEN,
          chatId,
          "Unauthorized. Only configured admins can trigger scraping.",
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
      const state = await loadState(env, fetchFn);
      const lines = [
        "<b>Kerala PSC Quiz Bot Stats</b>",
        `Channel: <code>${channelId}</code>`,
        `Unposted pool: <b>${state.pool.length}</b>`,
        `Total posted: <b>${state.postedIds.length}</b>`,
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
      if (!isAdminAuthorized(message, env)) {
        await sendMessage(
          env.TELEGRAM_BOT_TOKEN,
          chatId,
          "Unauthorized. Only configured admins can reset history.",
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

    default:
      return;
  }
}

export async function handleWebhookRequest(
  request: Request,
  env: BotEnv,
  fetchFn: typeof fetch = fetch
): Promise<Response> {
  if (!env.TELEGRAM_BOT_TOKEN) {
    return Response.json(
      { ok: false, error: "TELEGRAM_BOT_TOKEN is not configured" },
      { status: 500 }
    );
  }

  const expectedSecret = env.TELEGRAM_WEBHOOK_SECRET?.trim();
  if (expectedSecret) {
    const providedSecret = request.headers.get(
      "X-Telegram-Bot-Api-Secret-Token"
    );
    if (providedSecret !== expectedSecret) {
      return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
    }
  }

  let update: TelegramUpdate;
  try {
    update = (await request.json()) as TelegramUpdate;
  } catch {
    return Response.json({ ok: false, error: "Invalid JSON" }, { status: 400 });
  }

  const message = update.message ?? update.edited_message;
  if (message?.text) {
    try {
      await handleTelegramCommand(message, env, fetchFn);
    } catch (err) {
      console.error("Webhook command error:", err);
    }
  }

  return Response.json({ ok: true });
}

export async function handleCronRequest(
  request: Request,
  env: BotEnv,
  fetchFn: typeof fetch = fetch
): Promise<Response> {
  const cronSecret = env.CRON_SECRET?.trim();
  if (cronSecret) {
    const authHeader = request.headers.get("Authorization");
    if (authHeader !== `Bearer ${cronSecret}`) {
      return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
    }
  }

  if (!env.TELEGRAM_BOT_TOKEN) {
    return Response.json(
      { ok: false, error: "TELEGRAM_BOT_TOKEN is not configured" },
      { status: 500 }
    );
  }

  const rawCount = Number.parseInt(env.POSTS_PER_CRON ?? "1", 10);
  const count = Number.isFinite(rawCount) ? Math.max(1, Math.min(5, rawCount)) : 1;
  const channelId = getChannelId(env);

  const result = await postQuizzesToTarget(env, channelId, count, fetchFn);
  return Response.json({
    ok: result.errors.length === 0 || result.posted > 0,
    channel: channelId,
    posted: result.posted,
    errors: result.errors,
  });
}

export function handleHealthRequest(env: BotEnv): Response {
  return Response.json({
    ok: true,
    service: "kerala-psc-quiz-bot",
    platform: "vercel",
    channel: getChannelId(env),
    redisConfigured: isPersistentStorageConfigured(env),
  });
}

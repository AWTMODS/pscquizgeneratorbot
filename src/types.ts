export interface BotEnv {
  TELEGRAM_BOT_TOKEN: string;
  TELEGRAM_WEBHOOK_SECRET?: string;
  CHANNEL_ID?: string;
  POSTS_PER_CRON?: string;
  SCRAPE_FEED_URL?: string;
  INCLUDE_SOURCE_EXPLANATION?: string;
  ADMIN_CHAT_IDS?: string;
  CRON_SECRET?: string;
  UPSTASH_REDIS_REST_URL?: string;
  UPSTASH_REDIS_REST_TOKEN?: string;
  KV_REST_API_URL?: string;
  KV_REST_API_TOKEN?: string;
  PSCBOT_KV_REST_API_URL?: string;
  PSCBOT_KV_REST_API_TOKEN?: string;
}

export interface QuizQuestion {
  id: string;
  question: string;
  options: string[];
  correctOptionId: number;
  sourceTitle: string;
  sourceUrl?: string;
}

export interface ScrapePageResult {
  questions: QuizQuestion[];
  totalResults: number;
  nextStartIndex: number;
  papersProcessed: number;
}

export interface StoredState {
  pool: QuizQuestion[];
  postedIds: string[];
  chatSeenIds: Record<string, string[]>;
  nextStartIndex: number;
  totalScrapedCount: number;
  lastScrapedAt?: string;
  lastPostedAt?: string;
}

export interface TelegramUser {
  id: number;
  is_bot: boolean;
  first_name: string;
  username?: string;
}

export interface TelegramChat {
  id: number;
  type: "private" | "group" | "supergroup" | "channel";
  title?: string;
  username?: string;
}

export interface TelegramMessage {
  message_id: number;
  from?: TelegramUser;
  chat: TelegramChat;
  date: number;
  text?: string;
}

export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  edited_message?: TelegramMessage;
}

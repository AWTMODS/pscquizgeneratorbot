import { handleHealthRequest, readBotEnv } from "../src/bot.ts";

export function GET(): Response {
  return handleHealthRequest(readBotEnv());
}

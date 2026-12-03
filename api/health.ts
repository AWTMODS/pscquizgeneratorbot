import { handleHealthRequest, readBotEnv } from "../src/bot.js";

export function GET(): Response {
  return handleHealthRequest(readBotEnv());
}

import { handleCronRequest, readBotEnv } from "../src/bot.js";

export async function GET(request: Request): Promise<Response> {
  return handleCronRequest(request, readBotEnv());
}

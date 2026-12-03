import { handleCronRequest, readBotEnv } from "../src/bot.ts";

export async function GET(request: Request): Promise<Response> {
  return handleCronRequest(request, readBotEnv());
}

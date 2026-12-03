import { handleWebhookRequest, readBotEnv } from "../src/bot.js";

export function GET(): Response {
  return Response.json({
    ok: true,
    endpoint: "/api/webhook",
    message: "Send Telegram POST updates here.",
  });
}

export async function POST(request: Request): Promise<Response> {
  return handleWebhookRequest(request, readBotEnv());
}

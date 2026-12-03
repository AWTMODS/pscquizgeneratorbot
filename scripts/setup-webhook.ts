import fs from "node:fs";
import path from "node:path";

function loadLocalEnv(): Record<string, string> {
  const result: Record<string, string> = {};
  for (const filename of [".env", ".env.local"]) {
    const filePath = path.resolve(process.cwd(), filename);
    if (!fs.existsSync(filePath)) continue;
    for (const line of fs.readFileSync(filePath, "utf8").split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      result[key] = val;
    }
  }
  return result;
}

async function main(): Promise<void> {
  const fileVars = loadLocalEnv();
  const token = process.env.TELEGRAM_BOT_TOKEN ?? fileVars.TELEGRAM_BOT_TOKEN;
  const secret =
    process.env.TELEGRAM_WEBHOOK_SECRET ?? fileVars.TELEGRAM_WEBHOOK_SECRET;
  const rawUrl = process.argv[2] ?? process.env.WEBHOOK_URL;

  if (!token) {
    console.error("Missing TELEGRAM_BOT_TOKEN (pass via env or .env.local).");
    process.exit(1);
  }
  if (!rawUrl) {
    console.error(
      "Usage: npm run webhook:setup -- https://<your-project>.vercel.app/api/webhook"
    );
    process.exit(1);
  }

  const normalized = rawUrl.replace(/\/+$/, "");
  const webhookUrl =
    normalized.endsWith("/api/webhook") || normalized.endsWith("/webhook")
      ? normalized
      : `${normalized}/api/webhook`;

  const payload: Record<string, unknown> = {
    url: webhookUrl,
    allowed_updates: ["message"],
  };
  if (secret) {
    payload.secret_token = secret;
  }

  const res = await fetch(`https://api.telegram.org/bot${token}/setWebhook`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await res.json();
  console.log("setWebhook response:", JSON.stringify(data, null, 2));

  if (!res.ok || !(data as { ok?: boolean }).ok) {
    process.exit(1);
  }

  const infoRes = await fetch(`https://api.telegram.org/bot${token}/getWebhookInfo`);
  console.log("getWebhookInfo:", JSON.stringify(await infoRes.json(), null, 2));

  const cmdRes = await fetch(`https://api.telegram.org/bot${token}/setMyCommands`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      commands: [
        { command: "quiz", description: "Get a Kerala PSC quiz question" },
      ],
    }),
  });
  console.log("setMyCommands:", JSON.stringify(await cmdRes.json(), null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

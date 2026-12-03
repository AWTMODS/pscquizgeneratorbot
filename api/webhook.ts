import type { ServerResponse } from "node:http";
import {
  handleWebhookNodeRequest,
  readBotEnv,
  type NodeApiRequest,
} from "../src/bot";

export default async function handler(
  req: NodeApiRequest,
  res: ServerResponse
): Promise<void> {
  await handleWebhookNodeRequest(req, res, readBotEnv());
}

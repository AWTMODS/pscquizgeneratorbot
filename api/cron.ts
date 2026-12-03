import type { ServerResponse } from "node:http";
import {
  handleCronNodeRequest,
  readBotEnv,
  type NodeApiRequest,
} from "../src/bot";

export default async function handler(
  req: NodeApiRequest,
  res: ServerResponse
): Promise<void> {
  await handleCronNodeRequest(req, res, readBotEnv());
}

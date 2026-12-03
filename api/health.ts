import type { ServerResponse } from "node:http";
import {
  handleHealthNodeRequest,
  readBotEnv,
  type NodeApiRequest,
} from "../src/bot";

export default function handler(req: NodeApiRequest, res: ServerResponse): void {
  handleHealthNodeRequest(req, res, readBotEnv());
}

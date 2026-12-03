import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { ServerResponse } from "node:http";
import test from "node:test";
import {
  handleCronNodeRequest,
  handleHealthNodeRequest,
  handleWebhookNodeRequest,
  type NodeApiRequest,
} from "../src/bot";
import {
  cleanHtmlText,
  decodeHtmlEntities,
  extractQuestionsFromPaperHtml,
  scrapeKeralaPscFeedPage,
} from "../src/scraper";
import {
  loadState,
  resetMemoryStateForTests,
  saveState,
} from "../src/storage";
import { formatQuizExplanation, sendQuizPoll } from "../src/telegram";
import type { BotEnv } from "../src/types";

function createMockReq(options: {
  method?: string;
  url?: string;
  headers?: Record<string, string>;
  body?: unknown;
}): NodeApiRequest {
  const req = new EventEmitter() as NodeApiRequest;
  req.method = options.method ?? "GET";
  req.url = options.url ?? "/";
  req.headers = options.headers ?? {};
  req.body = options.body;
  return req;
}

function createMockRes(): {
  res: ServerResponse;
  getStatus: () => number;
  getJson: <T>() => T;
} {
  let statusCode = 200;
  let body = "";
  const headers: Record<string, string> = {};
  const res = {
    setHeader(key: string, val: string) {
      headers[key.toLowerCase()] = val;
    },
    end(chunk?: string) {
      if (chunk) body += chunk;
    },
    set statusCode(code: number) {
      statusCode = code;
    },
    get statusCode() {
      return statusCode;
    },
  } as unknown as ServerResponse;

  return {
    res,
    getStatus: () => statusCode,
    getJson: <T>() => JSON.parse(body) as T,
  };
}

test("decodeHtmlEntities and cleanHtmlText normalize Malayalam HTML cleanly", () => {
  const raw =
    "ഇന്ത്യയിലെ ഏറ്റവും ചെറിയ സംസ്ഥാനം<br/>&quot;ഗോവ&quot; &amp; &#39;സിക്കിം&#39;&nbsp;&ndash; 1987";
  assert.equal(
    cleanHtmlText(raw),
    "ഇന്ത്യയിലെ ഏറ്റവും ചെറിയ സംസ്ഥാനം\n\"ഗോവ\" & 'സിക്കിം' – 1987"
  );
  assert.equal(decodeHtmlEntities("&#x0D15;&#3374;"), "കമ");
});

test("extractQuestionsFromPaperHtml extracts valid polls and enforces Telegram limits", () => {
  const longQuestion = "അ".repeat(301);
  const longOption = "ക".repeat(101);
  const sampleHtml = `
    <div class="single-question-container enabled">
      <div class="question">
        <div class="questionNum">1</div>
        <div class="questionName">ഇന്ത്യയിലെ ഏറ്റവും ചെറിയ സംസ്ഥാനം (വിസ്തീർണ്ണം) ഏത്?</div>
      </div>
      <div class="options-container">
        <div class="label-div">ത്രിപുര</div>
        <div class="label-div">മിസോറാം</div>
        <div class="label-div">സിക്കിം</div>
        <div class="label-div correct">ഗോവ</div>
      </div>
    </div>
    <div class="single-question-container enabled">
      <div class="question"><div class="questionName">${longQuestion}</div></div>
      <div class="options-container">
        <div class="label-div correct">A</div>
        <div class="label-div">B</div>
      </div>
    </div>
    <div class="single-question-container enabled">
      <div class="question"><div class="questionName">Too long option test?</div></div>
      <div class="options-container">
        <div class="label-div correct">${longOption}</div>
        <div class="label-div">Valid</div>
      </div>
    </div>
    <div class="single-question-container enabled">
      <div class="question"><div class="questionName">No correct answer test?</div></div>
      <div class="options-container">
        <div class="label-div">One</div>
        <div class="label-div">Two</div>
      </div>
    </div>
  `;

  const extracted = extractQuestionsFromPaperHtml(
    sampleHtml,
    "Kerala PSC | Mock Test 1"
  );
  assert.equal(extracted.length, 1);
  assert.equal(
    extracted[0].question,
    "ഇന്ത്യയിലെ ഏറ്റവും ചെറിയ സംസ്ഥാനം (വിസ്തീർണ്ണം) ഏത്?"
  );
  assert.deepEqual(extracted[0].options, ["ത്രിപുര", "മിസോറാം", "സിക്കിം", "ഗോവ"]);
  assert.equal(extracted[0].correctOptionId, 3);
});

test("scrapeKeralaPscFeedPage parses feed entries and wraps startIndex at archive end", async () => {
  const mockFeed = {
    feed: {
      openSearch$totalResults: { $t: "2" },
      entry: [
        {
          title: { $t: "Clerk Paper (079/2025)" },
          link: [{ rel: "alternate", href: "https://keralapscgk.com/paper-1" }],
          content: {
            $t: `<div class="single-question-container enabled">
              <div class="question"><div class="questionName">ഗാന്ധിജി ചമ്പാരൻ സത്യാഗ്രഹം നടത്തിയ വർഷം :</div></div>
              <div class="options-container">
                <div class="label-div">1914</div>
                <div class="label-div">1916</div>
                <div class="label-div correct">1917</div>
                <div class="label-div">1918</div>
              </div>
            </div>`,
          },
        },
      ],
    },
  };

  const result = await scrapeKeralaPscFeedPage(
    "https://example.test/feed",
    2,
    5,
    async () => new Response(JSON.stringify(mockFeed), { status: 200 })
  );

  assert.equal(result.papersProcessed, 1);
  assert.equal(result.totalResults, 2);
  assert.equal(result.nextStartIndex, 1);
  assert.equal(result.questions.length, 1);
  assert.equal(result.questions[0].correctOptionId, 2);
});

test("sendQuizPoll builds Telegram InputPollOption anonymous quiz payload", async () => {
  let capturedUrl = "";
  let capturedBody: Record<string, unknown> = {};

  const fakeFetch: typeof fetch = async (input, init) => {
    capturedUrl = String(input);
    capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return new Response(JSON.stringify({ ok: true, result: { message_id: 42 } }), {
      status: 200,
    });
  };

  const res = await sendQuizPoll(
    "BOT_TOKEN",
    "@kerala_pscquiz",
    {
      id: "abc",
      question: "ഇന്ത്യയിലെ ഏറ്റവും ചെറിയ സംസ്ഥാനം ഏത്?",
      options: ["ത്രിപുര", "മിസോറാം", "സിക്കിം", "ഗോവ"],
      correctOptionId: 3,
      sourceTitle: "LDC Previous Paper | Kerala PSC GK",
    },
    { fetchFn: fakeFetch }
  );

  assert.equal(res.message_id, 42);
  assert.equal(capturedUrl, "https://api.telegram.org/botBOT_TOKEN/sendPoll");
  assert.equal(capturedBody.chat_id, "@kerala_pscquiz");
  assert.equal(capturedBody.type, "quiz");
  assert.equal(capturedBody.is_anonymous, true);
  assert.equal(capturedBody.correct_option_id, 3);
  assert.deepEqual(capturedBody.options, [
    { text: "ത്രിപുര" },
    { text: "മിസോറാം" },
    { text: "സിക്കിം" },
    { text: "ഗോവ" },
  ]);
  assert.equal(capturedBody.explanation, "Kerala PSC: LDC Previous Paper");
  assert.ok((formatQuizExplanation("X".repeat(300)) ?? "").length <= 200);
});

test("Upstash Redis state load and save use REST API", async () => {
  const env: BotEnv = {
    TELEGRAM_BOT_TOKEN: "t",
    UPSTASH_REDIS_REST_URL: "https://redis.upstash.io",
    UPSTASH_REDIS_REST_TOKEN: "redis-secret",
  };
  let savedBody = "";

  const fakeFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    assert.equal(
      init?.headers && (init.headers as Record<string, string>).Authorization,
      "Bearer redis-secret"
    );
    if (url.includes("/get/")) {
      return new Response(
        JSON.stringify({
          result: JSON.stringify({
            pool: [],
            postedIds: ["q1"],
            chatSeenIds: { "123": ["q9"] },
            nextStartIndex: 4,
            totalScrapedCount: 10,
          }),
        }),
        { status: 200 }
      );
    }
    savedBody = String(init?.body ?? "");
    return new Response(JSON.stringify({ result: "OK" }), { status: 200 });
  };

  const state = await loadState(env, fakeFetch);
  assert.equal(state.nextStartIndex, 4);
  assert.deepEqual(state.postedIds, ["q1"]);
  assert.deepEqual(state.chatSeenIds["123"], ["q9"]);

  state.postedIds.push("q2");
  await saveState(env, state, fakeFetch);
  assert.match(savedBody, /"q2"/);
});

test("Upstash Redis supports custom Vercel prefix like PSCBOT_KV_REST_API_*", async () => {
  const env: BotEnv = {
    TELEGRAM_BOT_TOKEN: "t",
    PSCBOT_KV_REST_API_URL: "https://still-coral.upstash.io",
    PSCBOT_KV_REST_API_TOKEN: "kv-secret",
  };
  let seenUrl = "";
  const fakeFetch: typeof fetch = async (input) => {
    seenUrl = String(input);
    return new Response(JSON.stringify({ result: null }), { status: 200 });
  };
  const state = await loadState(env, fakeFetch);
  assert.equal(state.pool.length, 0);
  assert.match(seenUrl, /^https:\/\/still-coral\.upstash\.io\/get\//);
});

test("Regular users can only run /quiz and /quiz does not repeat or drain channel pool", async () => {
  resetMemoryStateForTests();
  const env: BotEnv = {
    TELEGRAM_BOT_TOKEN: "test-token",
    TELEGRAM_WEBHOOK_SECRET: "super-secret",
    CHANNEL_ID: "@kerala_pscquiz",
    SCRAPE_FEED_URL: "https://example.test/feed",
  };

  const sentMessages: string[] = [];
  const sentPolls: Record<string, unknown>[] = [];

  const fakeFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.startsWith("https://example.test/feed")) {
      return new Response(
        JSON.stringify({
          feed: {
            openSearch$totalResults: { $t: "1" },
            entry: [
              {
                title: { $t: "LGS Mock Test" },
                content: {
                  $t: `
                    <div class="single-question-container enabled">
                      <div class="question"><div class="questionName">Q1?</div></div>
                      <div class="options-container">
                        <div class="label-div correct">A1</div>
                        <div class="label-div">B1</div>
                      </div>
                    </div>
                    <div class="single-question-container enabled">
                      <div class="question"><div class="questionName">Q2?</div></div>
                      <div class="options-container">
                        <div class="label-div correct">A2</div>
                        <div class="label-div">B2</div>
                      </div>
                    </div>`,
                },
              },
            ],
          },
        }),
        { status: 200 }
      );
    }
    if (url.includes("/sendMessage")) {
      const body = JSON.parse(String(init?.body)) as { text: string };
      sentMessages.push(body.text);
      return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), {
        status: 200,
      });
    }
    if (url.includes("/sendPoll")) {
      sentPolls.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return new Response(JSON.stringify({ ok: true, result: { message_id: 2 } }), {
        status: 200,
      });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  // Non-admin trying /post gets restricted message
  const postMock = createMockRes();
  await handleWebhookNodeRequest(
    createMockReq({
      method: "POST",
      headers: { "x-telegram-bot-api-secret-token": "super-secret" },
      body: {
        update_id: 1,
        message: {
          message_id: 1,
          date: 0,
          from: { id: 999, is_bot: false, first_name: "User" },
          chat: { id: 999, type: "private" },
          text: "/post",
        },
      },
    }),
    postMock.res,
    env,
    fakeFetch
  );
  assert.equal(postMock.getStatus(), 200);
  assert.match(sentMessages[0], /Only \/quiz is available/);

  // User running /quiz twice gets Q1 and Q2 without repeats and channel postedIds stays empty
  for (let i = 0; i < 2; i++) {
    const qMock = createMockRes();
    await handleWebhookNodeRequest(
      createMockReq({
        method: "POST",
        headers: { "x-telegram-bot-api-secret-token": "super-secret" },
        body: {
          update_id: 2 + i,
          message: {
            message_id: 2 + i,
            date: 0,
            from: { id: 999, is_bot: false, first_name: "User" },
            chat: { id: 999, type: "private" },
            text: "/quiz",
          },
        },
      }),
      qMock.res,
      env,
      fakeFetch
    );
  }

  assert.equal(sentPolls.length, 2);
  assert.notEqual(sentPolls[0].question, sentPolls[1].question);
  const state = await loadState(env);
  assert.equal(state.postedIds.length, 0);
  assert.equal(state.pool.length, 2);
});

test("Vercel Node handlers validate secrets and never repeat channel questions", async () => {
  resetMemoryStateForTests();
  const env: BotEnv = {
    TELEGRAM_BOT_TOKEN: "test-token",
    TELEGRAM_WEBHOOK_SECRET: "super-secret",
    CRON_SECRET: "cron-secret",
    CHANNEL_ID: "@kerala_pscquiz",
    SCRAPE_FEED_URL: "https://example.test/feed",
  };

  const healthMock = createMockRes();
  handleHealthNodeRequest(createMockReq({ method: "GET" }), healthMock.res, env);
  assert.equal(healthMock.getStatus(), 200);
  const healthJson = healthMock.getJson<{
    ok: boolean;
    platform: string;
    channel: string;
  }>();
  assert.equal(healthJson.ok, true);
  assert.equal(healthJson.platform, "vercel");
  assert.equal(healthJson.channel, "@kerala_pscquiz");

  const badCronMock = createMockRes();
  await handleCronNodeRequest(
    createMockReq({ method: "GET" }),
    badCronMock.res,
    env
  );
  assert.equal(badCronMock.getStatus(), 401);

  const sentPolls: Record<string, unknown>[] = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.startsWith("https://example.test/feed")) {
      return new Response(
        JSON.stringify({
          feed: {
            openSearch$totalResults: { $t: "1" },
            entry: [
              {
                title: { $t: "LGS Mock Test" },
                content: {
                  $t: `<div class="single-question-container enabled">
                    <div class="question"><div class="questionName">കേരളത്തിലെ ആദ്യത്തെ ബാങ്ക് ഏത്?</div></div>
                    <div class="options-container">
                      <div class="label-div correct">നെടുങ്ങാടി ബാങ്ക്</div>
                      <div class="label-div">ഫെഡറൽ ബാങ്ക്</div>
                    </div>
                  </div>`,
                },
              },
            ],
          },
        }),
        { status: 200 }
      );
    }
    if (url.includes("/sendPoll")) {
      sentPolls.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return new Response(
        JSON.stringify({ ok: true, result: { message_id: 101 } }),
        { status: 200 }
      );
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  const firstCronMock = createMockRes();
  await handleCronNodeRequest(
    createMockReq({
      method: "GET",
      headers: { authorization: "Bearer cron-secret" },
    }),
    firstCronMock.res,
    env,
    fakeFetch
  );
  assert.equal(firstCronMock.getStatus(), 200);
  assert.equal(firstCronMock.getJson<{ posted: number }>().posted, 1);

  // Second cron with only 1 question in archive must NOT repeat the already posted question
  const secondCronMock = createMockRes();
  await handleCronNodeRequest(
    createMockReq({
      method: "GET",
      url: "/api/cron?secret=cron-secret",
    }),
    secondCronMock.res,
    env,
    fakeFetch
  );
  assert.equal(secondCronMock.getStatus(), 200);
  assert.equal(secondCronMock.getJson<{ posted: number }>().posted, 0);
  assert.equal(sentPolls.length, 1);

  // Raw Authorization header without "Bearer " prefix is also accepted
  const rawAuthMock = createMockRes();
  await handleCronNodeRequest(
    createMockReq({
      method: "GET",
      headers: { authorization: "cron-secret" },
    }),
    rawAuthMock.res,
    env,
    fakeFetch
  );
  assert.equal(rawAuthMock.getStatus(), 200);
});

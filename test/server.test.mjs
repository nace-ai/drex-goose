// The shared drex_decide behaviour (SPEC.md in nace-ai/drex-agent-tools), replayed against a stub HTTP server.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createInterface } from "node:readline";
import { after, before, test } from "node:test";
import { CLIENT_ID, agentName, decide, handle, summarize, validate } from "../server.mjs";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), "utf8"));
const KEY = "test-key-not-real";

let stub;
let base;
const seen = [];
const replies = []; // queued {status, body, headers}; empty means 500
before(async () => {
  stub = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      seen.push({ url: req.url, headers: req.headers, body: JSON.parse(body) });
      const r = replies.shift() ?? { status: 500, body: "{}" };
      res.writeHead(r.status, { "content-type": "application/json", ...r.headers });
      res.end(r.body);
    });
  });
  await new Promise((r) => stub.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${stub.address().port}`;
});
after(() => stub.close());

const env = () => ({ DREX_API_KEY: KEY, DREX_BASE_URL: base });
const noSleep = async () => {};
const noFetch = () => assert.fail("no request may be sent");

test("X-Nace-Client is the package name without its scope, at the package version", () => {
  assert.equal(CLIENT_ID, `${pkg.name.replace(/^@nace-ai\//, "")}/${pkg.version}`);
  assert.match(CLIENT_ID, /^drex-[a-z-]+\/\d+\.\d+\.\d+$/);
  assert.ok(CLIENT_ID.length <= 64);
});

for (const name of ["noul", "choice", "score", "mixed"]) {
  test(`${name} fixture passes through unchanged`, async () => {
    const request = fixture(`${name}.request`);
    const response = fixture(`${name}.response`);
    replies.push({ status: 200, body: JSON.stringify(response) });
    seen.length = 0;
    const r = await decide(request, { env: env() });
    assert.equal(r.ok, true, r.error);
    assert.deepEqual(JSON.parse(r.text), response);
    assert.equal(r.summary, summarize(response));
    const [call] = seen;
    assert.equal(call.url, "/v1/systemone");
    assert.deepEqual(call.body, request);
    assert.equal(call.headers.authorization, `Bearer ${KEY}`);
    assert.equal(call.headers["x-nace-client"], CLIENT_ID);
    assert.equal(call.headers["user-agent"], CLIENT_ID);
  });
}

test("X-Nace-Agent is the name the MCP host gave in initialize, and absent before", async () => {
  const response = fixture("noul.response");
  replies.push({ status: 200, body: JSON.stringify(response) }, { status: 200, body: JSON.stringify(response) });
  seen.length = 0;
  await decide(fixture("noul.request"), { env: env(), agent: null });
  const init = { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "goose-cli", version: "1.63.0" } };
  await handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: init });
  await decide(fixture("noul.request"), { env: env() });
  assert.equal(seen[0].headers["x-nace-agent"], undefined);
  assert.equal(seen[1].headers["x-nace-agent"], "goose-cli");
});

test("agentName keeps a header-safe name", () => {
  assert.equal(agentName("gemini-cli-mcp-client"), "gemini-cli-mcp-client");
  assert.equal(agentName("Claude Desktop"), "Claude-Desktop");
  assert.equal(agentName("évil\r\nX-Other: 1"), "vil-X-Other-1");
  assert.equal(agentName("x".repeat(100)).length, 64);
  assert.equal(agentName("   "), null);
  assert.equal(agentName(undefined), null);
});

test("summary line", () => {
  assert.equal(
    summarize(fixture("mixed.response")),
    "is_urgent: noul 0.977 | route: choice billing (0.958) | severity: score 2.13 (high)",
  );
});

test("model defaults to DREX_MODEL, then drex-latest", async () => {
  const q = { state: "s", questions: { a: { type: "noul", instructions: "q?" } } };
  const bodies = [];
  const fetch = async (_url, init) => {
    bodies.push(JSON.parse(init.body));
    return new Response("{}", { status: 200 });
  };
  await decide(q, { env: { DREX_API_KEY: KEY }, fetch });
  await decide(q, { env: { DREX_API_KEY: KEY, DREX_MODEL: "drex-max-v1.2" }, fetch });
  await decide({ ...q, model: "m" }, { env: { DREX_API_KEY: KEY, DREX_MODEL: "x" }, fetch });
  assert.deepEqual(
    bodies.map((b) => b.model),
    ["drex-latest", "drex-max-v1.2", "m"],
  );
});

const noul = { type: "noul", instructions: "q?" };
for (const [input, path] of [
  [null, "arguments"],
  [{ questions: { a: noul } }, "state"],
  [{ state: " ", questions: { a: noul } }, "state"],
  [{ state: "s", questions: {} }, "questions"],
  [{ state: "s", questions: { a: noul }, model: "" }, "model"],
  [{ state: "s", questions: { a: "x" } }, "questions.a"],
  [{ state: "s", questions: { a: { type: "maybe", instructions: "q" } } }, "questions.a.type"],
  [{ state: "s", questions: { a: { type: "noul" } } }, "questions.a.instructions"],
  [{ state: "s", questions: { a: { type: "choice", instructions: "q", criteria: {} } } }, "questions.a.criteria"],
  [{ state: "s", questions: { a: { type: "score", instructions: "q", criteria: {} } } }, "questions.a.criteria"],
]) {
  test(`rejects bad ${path} without a request`, async () => {
    assert.match(validate(input), new RegExp(`^${path.replace(/\./g, "\\.")}:`));
    const r = await decide(input, { env: env(), fetch: noFetch });
    assert.equal(r.ok, false);
    assert.match(r.error, new RegExp(`Invalid drex_decide input. ${path.replace(/\./g, "\\.")}:`));
  });
}

test("missing key names the variable and sends nothing", async () => {
  const r = await decide(fixture("noul.request"), { env: { DREX_BASE_URL: base }, fetch: noFetch });
  assert.equal(r.ok, false);
  assert.match(r.error, /^DREX_API_KEY is not set/);
});

test("retries a 503, then succeeds", async () => {
  replies.push({ status: 503, body: "{}" }, { status: 200, body: JSON.stringify(fixture("noul.response")) });
  seen.length = 0;
  const waits = [];
  const r = await decide(fixture("noul.request"), { env: env(), sleep: async (ms) => waits.push(ms) });
  assert.equal(r.ok, true);
  assert.equal(seen.length, 2);
  assert.deepEqual(waits, [1000]);
});

test("gives up after two retries with 1 s then 2 s backoff", async () => {
  replies.push({ status: 502, body: "{}" }, { status: 502, body: "{}" }, { status: 502, body: "{}" });
  seen.length = 0;
  const waits = [];
  const r = await decide(fixture("noul.request"), { env: env(), sleep: async (ms) => waits.push(ms) });
  assert.equal(r.ok, false);
  assert.match(r.error, /HTTP 502\) after 2 retries/);
  assert.equal(seen.length, 3);
  assert.deepEqual(waits, [1000, 2000]);
});

test("429 honours Retry-After", async () => {
  replies.push({ status: 429, body: "{}", headers: { "retry-after": "3" } });
  replies.push({ status: 200, body: JSON.stringify(fixture("noul.response")) });
  const waits = [];
  const r = await decide(fixture("noul.request"), { env: env(), sleep: async (ms) => waits.push(ms) });
  assert.equal(r.ok, true);
  assert.deepEqual(waits, [3000]);
});

test("401 is not retried and never echoes the key", async () => {
  replies.push({ status: 401, body: JSON.stringify({ error: { type: "authentication_error", message: "bad" } }) });
  seen.length = 0;
  const r = await decide(fixture("noul.request"), { env: env(), sleep: noSleep });
  assert.deepEqual(r, { ok: false, error: "Drex rejected the API key" });
  assert.equal(seen.length, 1);
  assert.ok(!JSON.stringify(r).includes(KEY));
});

test("422 passes error.message through", async () => {
  const message = "questions.a.criteria: must be an object with options";
  replies.push({ status: 422, body: JSON.stringify({ error: { type: "invalid_request_error", message } }) });
  const r = await decide(fixture("choice.request"), { env: env(), sleep: noSleep });
  assert.deepEqual(r, { ok: false, error: `Drex rejected the request: ${message}` });
});

test("timeout counts as a retryable network error", async () => {
  const fetch = (_url, init) =>
    new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(new Error("aborted"))));
  const r = await decide(fixture("noul.request"), { env: env(), fetch, sleep: noSleep, timeoutMs: 10 });
  assert.equal(r.ok, false);
  assert.match(r.error, /timed out\) after 2 retries/);
});

test("cancellation aborts the request", async () => {
  const ctrl = new AbortController();
  const fetch = (_url, init) =>
    new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(new Error("aborted"))));
  const pending = decide(fixture("noul.request"), { env: env(), fetch, signal: ctrl.signal });
  ctrl.abort();
  assert.deepEqual(await pending, { ok: false, error: "drex_decide was cancelled" });
});

test("tools/call returns an error result instead of throwing", async () => {
  const out = await handle(
    { jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "drex_decide", arguments: {} } },
    { env: env() },
  );
  assert.equal(out.id, 7);
  assert.equal(out.result.isError, true);
  assert.match(out.result.content[0].text, /^drex_decide error: Invalid drex_decide input. state:/);
  const unknown = await handle({ jsonrpc: "2.0", id: 8, method: "nope" });
  assert.equal(unknown.error.code, -32601);
  assert.equal(await handle({ jsonrpc: "2.0", method: "notifications/initialized" }), null);
});

test("speaks MCP over stdio", async () => {
  const child = spawn(process.execPath, [new URL("../server.mjs", import.meta.url).pathname], {
    env: { PATH: process.env.PATH, DREX_API_KEY: KEY, DREX_BASE_URL: base },
    stdio: ["pipe", "pipe", "inherit"],
  });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const ask = async (msg) => {
    child.stdin.write(`${JSON.stringify(msg)}\n`);
    return JSON.parse((await lines.next()).value);
  };
  try {
    const init = await ask({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } },
    });
    assert.equal(init.result.protocolVersion, "2025-06-18");
    assert.deepEqual(init.result.serverInfo, { name: pkg.name, version: pkg.version });
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
    const list = await ask({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    assert.deepEqual(
      list.result.tools.map((t) => t.name),
      ["drex_decide"],
    );
    replies.push({ status: 200, body: JSON.stringify(fixture("mixed.response")) });
    const call = await ask({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "drex_decide", arguments: fixture("mixed.request") },
    });
    assert.equal(call.result.isError, false);
    const [summary, ...json] = call.result.content[0].text.split("\n");
    assert.equal(summary, summarize(fixture("mixed.response")));
    assert.deepEqual(JSON.parse(json.join("\n")), fixture("mixed.response"));
  } finally {
    child.kill();
  }
});

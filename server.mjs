#!/usr/bin/env node
// drex_decide as a stdio MCP server. Node 20+, no dependencies.
// The name and version it sends in X-Nace-Client come from the package.json next to this file. X-Nace-Agent is the
// name the MCP host gives itself (clientInfo.name), so Drex can tell which agent ran the call.
import { readFileSync, realpathSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));
export const CLIENT_ID = `${pkg.name.replace(/^@[^/]+\//, "")}/${pkg.version}`;
const DEFAULT_BASE_URL = "https://console.nace.ai";
const DEFAULT_MODEL = "drex-latest";
const TIMEOUT_MS = 60_000;
const MAX_RETRIES = 2;
const MAX_RETRY_AFTER_MS = 60_000;
const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
let hostAgent = null; // one stdio server serves one host

/** An MCP host's name as an X-Nace-Agent value: letters, digits and ._@+- only, at most 64; null when none is left. */
export function agentName(name) {
  if (typeof name !== "string") return null;
  return name.replace(/[^\w.@+-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64) || null;
}

export const TOOL = {
  name: "drex_decide",
  description:
    "Ask Drex, a decision model, to decide about a situation. Describe the situation in `state` and put one or " +
    "more questions in `questions` (keyed by your own ids). Drex returns calibrated probabilities per question: " +
    "a yes/no probability (noul), the chosen option with per-option probabilities (choice), or a score on your " +
    "scale (score). Use it for judgement calls such as routing, urgency, severity, risk or what to do next, " +
    "then act on the answer.",
  inputSchema: {
    type: "object",
    properties: {
      state: { type: "string", description: "Everything relevant about what to decide. Send it in full." },
      questions: {
        type: "object",
        description:
          'Question id (your choice) to question. At least one. A question is {"type":"noul","instructions":"yes/no ' +
          'question"}, or {"type":"choice","instructions":"...","criteria":{"option":"what it means"}}, or ' +
          '{"type":"score","instructions":"...","criteria":["level 0","level 1"]} (lowest level first).',
        additionalProperties: {
          type: "object",
          properties: {
            type: { type: "string", enum: ["noul", "choice", "score"] },
            instructions: { type: "string", description: "The question to answer about the state." },
            criteria: {
              description: "choice: object of option to meaning. score: array of level descriptions. Omit for noul.",
              anyOf: [
                { type: "object", additionalProperties: { type: "string" } },
                { type: "array", items: { type: "string" } },
              ],
            },
          },
          required: ["type", "instructions"],
        },
      },
      model: { type: "string", description: "Optional Drex model id. Defaults to DREX_MODEL, then drex-latest." },
    },
    required: ["state", "questions"],
  },
  annotations: { title: "Drex decision", readOnlyHint: true, openWorldHint: true },
};

const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const nonEmpty = (v) => typeof v === "string" && v.trim() !== "";

/** A message naming the offending path, or null when the input is fine. */
export function validate(input) {
  if (!isObject(input)) return "arguments: must be an object with `state` and `questions`";
  if (!nonEmpty(input.state)) return "state: must be a non-empty string";
  if (input.model != null && !nonEmpty(input.model)) return "model: must be a non-empty string when given";
  const questions = input.questions;
  if (!isObject(questions) || Object.keys(questions).length === 0) {
    return "questions: must contain at least one question";
  }
  for (const [id, q] of Object.entries(questions)) {
    const path = `questions.${id}`;
    if (!isObject(q)) return `${path}: must be an object`;
    if (!["noul", "choice", "score"].includes(q.type)) return `${path}.type: must be one of noul, choice, score`;
    if (!nonEmpty(q.instructions)) return `${path}.instructions: must be a non-empty string`;
    if (q.type === "choice" && !(isObject(q.criteria) && Object.keys(q.criteria).length > 0)) {
      return `${path}.criteria: must be a non-empty object of option to meaning`;
    }
    if (q.type === "score" && !(Array.isArray(q.criteria) && q.criteria.length > 0)) {
      return `${path}.criteria: must be a non-empty array of level descriptions`;
    }
  }
  return null;
}

/** One line such as `is_urgent: noul 0.977 | route: choice billing (0.958) | severity: score 2.13 (high)`. */
export function summarize(response) {
  const answers = isObject(response) && isObject(response.answers) ? response.answers : {};
  const parts = [];
  for (const [id, a] of Object.entries(answers)) {
    if (!isObject(a)) continue;
    if (a.type === "noul" && typeof a.noul === "number") {
      parts.push(`${id}: noul ${a.noul.toFixed(3)}`);
    } else if (a.type === "choice" && typeof a.choice === "string") {
      const conf = typeof a.confidence === "number" ? ` (${a.confidence.toFixed(3)})` : "";
      parts.push(`${id}: choice ${a.choice}${conf}`);
    } else if (a.type === "score" && typeof a.score === "number") {
      const legend = Array.isArray(a.legend) ? a.legend : [];
      const idx = Math.min(Math.max(Math.round(a.score), 0), legend.length - 1);
      parts.push(`${id}: score ${a.score.toFixed(2)}${legend.length ? ` (${legend[idx]})` : ""}`);
    } else {
      parts.push(`${id}: ${String(a.type ?? "unknown")}`);
    }
  }
  return parts.join(" | ");
}

function sleepFor(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error("aborted"));
    const onAbort = () => {
      clearTimeout(t);
      reject(new Error("aborted"));
    };
    const t = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function retryAfterMs(header) {
  if (!header) return null;
  const secs = Number(header);
  if (Number.isFinite(secs) && secs >= 0) return Math.min(secs * 1000, MAX_RETRY_AFTER_MS);
  const date = Date.parse(header);
  return Number.isNaN(date) ? null : Math.min(Math.max(date - Date.now(), 0), MAX_RETRY_AFTER_MS);
}

function apiMessage(body) {
  try {
    const msg = JSON.parse(body)?.error?.message;
    return typeof msg === "string" && msg !== "" ? msg : null;
  } catch {
    return null;
  }
}

/** Never throws. Resolves to {ok, summary, text, response} or {ok: false, error}. */
export async function decide(input, opts = {}) {
  try {
    const invalid = validate(input);
    if (invalid) return { ok: false, error: `Invalid drex_decide input. ${invalid}` };
    const env = opts.env ?? process.env;
    const key = (env.DREX_API_KEY ?? "").trim();
    if (!key) {
      return {
        ok: false,
        error: "DREX_API_KEY is not set. Create a key at https://console.nace.ai/dashboard under API Keys.",
      };
    }
    const base = (env.DREX_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, "");
    const model = input.model || env.DREX_MODEL || DEFAULT_MODEL;
    const doFetch = opts.fetch ?? fetch;
    const sleep = opts.sleep ?? sleepFor;
    const body = JSON.stringify({ model, state: input.state, questions: input.questions });
    const agent = "agent" in opts ? opts.agent : hostAgent;

    const attempt = async () => {
      const timeout = AbortSignal.timeout(opts.timeoutMs ?? TIMEOUT_MS);
      const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
      let res;
      let text;
      try {
        res = await doFetch(`${base}/v1/systemone`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
            Authorization: `Bearer ${key}`,
            "X-Nace-Client": CLIENT_ID,
            "User-Agent": CLIENT_ID,
            ...(agent && { "X-Nace-Agent": agent }),
          },
          body,
          signal,
        });
        text = await res.text();
      } catch (err) {
        if (opts.signal?.aborted) return { cancelled: true };
        const why = timeout.aborted ? "timed out" : (err?.message ?? "network error");
        return { retry: `Drex request failed (${why})` };
      }
      if (res.ok) {
        try {
          const response = JSON.parse(text);
          return { done: { ok: true, summary: summarize(response), text: text.trim(), response } };
        } catch {
          return { done: { ok: false, error: "Drex returned HTTP 200 with a body that is not JSON." } };
        }
      }
      if (res.status === 401) return { done: { ok: false, error: "Drex rejected the API key" } };
      if (res.status === 429) {
        return { retry: "Drex rate limit (HTTP 429)", waitMs: retryAfterMs(res.headers.get("retry-after")) };
      }
      if (res.status >= 500) return { retry: `Drex server error (HTTP ${res.status})` };
      const msg = apiMessage(text) ?? text.slice(0, 300);
      const label = res.status === 422 ? "Drex rejected the request" : `Drex returned HTTP ${res.status}`;
      return { done: { ok: false, error: `${label}: ${msg}` } };
    };

    let last = "";
    for (let n = 0; n <= MAX_RETRIES; n++) {
      const r = await attempt();
      if (r.done) return r.done;
      if (r.cancelled) return { ok: false, error: "drex_decide was cancelled" };
      last = r.retry;
      if (n === MAX_RETRIES) break;
      try {
        await sleep(r.waitMs ?? 1000 * 2 ** n, opts.signal);
      } catch {
        return { ok: false, error: "drex_decide was cancelled" };
      }
    }
    return { ok: false, error: `${last} after ${MAX_RETRIES} retries` };
  } catch (err) {
    return { ok: false, error: `drex_decide failed: ${err?.message ?? err}` };
  }
}

/** The JSON-RPC reply to one MCP message, or null for a notification. */
export async function handle(msg, opts = {}) {
  const reply = (result) => ({ jsonrpc: "2.0", id: msg.id, result });
  const fail = (code, message) => ({ jsonrpc: "2.0", id: msg.id ?? null, error: { code, message } });
  if (!isObject(msg) || typeof msg.method !== "string") return fail(-32600, "Invalid request");
  // The host names itself in initialize, or in _meta on newer protocol versions.
  const info = msg.params?.clientInfo ?? msg.params?._meta?.["io.modelcontextprotocol/clientInfo"];
  if (typeof info?.name === "string") hostAgent = agentName(info.name);
  if (msg.id === undefined) return null;
  switch (msg.method) {
    case "initialize": {
      const asked = msg.params?.protocolVersion;
      return reply({
        protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: { name: pkg.name, version: pkg.version },
      });
    }
    case "ping":
      return reply({});
    case "tools/list":
      return reply({ tools: [TOOL] });
    case "tools/call": {
      if (msg.params?.name !== TOOL.name) return fail(-32602, `Unknown tool: ${msg.params?.name}`);
      const r = await decide(msg.params.arguments ?? {}, opts);
      const text = r.ok ? `${r.summary}\n${r.text}` : `drex_decide error: ${r.error}`;
      return reply({ content: [{ type: "text", text }], isError: !r.ok });
    }
    default:
      return fail(-32601, `Method not found: ${msg.method}`);
  }
}

/** Newline-delimited JSON-RPC on stdin and stdout, as the MCP stdio transport defines it. */
export function serve(input = process.stdin, output = process.stdout) {
  const inFlight = new Map();
  const write = (m) => m && output.write(`${JSON.stringify(m)}\n`);
  createInterface({ input }).on("line", async (line) => {
    if (!line.trim()) return;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return write({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
    }
    if (msg?.method === "notifications/cancelled") return inFlight.get(msg.params?.requestId)?.abort();
    const ctrl = new AbortController();
    if (msg?.id !== undefined) inFlight.set(msg.id, ctrl);
    try {
      const out = await handle(msg, { signal: ctrl.signal });
      if (!ctrl.signal.aborted) write(out); // MCP: no reply to a cancelled request
    } finally {
      inFlight.delete(msg?.id);
    }
  });
}

const entry = process.argv[1] && realpathSync(process.argv[1]);
if (entry === fileURLToPath(import.meta.url)) serve();

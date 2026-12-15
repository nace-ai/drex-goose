<a href="https://nace.ai"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/nace-ai/drex-goose/main/docs/assets/hero-dark.gif">
  <img src="https://raw.githubusercontent.com/nace-ai/drex-goose/main/docs/assets/hero-light.gif" alt="Drex for Goose, by Nace.AI: decisions your agent can branch on. Animated: the user tells Goose a prod migration failed halfway. The model calls drex_decide with the deploy log as state and two questions, and Drex answers in 196 ms: next_action, page the on-call DBA at 0.680; severity, a score of 2.58 (critical). Each answer is a bar per option. The session is scripted; Drex's numbers are a real drex-max-v2 response.">
</picture></a>

[![Discord: nace-ai](https://img.shields.io/badge/-nace--ai-0c9c78?labelColor=12120f&style=flat-square&logo=discord&logoColor=white)](https://discord.com/invite/nace-ai)
[![X: @NaceAI](https://img.shields.io/badge/-%40NaceAI-0c9c78?labelColor=12120f&style=flat-square&logo=x&logoColor=white)](https://x.com/NaceAI)
[![LinkedIn: Nace AI](https://img.shields.io/badge/-Nace_AI-0c9c78?labelColor=12120f&style=flat-square&logo=data:image/svg%2Bxml;base64,PHN2ZyByb2xlPSJpbWciIHZpZXdCb3g9IjAgMCAyNCAyNCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48dGl0bGU%2BTGlua2VkSW48L3RpdGxlPjxwYXRoIGZpbGw9IndoaXRlIiBkPSJNMjAuNDQ3IDIwLjQ1MmgtMy41NTR2LTUuNTY5YzAtMS4zMjgtLjAyNy0zLjAzNy0xLjg1Mi0zLjAzNy0xLjg1MyAwLTIuMTM2IDEuNDQ1LTIuMTM2IDIuOTM5djUuNjY3SDkuMzUxVjloMy40MTR2MS41NjFoLjA0NmMuNDc3LS45IDEuNjM3LTEuODUgMy4zNy0xLjg1IDMuNjAxIDAgNC4yNjcgMi4zNyA0LjI2NyA1LjQ1NXY2LjI4NnpNNS4zMzcgNy40MzNjLTEuMTQ0IDAtMi4wNjMtLjkyNi0yLjA2My0yLjA2NSAwLTEuMTM4LjkyLTIuMDYzIDIuMDYzLTIuMDYzIDEuMTQgMCAyLjA2NC45MjUgMi4wNjQgMi4wNjMgMCAxLjEzOS0uOTI1IDIuMDY1LTIuMDY0IDIuMDY1em0xLjc4MiAxMy4wMTlIMy41NTVWOWgzLjU2NHYxMS40NTJ6TTIyLjIyNSAwSDEuNzcxQy43OTIgMCAwIC43NzQgMCAxLjcyOXYyMC41NDJDMCAyMy4yMjcuNzkyIDI0IDEuNzcxIDI0aDIwLjQ1MUMyMy4yIDI0IDI0IDIzLjIyNyAyNCAyMi4yNzFWMS43MjlDMjQgLjc3NCAyMy4yIDAgMjIuMjIyIDBoLjAwM3oiLz48L3N2Zz4%3D)](https://www.linkedin.com/company/nace-ai/)

A [Goose](https://github.com/aaif-goose/goose) extension that adds `drex_decide`, a tool the model calls to get
calibrated decisions from Drex: a yes/no probability, a pick from options, or a score on a scale. It is a stdio MCP
server on npm, `@nace-ai/drex-goose`, with no dependencies.

[Drex](https://nace.ai) is Nace's decision model. It is a top-3 decision model in the world right now ([Artificial Analysis](https://x.com/ArtificialAnlys/status/2132500597731676480)).

Get a key by signing in at https://console.nace.ai/dashboard and creating one under **API Keys**. New accounts get $5 of credit.

## Install

**Goose Desktop:** open this link, then paste your key into `DREX_API_KEY` when Goose asks:

```
goose://extension?cmd=npx&arg=-y&arg=%40nace-ai%2Fdrex-goose&id=drex&name=Drex&description=Calibrated%20decisions%20from%20Drex%2C%20Nace%27s%20decision%20model&env=DREX_API_KEY%3DYour%20Nace%20API%20key&timeout=120
```

**Goose CLI:** run `goose configure`, choose **Add Extension**, then **Command-line Extension**, and enter:

- name: `drex`
- command: `npx -y @nace-ai/drex-goose`
- timeout: `120`
- environment variable: `DREX_API_KEY`, your key

Or add it to `~/.config/goose/config.yaml` and export `DREX_API_KEY` in the shell that starts Goose:

```yaml
extensions:
  drex:
    name: drex
    type: stdio
    cmd: npx
    args: [-y, "@nace-ai/drex-goose"]
    enabled: true
    timeout: 120
```

For one session only: `goose session --with-extension "npx -y @nace-ai/drex-goose"`.

Then ask for a judgement call, for example: *"Use drex_decide: is this stack trace a regression or a flaky test?"*
[`docs/evidence.md`](docs/evidence.md) has one real call from inside Goose.

## The tool

`drex_decide` takes a `state` (the situation, sent in full) and one or more `questions`, keyed by ids you choose:

| Type | Question | Answer |
|---|---|---|
| `noul` | `{"type":"noul","instructions":"Is this urgent?"}` | the probability of yes |
| `choice` | `{"type":"choice","instructions":"Which team?","criteria":{"billing":"...","tech":"..."}}` | the option, with per-option probabilities |
| `score` | `{"type":"score","instructions":"How severe?","criteria":["low","medium","high"]}` | a score on the scale, lowest level first |

The result is a one-line summary, then Drex's full response as JSON:

```
is_urgent: noul 0.989 | route: choice billing (0.980) | severity: score 2.22 (high)
{"model":"drex-max-v2","answers":{...},"usage":{...},"request_id":"req_..."}
```

Errors (a bad input, a missing or rejected key, rate limits after two retries) come back as an error result, so the
agent keeps going. The shared contract is [`SPEC.md`](https://github.com/nace-ai/drex-agent-tools/blob/main/SPEC.md)
in `nace-ai/drex-agent-tools`; `test/` replays its fixtures.

## Configuration

| Variable | Default | |
|---|---|---|
| `DREX_API_KEY` | (required) | your Nace API key |
| `DREX_MODEL` | `drex-latest` | the model when the call names none |
| `DREX_BASE_URL` | `https://console.nace.ai` | the API host |


## What it sends

Each call is one `POST https://console.nace.ai/v1/systemone` with your key, the `state` and the `questions`, and
nothing else from your session. It names itself with `X-Nace-Client: drex-goose/<version>`, so its usage shows up as
its own channel, and passes on the name your MCP host gives itself as `X-Nace-Agent` (Goose CLI sends `goose-cli`), so
Drex can tell which agent made the call.

## Limits

- Requires Node.js 20.3 or later, for `npx`.
- The model decides when to call `drex_decide`; nothing calls it automatically.

## Development

```bash
npm test                                                  # no dependencies to install
goose session --with-extension "node $PWD/server.mjs"     # use this checkout in Goose
```

To release, bump `version` in `package.json` and both versions in `server.json` (a test checks they match), run
`npm publish`, then `mcp-publisher publish` to update the [MCP Registry](https://registry.modelcontextprotocol.io) entry
`ai.nace/drex-goose`.

## Support

For questions or support, reach out in the Nace Discord: https://discord.com/invite/nace-ai

X: https://x.com/NaceAI

LinkedIn: https://www.linkedin.com/company/nace-ai/

## License

Apache-2.0

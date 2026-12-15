// The npm package Goose runs with `npx -y @nace-ai/drex-goose`, and the install link in the README.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
const pkg = JSON.parse(read("package.json"));

test("the bin is server.mjs and ships in the package", () => {
  assert.deepEqual(pkg.bin, { "drex-goose": "server.mjs" });
  assert.ok(pkg.files.includes("server.mjs"));
  assert.match(read("server.mjs"), /^#!\/usr\/bin\/env node\n/);
});

test("the README's goose:// link installs this package with npx", () => {
  const link = read("README.md").match(/goose:\/\/extension\?\S+/)[0];
  const params = new URL(link).searchParams;
  assert.equal(params.get("cmd"), "npx");
  assert.deepEqual(params.getAll("arg"), ["-y", pkg.name]);
  assert.equal(params.get("id"), "drex");
  assert.deepEqual(params.getAll("env"), ["DREX_API_KEY=Your Nace API key"]);
});

test("server.json names this package and version, as the MCP Registry requires", () => {
  const pkg = JSON.parse(read("package.json"));
  const server = JSON.parse(read("server.json"));
  assert.equal(pkg.mcpName, server.name);
  assert.equal(server.version, pkg.version);
  assert.deepEqual([server.packages[0].identifier, server.packages[0].version], [pkg.name, pkg.version]);
});

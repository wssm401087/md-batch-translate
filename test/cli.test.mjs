import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const binary = path.join(root, "bin", "md-batch-translate.mjs");

function run(args, { cwd, env = {} }) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [binary, ...args], {
      cwd,
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

test("CLI translates Markdown end-to-end, retries a 429, preserves code and reuses cache", async (t) => {
  const work = await fs.mkdtemp(path.join(os.tmpdir(), "md-batch-translate-test-"));
  const docs = path.join(work, "docs");
  await fs.mkdir(docs);
  const source = [
    "# Hello World",
    "",
    "Use `npm test` and read [the docs](https://example.com/hello).",
    "",
    "```js",
    "const hello = 'Hello World';",
    "```",
    "",
  ].join("\n");
  await fs.writeFile(path.join(docs, "guide.md"), source, "utf8");

  let requests = 0;
  let sawAuth = false;
  const server = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    requests += 1;
    sawAuth = req.headers.authorization === "Bearer test-key";
    if (requests === 1) {
      res.writeHead(429, { "Content-Type": "application/json", "Retry-After": "0" });
      res.end('{"error":{"message":"mock rate limit"}}');
      return;
    }
    const parsed = JSON.parse(body);
    const masked = parsed.messages[1].content;
    let translated = masked
      .replaceAll("Hello World", "你好 世界")
      .replaceAll("Hello", "你好")
      .replaceAll("World", "世界")
      .replaceAll("Use", "使用")
      .replaceAll("read", "阅读");
    const response = {
      id: "mock",
      model: parsed.model,
      choices: [{ message: { role: "assistant", content: translated }, finish_reason: "stop" }],
      usage: { prompt_tokens: 30, completion_tokens: 20, total_tokens: 50 },
    };
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(response));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(work, { recursive: true, force: true });
  });
  const address = server.address();
  const env = {
    AI_API_KEY: "test-key",
    AI_BASE_URL: `http://127.0.0.1:${address.port}/v1`,
    AI_MODEL: "mock-model",
  };

  const first = await run(["docs", "--out", "out1", "--target", "zh-CN", "--retry-base-ms", "5", "--retries", "1"], { cwd: work, env });
  assert.equal(first.code, 0, first.stderr + first.stdout);
  assert.equal(sawAuth, true);
  const output = await fs.readFile(path.join(work, "out1", "guide.zh-CN.md"), "utf8");
  assert.match(output, /^# 你好 世界/);
  assert.match(output, /使用 `npm test` 并?.*阅读/);
  assert.match(output, /\[.*\]\(https:\/\/example\.com\/hello\)/);
  assert.match(output, /```js\nconst hello = 'Hello World';\n```/);
  // One 429 followed by two successful prose chunks (heading and paragraph).
  assert.equal(requests, 3);

  const second = await run(["docs", "--out", "out2", "--target", "zh-CN"], { cwd: work, env });
  assert.equal(second.code, 0, second.stderr + second.stdout);
  assert.equal(requests, 3, "second run should be served entirely from cache");
  const cachedOutput = await fs.readFile(path.join(work, "out2", "guide.zh-CN.md"), "utf8");
  assert.equal(cachedOutput, output);
  assert.match(second.stdout, /2 cache hit/);
});

test("estimate-only works without credentials and does not perform network calls", async (t) => {
  const work = await fs.mkdtemp(path.join(os.tmpdir(), "md-batch-translate-estimate-"));
  t.after(() => fs.rm(work, { recursive: true, force: true }));
  await fs.writeFile(path.join(work, "a.md"), "# Title\n\nSome text.\n", "utf8");
  const cleanEnv = { ...process.env };
  delete cleanEnv.AI_API_KEY;
  delete cleanEnv.AI_BASE_URL;
  delete cleanEnv.AI_MODEL;
  const result = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [binary, "a.md", "--out", "out", "--target", "zh-CN", "--estimate-only", "--input-price", "0.6", "--output-price", "1.8"], {
      cwd: work, env: cleanEnv, stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /Estimate: 1 file\(s\), 2 translatable chunk/);
  assert.match(result.stdout, /Rough cost/);
});

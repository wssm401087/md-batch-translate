#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { ApiError, chatCompletion } from "./client.mjs";
import { PlaceholderError, maskText, rebuild, restoreText, safeTargetSuffix, splitMarkdown, targetLanguageName } from "./text.mjs";

const VERSION = "0.1.0";
const CACHE_VERSION = 1;
const SUPPORTED = new Set([".md", ".markdown", ".mdx", ".txt"]);
const PROMPT_VERSION = "md-batch-translate-translate-v1";

export class UsageError extends Error {}

const HELP = `md-batch-translate ${VERSION}

Batch-translate Markdown or plain text with any OpenAI-compatible Chat Completions API.
Fenced code blocks and inline code stay intact. Results are cached and resumable.

USAGE
  md-batch-translate <file-or-directory> --out <directory> --target <language> [options]

REQUIRED FOR REAL API CALLS
  AI_API_KEY=<key>         Read only from the environment (never pass in argv)

PROVIDER OPTIONS
  --base-url <url>         Or env AI_BASE_URL, e.g. https://mysuanli.top/v1
  --model <name>           Or env AI_MODEL, e.g. gpt-6.1-sol or deepseek-v4.1-flash
  --max-tokens <n>         Optional output cap; leave unset if the provider rejects it
  --temperature <number>   Optional; omitted by default for broad compatibility

TRANSLATION OPTIONS
  -t, --target <language>  zh-CN, English, Japanese, ... (also --to)
  -o, --out <directory>    Output directory; finished files are never overwritten without --force
  --glossary <json-file>   {"source term":"preferred translation"}   (exact, case-sensitive)
  --max-chars <n>          Soft maximum characters per text chunk (default 6000)
  --concurrency <n>        Parallel requests (default 3)
  --force                  Overwrite existing output files (cache is still reused)

RELIABILITY OPTIONS
  --cache-dir <dir>        Default .md-translate-cache; use --no-cache to disable reads/writes
  --no-cache               Do not read or write the translation cache
  --retries <n>            Retries for timeouts, 429 and 5xx (default 3)
  --timeout-ms <n>         Per-request timeout (default 120000)
  --retry-base-ms <n>      Exponential backoff base (default 800)

PREVIEW
  --estimate-only          No API calls; print chunk count and rough token/cost estimates
  --input-price <n>        Optional CNY per million input tokens, for estimates and final cost
  --output-price <n>       Optional CNY per million output tokens, for estimates and final cost
  --quiet                  Less progress output
  -h, --help
  -v, --version

EXAMPLES
  AI_API_KEY=sk-xxx AI_BASE_URL=https://mysuanli.top/v1 AI_MODEL=gpt-6.1-sol \\
    md-batch-translate ./docs --out ./docs-zh --target zh-CN

  md-batch-translate ./docs --out ./docs-zh --target zh-CN --estimate-only

AI_API_KEY is intentionally environment-only so it does not appear in shell history.
`;

function parseNumber(value, name, { integer = false, min = -Infinity, allowNegative = false } = {}) {
  const number = Number(value);
  if (!Number.isFinite(number) || (integer && !Number.isInteger(number)) || number < min || (!allowNegative && number < 0)) {
    throw new UsageError(`${name} requires ${integer ? "an integer" : "a number"}${Number.isFinite(min) ? ` >= ${min}` : ""}.`);
  }
  return number;
}

export function parseArgs(argv, env = process.env) {
  const options = {
    input: null,
    out: null,
    target: null,
    baseUrl: env.AI_BASE_URL || null,
    apiKey: env.AI_API_KEY || null,
    model: env.AI_MODEL || null,
    temperature: null,
    maxTokens: null,
    glossaryPath: null,
    maxChars: 6000,
    concurrency: 3,
    force: false,
    cacheDir: ".md-translate-cache",
    useCache: true,
    retries: 3,
    timeoutMs: 120000,
    retryBaseMs: 800,
    estimateOnly: false,
    inputPrice: null,
    outputPrice: null,
    quiet: false,
    help: false,
    version: false,
  };
  const valueFlags = new Set([
    "-t", "--target", "--to", "-o", "--out", "--base-url", "--model", "--max-tokens", "--temperature",
    "--glossary", "--max-chars", "--concurrency", "--cache-dir", "--retries", "--timeout-ms",
    "--retry-base-ms", "--input-price", "--output-price",
  ]);
  for (let i = 0; i < argv.length; i++) {
    let arg = argv[i];
    let inlineValue = null;
    if (arg.startsWith("--") && arg.includes("=")) {
      const at = arg.indexOf("=");
      inlineValue = arg.slice(at + 1);
      arg = arg.slice(0, at);
    }
    const take = () => {
      if (inlineValue !== null) return inlineValue;
      if (i + 1 >= argv.length) throw new UsageError(`Missing value for ${arg}.`);
      return argv[++i];
    };
    if (!arg.startsWith("-") || arg === "-") {
      if (options.input) throw new UsageError("Only one input file or directory is accepted per run.");
      options.input = arg;
      continue;
    }
    if (arg === "-h" || arg === "--help") options.help = true;
    else if (arg === "-v" || arg === "--version") options.version = true;
    else if (arg === "--force") options.force = true;
    else if (arg === "--no-cache") options.useCache = false;
    else if (arg === "--estimate-only") options.estimateOnly = true;
    else if (arg === "--quiet") options.quiet = true;
    else if (arg === "-t" || arg === "--target" || arg === "--to") options.target = take();
    else if (arg === "-o" || arg === "--out") options.out = take();
    else if (arg === "--base-url") options.baseUrl = take();
    else if (arg === "--model") options.model = take();
    else if (arg === "--glossary") options.glossaryPath = take();
    else if (arg === "--cache-dir") options.cacheDir = take();
    else if (arg === "--max-tokens") options.maxTokens = parseNumber(take(), arg, { integer: true, min: 1 });
    else if (arg === "--temperature") options.temperature = parseNumber(take(), arg, { min: 0 });
    else if (arg === "--max-chars") options.maxChars = parseNumber(take(), arg, { integer: true, min: 300 });
    else if (arg === "--concurrency") options.concurrency = parseNumber(take(), arg, { integer: true, min: 1 });
    else if (arg === "--retries") options.retries = parseNumber(take(), arg, { integer: true, min: 0 });
    else if (arg === "--timeout-ms") options.timeoutMs = parseNumber(take(), arg, { integer: true, min: 1000 });
    else if (arg === "--retry-base-ms") options.retryBaseMs = parseNumber(take(), arg, { integer: true, min: 0 });
    else if (arg === "--input-price") options.inputPrice = parseNumber(take(), arg, { min: 0 });
    else if (arg === "--output-price") options.outputPrice = parseNumber(take(), arg, { min: 0 });
    else if (valueFlags.has(arg)) throw new UsageError(`Unsupported form for ${arg}.`);
    else throw new UsageError(`Unknown option: ${arg}. Run with --help for usage.`);
  }
  return options;
}

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

async function loadGlossary(filePath) {
  if (!filePath) return {};
  let parsed;
  try {
    parsed = JSON.parse(await fs.readFile(path.resolve(filePath), "utf8"));
  } catch (error) {
    throw new UsageError(`Could not read glossary ${filePath}: ${error.message}`);
  }
  if (!parsed || Array.isArray(parsed) || typeof parsed !== "object") {
    throw new UsageError("Glossary must be a JSON object mapping source terms to preferred translations.");
  }
  for (const [key, value] of Object.entries(parsed)) {
    if (!key || typeof value !== "string") throw new UsageError("Every glossary value must be a string and every key non-empty.");
  }
  return parsed;
}

async function collectFiles(inputPath, outDir, cacheDir) {
  const absoluteInput = path.resolve(inputPath);
  const stat = await fs.stat(absoluteInput).catch(() => null);
  if (!stat) throw new UsageError(`Input does not exist: ${inputPath}`);
  const files = [];
  if (stat.isFile()) {
    if (!SUPPORTED.has(path.extname(absoluteInput).toLowerCase())) {
      throw new UsageError(`Unsupported input extension. Supported: ${[...SUPPORTED].join(", ")}`);
    }
    files.push({ source: absoluteInput, relative: path.basename(absoluteInput) });
    return files;
  }
  if (!stat.isDirectory()) throw new UsageError("Input must be a regular file or directory.");

  const absoluteOut = path.resolve(outDir);
  const absoluteCache = cacheDir ? path.resolve(cacheDir) : null;
  async function walk(directory) {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        if ([".git", "node_modules", ".md-translate-cache"].includes(entry.name)) continue;
        if (full === absoluteOut || full === absoluteCache) continue;
        await walk(full);
      } else if (entry.isFile() && SUPPORTED.has(path.extname(entry.name).toLowerCase())) {
        files.push({ source: full, relative: path.relative(absoluteInput, full) });
      }
    }
  }
  await walk(absoluteInput);
  return files;
}

function outputPathFor(outDir, relative, target) {
  const parsed = path.parse(relative);
  return path.join(outDir, parsed.dir, `${parsed.name}.${safeTargetSuffix(target)}${parsed.ext}`);
}

function cacheKey({ endpoint, model, target, glossary, promptVersion, text }) {
  return sha256(JSON.stringify({ version: CACHE_VERSION, endpoint, model, target, promptVersion, glossary, text }));
}

function formatNumber(value) {
  return new Intl.NumberFormat("zh-CN").format(value);
}

function costString(usage, options) {
  if (options.inputPrice === null && options.outputPrice === null) return null;
  const inputCost = ((usage.prompt_tokens ?? 0) * (options.inputPrice ?? 0)) / 1e6;
  const outputCost = ((usage.completion_tokens ?? 0) * (options.outputPrice ?? 0)) / 1e6;
  return (inputCost + outputCost).toFixed(4);
}

function addUsage(total, usage) {
  if (!usage) return;
  for (const field of ["prompt_tokens", "completion_tokens", "total_tokens"]) {
    if (Number.isFinite(usage[field])) total[field] = (total[field] ?? 0) + usage[field];
  }
}

function roughEstimate(segments, options) {
  const chunks = segments.filter((segment) => segment.type === "text");
  const sourceChars = chunks.reduce((sum, segment) => sum + segment.text.length, 0);
  // Deliberately labelled rough: tokenizer differences can easily exceed 2x.
  const inputTokens = chunks.reduce((sum, segment) => sum + Math.ceil(segment.text.length / 4) + 140, 0);
  const outputTokens = Math.ceil(sourceChars / 3);
  const priced = options.inputPrice !== null || options.outputPrice !== null;
  const estimatedCost = (inputTokens * (options.inputPrice ?? 0) + outputTokens * (options.outputPrice ?? 0)) / 1e6;
  return { chunks: chunks.length, sourceChars, inputTokens, outputTokens, priced, estimatedCost };
}

function buildMessages(masked, language) {
  return [
    {
      role: "system",
      content:
        `You are a careful professional translator. Translate the user's Markdown/text faithfully into ${language}. ` +
        "Preserve Markdown headings, lists, tables, emphasis, line breaks and punctuation style as appropriate. " +
        "Tokens such as __KEEP_0__ are protected placeholders: copy every placeholder verbatim, exactly once, and never translate, explain or wrap it. " +
        "Do not add notes, explanations, or an outer code fence. Output only the translation.",
    },
    { role: "user", content: masked },
  ];
}

async function readJsonIfExists(filePath) {
  try {
    return JSON.parse(await fs.readFile(filePath, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    return null;
  }
}

async function writeJsonAtomic(filePath, value) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(temporary, JSON.stringify(value), "utf8");
  await fs.rename(temporary, filePath);
}

async function writeTextAtomic(filePath, value) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(temporary, value, "utf8");
  await fs.rename(temporary, filePath);
}

async function runTranslation(options, log) {
  if (!options.input) throw new UsageError("Missing input file or directory.");
  if (!options.out) throw new UsageError("Missing --out directory.");
  if (!options.target) throw new UsageError("Missing --target language.");
  if (!options.estimateOnly) {
    if (!options.baseUrl) throw new UsageError("Missing AI_BASE_URL or --base-url.");
    if (!options.model) throw new UsageError("Missing AI_MODEL or --model.");
    if (!options.apiKey) throw new UsageError("Missing AI_API_KEY in the environment.");
  }

  const glossary = await loadGlossary(options.glossaryPath);
  const glossaryText = JSON.stringify(Object.keys(glossary).sort().map((key) => [key, glossary[key]]));
  const outDir = path.resolve(options.out);
  const cacheDir = options.useCache ? path.resolve(options.cacheDir) : null;
  const files = await collectFiles(options.input, outDir, cacheDir);
  const language = targetLanguageName(options.target);
  const endpoint = options.baseUrl ? new URL(options.baseUrl.replace(/\/+$/, "") + (/\/chat\/completions$/i.test(options.baseUrl) ? "" : "/chat/completions")).href : null;
  const stats = {
    filesFound: files.length, filesWritten: 0, filesSkipped: 0, filesFailed: 0,
    chunksTotal: 0, apiCalls: 0, cacheHits: 0, chunkFailures: 0,
    usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
  };

  if (files.length === 0) {
    log("No supported files found.");
    return stats;
  }

  if (options.estimateOnly) {
    let total = { chunks: 0, sourceChars: 0, inputTokens: 0, outputTokens: 0, priced: options.inputPrice !== null || options.outputPrice !== null, estimatedCost: 0 };
    for (const file of files) {
      const source = await fs.readFile(file.source, "utf8");
      const estimate = roughEstimate(splitMarkdown(source, options.maxChars), options);
      for (const key of ["chunks", "sourceChars", "inputTokens", "outputTokens", "estimatedCost"]) total[key] += estimate[key];
    }
    log(`Estimate: ${files.length} file(s), ${total.chunks} translatable chunk(s), ${formatNumber(total.sourceChars)} characters.`);
    log(`Rough tokens: input ${formatNumber(total.inputTokens)}, output ${formatNumber(total.outputTokens)}.`);
    if (total.priced) log(`Rough cost at supplied prices: ¥${total.estimatedCost.toFixed(4)}. Tokenizer differences can be large; this is not a billing guarantee.`);
    return stats;
  }

  await fs.mkdir(outDir, { recursive: true });
  if (cacheDir) await fs.mkdir(cacheDir, { recursive: true });

  for (const file of files) {
    const destination = outputPathFor(outDir, file.relative, options.target);
    if (!options.force) {
      try {
        await fs.access(destination);
        stats.filesSkipped += 1;
        log(`[skip] ${file.relative} -> ${path.relative(process.cwd(), destination)} already exists (use --force to overwrite).`);
        continue;
      } catch {
        // Destination does not exist yet.
      }
    }

    const source = await fs.readFile(file.source, "utf8");
    const segments = splitMarkdown(source, options.maxChars);
    const jobs = [];
    for (let i = 0; i < segments.length; i++) if (segments[i].type === "text") jobs.push({ index: i, text: segments[i].text });
    stats.chunksTotal += jobs.length;
    const translations = new Map();
    let failures = 0;
    let cursor = 0;

    async function worker() {
      while (true) {
        const job = jobs[cursor++];
        if (!job) return;
        const { masked, tokens } = maskText(job.text, glossary);
        const key = cacheKey({ endpoint, model: options.model, target: options.target, glossary: glossaryText, promptVersion: PROMPT_VERSION, text: job.text });
        const cacheFile = cacheDir ? path.join(cacheDir, `${key}.json`) : null;
        try {
          if (cacheFile) {
            const cached = await readJsonIfExists(cacheFile);
            if (cached && cached.version === CACHE_VERSION && typeof cached.translation === "string") {
              translations.set(job.index, cached.translation);
              stats.cacheHits += 1;
              continue;
            }
          }
          let translation = null;
          let lastError = null;
          for (let attempt = 0; attempt < 2; attempt++) {
            stats.apiCalls += 1;
            const response = await chatCompletion({
              baseUrl: options.baseUrl, apiKey: options.apiKey, model: options.model,
              messages: buildMessages(masked, language), temperature: options.temperature,
              maxTokens: options.maxTokens, timeoutMs: options.timeoutMs, retries: options.retries, retryBaseMs: options.retryBaseMs,
            });
            addUsage(stats.usage, response.usage);
            try {
              translation = restoreText(response.content, tokens);
              if (translation.trim() === "") throw new PlaceholderError("The model returned an empty translation.");
              break;
            } catch (error) {
              lastError = error;
            }
          }
          if (translation === null) throw lastError ?? new Error("Translation failed.");
          translations.set(job.index, translation);
          if (cacheFile) await writeJsonAtomic(cacheFile, { version: CACHE_VERSION, translation, usage: null, createdAt: new Date().toISOString() });
        } catch (error) {
          failures += 1;
          stats.chunkFailures += 1;
          const hint = error instanceof ApiError && error.status === 429 ? " Upstream rate/quota limit; retry later." : "";
          log(`[error] ${file.relative} chunk ${job.index + 1}: ${error.message}${hint}`);
        }
      }
    }

    await Promise.all(Array.from({ length: Math.min(options.concurrency, Math.max(jobs.length, 1)) }, () => worker()));
    if (failures > 0) {
      stats.filesFailed += 1;
      log(`[fail] ${file.relative}: ${failures} chunk(s) failed. Output was not written; successful chunks are cached for resume.`);
      continue;
    }
    const output = rebuild(segments, translations);
    await writeTextAtomic(destination, output);
    stats.filesWritten += 1;
    log(`[ok] ${file.relative} -> ${path.relative(process.cwd(), destination)} (${jobs.length} chunk(s))`);
  }

  log(`Done: ${stats.filesWritten} written, ${stats.filesSkipped} skipped, ${stats.filesFailed} failed; ${stats.chunksTotal} chunk(s), ${stats.apiCalls} API call(s), ${stats.cacheHits} cache hit(s).`);
  log(`Actual reported usage: input ${formatNumber(stats.usage.prompt_tokens)}, output ${formatNumber(stats.usage.completion_tokens)} tokens.`);
  const cost = costString(stats.usage, options);
  if (cost !== null) log(`Estimated cost at supplied prices: ¥${cost}.`);
  return stats;
}

export async function runCli(argv, { env = process.env, stdout = process.stdout, stderr = process.stderr } = {}) {
  try {
    const options = parseArgs(argv, env);
    if (options.help) {
      stdout.write(HELP);
      return 0;
    }
    if (options.version) {
      stdout.write(`${VERSION}\n`);
      return 0;
    }
    const log = options.quiet ? () => {} : (line) => stdout.write(`${line}\n`);
    const stats = await runTranslation(options, log);
    if (options.estimateOnly) return 0;
    return stats.filesFailed > 0 ? 1 : 0;
  } catch (error) {
    if (error instanceof UsageError) {
      stderr.write(`Error: ${error.message}\nRun with --help for usage.\n`);
      return 2;
    }
    stderr.write(`Error: ${error.message}\n`);
    return 1;
  }
}

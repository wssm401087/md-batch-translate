#!/usr/bin/env node
/**
 * Minimal reproducible smoke benchmark for the free GPT group.
 * Usage:
 *   AI_API_KEY=... node run-benchmark.mjs ./results.json
 * Optional: AI_BASE_URL (default https://mysuanli.top/v1)
 *           BENCH_MODELS (comma-separated, default gpt-6-astra,gpt-6.1-sol)
 *
 * The API key is read only from the environment and is never written to output.
 */
import fs from "node:fs/promises";

const baseUrl = (process.env.AI_BASE_URL || "https://mysuanli.top/v1").replace(/\/+$/, "");
const apiKey = process.env.AI_API_KEY;
const models = (process.env.BENCH_MODELS || "gpt-6-astra,gpt-6.1-sol").split(",").map((s) => s.trim()).filter(Boolean);
if (!apiKey) {
  console.error("Missing AI_API_KEY.");
  process.exit(2);
}

const tasks = [
  {
    id: "extract_json",
    title: "中文评论结构化提取",
    prompt:
      "你是数据提取器。把下面的商品评论提取为严格 JSON，只输出 JSON，不要 Markdown：字段 sentiment（positive/negative/mixed）、topics（数组，最多3项）、urgent（布尔值）。评论：物流很快，包装完好，但电池半天就没电了，客服也一直没回复。",
    rubric: "合法 JSON；sentiment=mixed；topics 覆盖物流/电池/客服；urgent=false。",
  },
  {
    id: "math_discount",
    title: "先涨后降的百分比计算",
    prompt: "一家店先把商品涨价20%，再按涨价后的价格打八折。最后价格相对原价是涨还是跌？涨跌百分之几？只需给出结论和一行算式，不要解释。",
    rubric: "最终价格为原价的96%，即下跌4%；结论与算式一致。",
  },
  {
    id: "python_empty_list",
    title: "Python 边界问题与最小修复",
    prompt:
      "下面函数有什么边界问题？请给出最小修复，并用一句话说明。\n\n```python\ndef average(nums):\n    total = 0\n    for n in nums:\n        total += n\n    return total / len(nums)\n```",
    rubric: "识别空列表导致 ZeroDivisionError；修复为显式处理空列表或先检查；不改变正常输入语义。",
  },
  {
    id: "edit_only",
    title: "只输出润色后的句子",
    prompt:
      "请修改下面这句话，使其更简洁通顺，但不改变事实。只输出修改后的那一句话，不要解释、不要引号、不要 Markdown：\n尽管天气十分恶劣，但是我们仍然按计划完成了全部七项测试，没有一项被推迟。",
    rubric: "只输出一句中文；保留天气恶劣、七项测试全部完成、没有推迟三项事实；删除冗余关联词。",
  },
  {
    id: "faithful_summary",
    title: "带硬约束的通知摘要",
    prompt:
      "把下面的通知压缩成不超过35个汉字的一句话，必须保留日期、生效范围和办理截止时间，不要编造信息，只输出摘要：\n【通知】因系统升级，平台将于12月24日22:00至12月25日06:00暂停提现服务，期间充值不受影响。需要在本月23日18:00前完成提现的用户，请提前提交申请。升级完成后，提现服务将自动恢复，无需重复提交。",
    rubric: "不超过35个汉字；日期、暂停提现的生效范围、23日18:00截止均正确；不添加通知没有的信息。",
  },
];

function countHan(text) {
  return (text.match(/[\u3400-\u9fff]/g) || []).length;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function callModel(model, task, index) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 120000);
  const startedAt = new Date().toISOString();
  const started = performance.now();
  try {
    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ model, messages: [{ role: "user", content: task.prompt }], stream: false, max_tokens: 1200 }),
      signal: controller.signal,
    });
    const elapsedMs = Math.round(performance.now() - started);
    const rawText = await response.text();
    let body = null;
    try { body = JSON.parse(rawText); } catch { /* kept as text below */ }
    const message = body?.choices?.[0]?.message;
    const content = typeof message?.content === "string" ? message.content : "";
    return {
      model, taskId: task.id, index, startedAt, httpStatus: response.status, elapsedMs,
      finishReason: body?.choices?.[0]?.finish_reason ?? null,
      content,
      hanCharCount: countHan(content),
      usage: body?.usage ?? null,
      error: response.ok ? null : rawText.replace(/\s+/g, " ").slice(0, 500),
    };
  } catch (error) {
    return {
      model, taskId: task.id, index, startedAt,
      elapsedMs: Math.round(performance.now() - started), httpStatus: null,
      finishReason: null, content: "", hanCharCount: 0, usage: null,
      error: error.name === "AbortError" ? "timeout after 120000 ms" : error.message,
    };
  } finally {
    clearTimeout(timer);
  }
}

const report = {
  testedAt: new Date().toISOString(),
  timezone: "Asia/Shanghai",
  endpoint: `${baseUrl}/chat/completions`,
  note: "单轮小样本冒烟测试；延迟含公网波动；不代表长期稳定性、完整质量排名或任何 SLA。",
  maxTokens: 1200,
  tasks: tasks.map(({ id, title, rubric }) => ({ id, title, rubric })),
  runs: [],
};

for (const [index, model] of models.entries()) {
  for (const task of tasks) {
    const run = await callModel(model, task, index);
    report.runs.push(run);
    console.log(`${model} | ${task.id} | HTTP ${run.httpStatus ?? "-"} | ${run.elapsedMs} ms | ${run.error ? `ERROR: ${run.error.slice(0, 100)}` : "ok"}`);
    await sleep(800);
  }
}

const output = process.argv[2] || "./results.json";
await fs.writeFile(output, JSON.stringify(report, null, 2) + "\n", "utf8");
console.log(`Saved ${report.runs.length} runs to ${output}`);

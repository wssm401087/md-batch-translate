# md-batch-translate

一个免费、开源、**零第三方依赖**的命令行小工具：把整个目录里的 Markdown / 纯文本批量翻译成目标语言，代码块原样保留，中断后可续跑，支持任何 OpenAI Chat Completions 兼容接口。

> **维护者说明：** 本项目由「神域算力平台」站长维护和自荐。工具本身不绑定任何供应商，你可以使用自己的密钥、本地模型或其他兼容服务。下面提供了神域的配置示例，也有任意兼容服务的通用用法。

在线介绍页（含两款工具与实测摘要）：https://wssm401087.github.io/md-batch-translate/

同系列另一个免费工具：[review-batch-labeler](https://github.com/wssm401087/review-batch-labeler)，用于把 CSV 评论／工单批量分成情感、主题和紧急程度，适合更高频的批量处理场景。

## 它解决什么问题

- 文档有几十篇，逐篇复制到聊天框翻译很累，还容易漏文件。
- 直接整篇丢给模型，代码、命令、链接经常被顺手“翻译”坏。
- 批量请求跑到一半限流或断网，前面付过费的翻译全丢了。
- 模型偶尔漏掉行内代码或链接，工具却静默写出损坏的文档。

## 特性

- **保留围栏代码块**：` ``` ` / `~~~` 代码块完全不发送给模型。
- **保护行内内容**：行内代码、HTML 标签、Markdown 图片／链接地址、裸 URL 不会被翻译。
- **术语表**：指定术语使用你的固定译法；术语同样受占位符保护。
- **丢失即报错**：模型漏掉或重复了受保护内容时会报错并重试，不会静默写出坏文件。
- **本地缓存、断点续跑**：成功翻译的文本块按内容哈希缓存；重跑只请求失败或新增的块。
- **并发与重试**：可配置并发数；对超时、HTTP 429 和 5xx 做指数退避重试。
- **安全写入**：先写临时文件；任意文本块最终失败，就不写出该篇的半成品。默认不覆盖已有译文。
- **粗略费用预估**：无密钥也可先 `--estimate-only`；真实调用后汇总 API 返回的输入／输出 token 用量。
- **只从环境变量读密钥**：避免把 API Key 留在命令历史里。

## 环境要求

- Node.js **18.17 或更新版本**（使用内置 `fetch`）。
- 不需要安装任何 npm 依赖，不需要编译，不需要付费工具。

```bash
node --version
node bin/md-batch-translate.mjs --help
npm test
```

## 快速开始

### 1. 准备输入

支持单个文件或目录，文件类型为 `.md`、`.markdown`、`.mdx`、`.txt`；目录会递归处理。

### 2. 不花钱先看规模

```bash
node bin/md-batch-translate.mjs ./examples/sample.en.md \
  --out ./out --target zh-CN --estimate-only
```

`--estimate-only` 不联网、不需要密钥。它按字符粗略估算 token，不同分词器和推理模型的差异可能很大，估算只用于判断规模，**不是账单或完成时间的保证**。

### 3. 用免费 GPT 分组实际翻译

先在 [神域算力平台](https://mysuanli.top/register) 注册并创建对应分组的 API 密钥。该站目前有「免费gpt」分组，包含 `gpt-6-astra`、`gpt-6.1-sol`。据站长说明，其上游有每日额度限制，北京时间凌晨 3 点重置；免费上游不提供稳定性或质量保证，适合先试小任务，重要文档请自行核对译文。

**PowerShell：**

```powershell
$env:AI_BASE_URL = "https://mysuanli.top/v1"
$env:AI_MODEL = "gpt-6.1-sol"
$env:AI_API_KEY = "你的密钥"

node .\bin\md-batch-translate.mjs .\my-docs `
  --out .\my-docs-zh --target zh-CN

Remove-Item Env:AI_API_KEY
```

**bash / zsh：**

```bash
export AI_BASE_URL="https://mysuanli.top/v1"
export AI_MODEL="gpt-6.1-sol"
export AI_API_KEY="你的密钥"

node ./bin/md-batch-translate.mjs ./my-docs \
  --out ./my-docs-zh --target zh-CN

unset AI_API_KEY
```

### 4. 换成任意兼容服务

只要服务支持 OpenAI 风格的 `POST /chat/completions`，设置它自己的地址、模型名和密钥即可：

```bash
export AI_BASE_URL="https://your-provider.example/v1"
export AI_MODEL="your-model-name"
export AI_API_KEY="your-key"

node ./bin/md-batch-translate.mjs ./docs --out ./docs-ja --target ja
```

神域的其他主推分组也可用同样方式，把密钥建在对应分组下并填写模型名，例如 DeepSeek 的 `deepseek-v4.1-flash`。实际价格、可用模型和限额以 [模型广场](https://mysuanli.top/model-plaza) 及站点公告为准；本工具不承诺任何第三方服务的价格、质量或可用性。

## 常用参数

| 参数 | 作用 |
|---|---|
| `-t, --target zh-CN` | 目标语言；也接受 `English`、`Japanese`、`Korean`、`zh-TW` 等，或直接写语言名称 |
| `-o, --out <目录>` | 输出目录；输出命名为 `原文件名.<目标语言>.<原扩展名>`，目录结构保持 |
| `--glossary terms.json` | 术语表，JSON 对象，源词到指定译法的映射 |
| `--concurrency 3` | 同时请求数，默认 3 |
| `--max-chars 6000` | 单块软上限；超长段落会优先在换行、空格或标点处切分 |
| `--max-tokens N` | 可选输出上限；推理模型的思考 token 也可能计入，遇到空内容或截断可调大 |
| `--temperature 0.2` | 可选；默认不发送该字段，兼容性更稳 |
| `--cache-dir .md-translate-cache` | 缓存目录；`--no-cache` 完全关闭缓存 |
| `--force` | 覆盖已存在的译文；缓存仍会复用 |
| `--retries 3` | 对超时、429、5xx 的重试次数 |
| `--retry-base-ms 800` | 重试退避基数 |
| `--timeout-ms 120000` | 单次请求超时 |
| `--input-price 0.6 --output-price 1.8` | 可选：每百万 token 的输入／输出价格，用来估算实际用量费用 |
| `--quiet` | 只保留错误，不打印进度和汇总 |

运行 `node bin/md-batch-translate.mjs --help` 查看完整说明。

### 术语表示例

`terms.json`：

```json
{
  "OpenAI-compatible": "兼容 OpenAI 接口的",
  "cache": "缓存",
  "token": "token"
}
```

```bash
node bin/md-batch-translate.mjs ./docs --out ./docs-zh \
  --target zh-CN --glossary ./terms.json
```

术语按原文精确匹配、区分大小写，长词优先。适合品牌名、产品名和固定技术译法，不是通用机器翻译记忆库。

### 估算实际调用费用

```bash
node bin/md-batch-translate.mjs ./docs --out ./docs-zh \
  --target zh-CN --input-price 0.6 --output-price 1.8
```

价格单位是**每百万 token 的人民币金额**。工具汇总服务端返回的 `usage.prompt_tokens` 和 `usage.completion_tokens`；缓存命中不会重复计费。实际账单以服务商为准。不要直接把旧文章里的价格抄进命令，先看最新价目。

## 工作原理与边界

1. 把文档拆成字面片段（空行、换行、围栏代码）和普通文本块。字面片段不发送给模型。
2. 文本块里的行内代码、HTML 标签、链接目标、URL、术语表词条替换成形如 `__KEEP_0__` 的占位符。
3. 带编号和原译文要求的提示词发给 Chat Completions 接口。
4. 校验每个占位符在结果里恰好出现一次，再还原受保护内容。
5. 写本地缓存；全部文本块成功后才原子写出译文文件。

它不是完整的 Markdown AST 解析器，也不会验证译文语义。模型仍可能改坏表格列数、标题层级、块引用或强调符号；占位符校验主要防止受保护内容被静默丢失。重要文档请保留原文、检查 diff，再决定是否发布。

## 隐私与费用

- 发送给所选 API 的是可翻译文本块；围栏代码块不会发送。文本块内仍可能包含你写进正文的敏感信息，请先脱敏，并阅读服务商的隐私说明。
- 译文缓存在本地 `.md-translate-cache/`，可能包含原文和译文，已列入 `.gitignore`。共享机器或公开仓库前请检查，不要误提交。
- API 密钥只从 `AI_API_KEY` 读取，只放在请求的 `Authorization` 头里，不会被工具打印或写进缓存。
- 工具免费，调用模型可能产生费用。先用 `--estimate-only`，再从小样本开始；免费分组的上游也可能限流或临时不可用。

## 开发与测试

```bash
npm run check
npm test
```

测试不访问外网：使用本机模拟的 OpenAI 兼容服务，覆盖 Markdown 往返、代码保护、占位符丢失报错、429 重试、缓存复用和无密钥估算。另有真实免费模型冒烟记录见交付说明，不包含任何密钥或用户私有内容。

仓库里的 [`benchmarks/free-gpt`](./benchmarks/free-gpt/README.md) 还保留了一份 2026-12-22 的免费 GPT 小样本实测：两个模型各做 5 个中文小任务，含原始输出、延迟和 token 用量。它只是站长自测的冒烟记录，不是独立评测或稳定性承诺。

## License

[MIT](./LICENSE)。欢迎 issue、fork 和 PR；不要求署名，不要求使用任何特定 API 供应商。

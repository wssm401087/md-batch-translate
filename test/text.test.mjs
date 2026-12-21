import test from "node:test";
import assert from "node:assert/strict";
import {
  PlaceholderError,
  maskText,
  rebuild,
  restoreText,
  splitLongText,
  splitMarkdown,
} from "../src/text.mjs";

test("splitMarkdown round-trips mixed Markdown and keeps fenced code literal", () => {
  const source = [
    "# Title",
    "",
    "A paragraph with `inline()` and a [link](https://example.com/a).",
    "",
    "```js",
    "const keep = 'do not translate';",
    "```",
    "",
    "| a | b |",
    "| - | - |",
    "| 1 | 2 |",
    "",
  ].join("\n");
  const segments = splitMarkdown(source, 6000);
  assert.equal(segments.map((segment) => segment.text).join(""), source);
  const literals = segments.filter((segment) => segment.type === "literal").map((segment) => segment.text).join("");
  assert.match(literals, /const keep = 'do not translate';/);
  assert.match(literals, /```js/);
  assert.ok(segments.filter((segment) => segment.type === "text").every((segment) => !segment.text.includes("```")));
});

test("maskText protects code, URLs, HTML and glossary terms, then restores them", () => {
  const glossary = { world: "世界" };
  const source = "Hello `const x = 1` at [site](https://example.com/a?q=1). <br> world https://example.org/b";
  const { masked, tokens } = maskText(source, glossary);
  assert.ok(tokens.length >= 5);
  assert.doesNotMatch(masked, /example\.com|const x|<br>|world/);
  const fakeModelOutput = masked.replace("Hello", "你好");
  const restored = restoreText(fakeModelOutput, tokens);
  assert.equal(restored, "你好 `const x = 1` at [site](https://example.com/a?q=1). <br> 世界 https://example.org/b");
});

test("lost or duplicated placeholders fail loudly", () => {
  const { masked, tokens } = maskText("Click `here` now.", {});
  const firstToken = tokens.find((entry) => entry.token.startsWith("__KEEP_"));
  assert.ok(firstToken);
  assert.throws(() => restoreText(masked.replace(firstToken.token, "here"), tokens), PlaceholderError);
  assert.throws(() => restoreText(`${masked} ${firstToken.token}`, tokens), PlaceholderError);
});

test("an outer Markdown wrapper added by a model is removed", () => {
  const { masked, tokens } = maskText("Hello `x`", {});
  const output = restoreText("```markdown\n" + masked.replace("Hello", "你好") + "\n```", tokens);
  assert.equal(output, "你好 `x`");
});

test("oversized prose is split without losing characters", () => {
  const source = "这是一个很长的句子，用来测试切分。".repeat(80) + "\nSecond paragraph " + "word ".repeat(200);
  const pieces = splitLongText(source, 300);
  assert.ok(pieces.length > 2);
  assert.equal(pieces.join(""), source);
  assert.ok(pieces.every((piece) => piece.length <= 300));
});

test("rebuild combines literal segments with translated text segments", () => {
  const segments = [
    { type: "text", text: "Hello" },
    { type: "literal", text: "\n\n`code`\n" },
    { type: "text", text: "World" },
  ];
  const result = rebuild(segments, new Map([[0, "你好"], [2, "世界"]]));
  assert.equal(result, "你好\n\n`code`\n世界");
});

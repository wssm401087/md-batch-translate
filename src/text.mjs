const LANGUAGE_NAMES = new Map([
  ["zh-cn", "Simplified Chinese (简体中文)"],
  ["zh-hans", "Simplified Chinese (简体中文)"],
  ["zh", "Simplified Chinese (简体中文)"],
  ["zh-tw", "Traditional Chinese (繁體中文)"],
  ["zh-hant", "Traditional Chinese (繁體中文)"],
  ["en", "English"],
  ["en-us", "English (US)"],
  ["ja", "Japanese"],
  ["ko", "Korean"],
  ["fr", "French"],
  ["de", "German"],
  ["es", "Spanish"],
]);

export class PlaceholderError extends Error {
  constructor(message) {
    super(message);
    this.name = "PlaceholderError";
  }
}

export function targetLanguageName(target) {
  return LANGUAGE_NAMES.get(String(target).toLowerCase()) ?? target;
}

export function safeTargetSuffix(target) {
  return String(target).trim().replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "translated";
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Mask content that should never be translated. Placeholders are restored only if
 * every placeholder still occurs exactly once; otherwise the chunk fails loudly.
 */
export function maskText(text, glossary = {}) {
  const tokens = [];
  let masked = text;

  const protect = (value) => {
    const index = tokens.length;
    const token = `__KEEP_${index}__`;
    tokens.push({ token, value });
    return token;
  };

  // Inline code. Fenced code is already kept outside the translatable segments.
  masked = masked.replace(/(`+)([^`\n]+?)\1/g, (whole, _ticks, inner) => protect(whole));

  // HTML comments and tags.
  masked = masked.replace(/<!--[\s\S]*?-->|<\/?[A-Za-z][^>]*>/g, (whole) => protect(whole));

  // Markdown link and image destinations (including relative paths).
  masked = masked.replace(/(\]\(\s*)([^)\s]+)((?:\s+"[^"]*")?\s*\))/g, (whole, head, destination, tail) => {
    const token = protect(destination);
    return `${head}${token}${tail}`;
  });

  // Bare URLs that were not part of an HTML tag or Markdown link.
  masked = masked.replace(/https?:\/\/[^\s<>()]+/g, (whole) => protect(whole));

  // Exact glossary terms. Longer terms win so overlapping entries behave predictably.
  const terms = Object.keys(glossary).sort((a, b) => b.length - a.length);
  for (const term of terms) {
    if (!term) continue;
    const re = new RegExp(escapeRegExp(term), "g");
    masked = masked.replace(re, () => protect(glossary[term]));
  }

  return { masked, tokens };
}

export function restoreText(translated, tokens) {
  let output = String(translated).replace(/^\s+|\s+$/g, "");

  // Models occasionally wrap the whole answer in a Markdown fence despite the prompt.
  const wrapped = output.match(/^```(?:markdown|md|text)?\r?\n([\s\S]*?)\r?\n```$/i);
  if (wrapped) output = wrapped[1];

  for (const { token, value } of tokens) {
    const occurrences = output.split(token).length - 1;
    if (occurrences !== 1) {
      throw new PlaceholderError(
        `The model ${occurrences === 0 ? "dropped" : "duplicated"} protected content placeholder ${token}.`,
      );
    }
    output = output.replace(token, () => value);
  }
  return output;
}

function isBlank(line) {
  return /^\s*$/.test(line);
}

function fenceStart(line) {
  const match = line.match(/^\s{0,3}(`{3,}|~{3,})/);
  if (!match) return null;
  return { char: match[1][0], length: match[1].length };
}

function isFenceEnd(line, fence) {
  const trimmed = line.trim();
  if (trimmed.length < fence.length) return false;
  for (const char of trimmed) if (char !== fence.char) return false;
  return true;
}

/** Split a very long paragraph, preferring newlines, then spaces, then punctuation. */
export function splitLongText(text, maxChars) {
  if (text.length <= maxChars) return [text];
  let cut = text.lastIndexOf("\n", maxChars - 1);
  const minimumUsefulCut = Math.floor(maxChars * 0.45);
  if (cut < minimumUsefulCut) {
    cut = Math.max(text.lastIndexOf(" ", maxChars - 1), text.lastIndexOf("，", maxChars - 1));
  }
  if (cut < minimumUsefulCut) {
    for (let i = maxChars - 1; i >= minimumUsefulCut; i--) {
      if ("。！？；.!?;".includes(text[i])) {
        cut = i + 1;
        break;
      }
    }
  }
  if (cut <= 0) {
    cut = maxChars;
    // Avoid cutting a UTF-16 surrogate pair in half.
    const code = text.charCodeAt(cut - 1);
    if (code >= 0xd800 && code <= 0xdbff) cut -= 1;
  }
  return [text.slice(0, cut), ...splitLongText(text.slice(cut), maxChars)];
}

function pushBlockWithWhitespace(segments, raw) {
  if (!raw) return;
  const match = raw.match(/^(\s*)([\s\S]*?)(\s*)$/);
  const [, leading, core, trailing] = match;
  if (leading) segments.push({ type: "literal", text: leading });
  if (core) segments.push({ type: "text", text: core });
  if (trailing) segments.push({ type: "literal", text: trailing });
}

/**
 * Break Markdown into literal regions (fenced code and whitespace) and
 * translatable prose. Literal and text segment payloads concatenate back to the input.
 */
export function splitMarkdown(source, maxChars = 6000) {
  const normalized = source.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  const lastIndex = lines.length - 1;
  const segments = [];
  let i = 0;

  while (i <= lastIndex) {
    const line = lines[i];

    if (isBlank(line)) {
      const suffix = i < lastIndex ? "\n" : "";
      segments.push({ type: "literal", text: line + suffix });
      i += 1;
      continue;
    }

    const fence = fenceStart(line);
    if (fence) {
      const start = i;
      i += 1;
      while (i <= lastIndex && !isFenceEnd(lines[i], fence)) i += 1;
      if (i <= lastIndex) i += 1;
      const end = i - 1;
      const suffix = end < lastIndex ? "\n" : "";
      segments.push({ type: "literal", text: lines.slice(start, end + 1).join("\n") + suffix });
      continue;
    }

    const start = i;
    while (i <= lastIndex && !isBlank(lines[i]) && !fenceStart(lines[i])) i += 1;
    const end = i - 1;
    const raw = lines.slice(start, end + 1).join("\n");
    for (const piece of splitLongText(raw, maxChars)) pushBlockWithWhitespace(segments, piece);
    if (end < lastIndex) segments.push({ type: "literal", text: "\n" });
  }

  return segments;
}

export function rebuild(segments, translations) {
  let output = "";
  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i];
    if (segment.type === "literal") output += segment.text;
    else {
      if (typeof translations.get(i) !== "string") throw new Error(`Missing translation for segment ${i}.`);
      output += translations.get(i);
    }
  }
  return output;
}

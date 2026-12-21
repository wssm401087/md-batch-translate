# A tiny batch translation demo

Good documentation should stay useful after it is translated. Inline commands such as `npm test` and links like [the official docs](https://example.com/docs) should remain intact.

```js
// Fenced code must never be sent to the translation model.
const message = "Hello, world!";
console.log(message);
```

## Why this tool exists

This paragraph is intentionally boring. It gives the translator enough ordinary prose to demonstrate line breaks, headings, and lists.

- Keep the original files untouched.
- Send only translatable prose to your chosen API provider.
- Cache completed chunks so an interrupted batch can resume cheaply.

> A blockquote is prose too. It should remain a blockquote in the translated output.

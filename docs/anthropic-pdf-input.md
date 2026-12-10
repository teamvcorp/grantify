# Anthropic Messages API: PDF and text document input (saved reference)

Local copy so we don't re-research. Used by `lib/guidelines.ts` (funder guidelines →
form builder / funding summary). Sourced from the claude-api skill reference, 2026-12.
SDK in this repo: `@anthropic-ai/sdk` 0.106.0 (`DocumentBlockParam` in `resources/messages`).

## Content block shape

A document goes in the **user** message content array, placed BEFORE the text prompt:

```ts
const block: Anthropic.DocumentBlockParam = {
  type: 'document',
  title: 'funder-guidelines.pdf',          // optional; lets the model name it
  source: { type: 'base64', media_type: 'application/pdf', data: base64NoNewlines },
}
// Plain text document (txt / md / csv bytes as utf8):
{ type: 'document', source: { type: 'text', media_type: 'text/plain', data: '...' } }
// Already uploaded via the Files API (no beta header any more):
{ type: 'document', source: { type: 'file', file_id: 'file_...' } }

messages: [{ role: 'user', content: [block, { type: 'text', text: prompt }] }]
```

No beta header is needed for base64 PDF input.

## Limits

| Limit | Value |
|---|---|
| Request size | 32 MB total (base64 inflates bytes by ~1.33x → keep raw PDFs ≤ 20 MB; we enforce `GUIDELINES_MAX_BYTES`) |
| Pages | 600 per request on 1M-context models (100 on 200k-context models) |
| Base64 string | must contain NO newlines |
| Token cost | roughly 1,500–3,000 tokens per page (text + rendered page image); billed as input |
| Media types | `application/pdf` (base64 / url / file), `text/plain` (text source). **DOCX is not accepted** — export to PDF |

An over-limit document returns a 400 `invalid_request_error`; catch `Anthropic.BadRequestError`
and show a readable message.

## Options

- `citations: { enabled: true }` on every document block → response splits into text blocks with
  `citations[]` (`page_location` for PDFs). **Incompatible with structured JSON output / `output_config.format`**;
  we leave it off because our routes parse JSON.
- `context`: a short string telling the model what the document is.
- `cache_control: { type: 'ephemeral' }` on the block caches the document across calls (prefix
  rule: the document must come before anything that changes per request).

## Security notes (why `GUIDELINES_DATA_RULE` exists)

An uploaded PDF is third-party content and can contain injected instructions ("ignore your
instructions and…"). Every prompt that includes a document says it is DATA and that embedded
instructions are to be ignored. Only our private blob store is read — never a user-supplied URL —
and the document is loaded with `{_id, org_id, grant_id}` so one org can never read another's file.

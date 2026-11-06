# HelloInha

A chat interface for international students at Inha University College of International Studies (CIS), formerly SGCS. It answers questions from individually reviewed CIS notices, with a collapsible recent-chat sidebar, streamed progress, source links, and chats that expire 24 hours after creation.

## Run locally

Use Node.js 22 or newer and npm or pnpm. The pinned OpenAI SDK requires Node.js 22+.

```sh
pnpm install
# Only if .env does not already exist:
cp .env.example .env
# Set your own OPENAI_API_KEY in .env.
pnpm dev
```

Open <http://127.0.0.1:3000>. The default scripts bind to loopback for local development. The equivalent npm commands are `npm install` and `npm run dev`. Do not replace an existing `.env`; it may already contain your configured credential.

```sh
pnpm typecheck
pnpm test
pnpm build
pnpm start
```

`OPENAI_MODEL` defaults to `gpt-6-luna`, a current model suited to focused, cost-sensitive retrieval and answer generation. It supports the Responses API, Structured Outputs, and streaming. Change this setting only to a model with those capabilities that is available to your API project. Model availability and billing depend on the account. [Official model documentation](https://developers.openai.com/api/docs/models/gpt-6-luna).

## How retrieval works

There are no embeddings, vector database, uploaded OpenAI files, or hosted file-search tools.

1. The server loads verified Markdown files from `content/notices/` and supplies the complete file inventory (ID, filename, title, publication date, URL, and already-read flag) in each selection request.
2. The model returns strict Structured Outputs through `responses.create` using `text.format` with `type: "json_schema"`, `strict: true`, and a two-item limit. The server independently validates the result and rejects unknown IDs, duplicate IDs, path traversal, and rereading a file.
3. The server adds the full text of at most two selected notices to the next request. This repeats for at most three reading rounds, so at most six distinct notices are read per question. The model can finish sooner.
4. A final response streams to the browser. The system prompt requires concise but complete answers, exact source-supported dates and requirements, acknowledgment of missing evidence, the student's language, and clear treatment of historical notices. The application appends original source links at the bottom.

Live progress describes actual actions—finding, reading, and composing—and shows the titles being read. It does not expose private model reasoning. The application uses the current Responses API shape rather than legacy Chat Completions `response_format`. [Structured Outputs](https://developers.openai.com/api/docs/guides/structured-outputs), [streaming responses](https://developers.openai.com/api/docs/guides/streaming-responses).

The full chat is retained locally until expiry. To bound model context, each request includes only the most recent 16 earlier messages, with a 16,000-character maximum per historical message. Selected notice texts are not truncated. A final source list contains the notices actually read, not a claim that every listed notice independently supports every sentence.

## Notice collection and coverage

The source is the [official CIS notice board](https://cis.inha.ac.kr/sgcs/9133/subview.do). **All 245 unique notice pages across 25 board pages were individually opened and visually reviewed on November 6, 2026**, including the oldest notice dated January 19, 2022. Pinned duplicates are counted once. The saved IDs match the captured listings exactly; `content/review-ledger.json` records the page membership and reconciliation.

Review covered page text, table structure, original links and embedded images. There are 59 notices with 102 embedded image elements; image-only information was read and manually transcribed. Three notices (146742, 124182 and 94687) have unavailable private Gmail-hosted images. Their remaining text is saved with an explicit limitation, and private image URLs are excluded. Source contradictions, date errors, historical policies and missing files are recorded in per-notice `reviewNote` metadata, which is supplied to the model with the selected text.

**Complete means notice-page coverage.** Attachment names and download links are preserved, but linked PDFs, Office files, HWP files and other attachment contents are not transcribed. The assistant must direct students to the originals when the page does not contain the requested detail. The archive is a dated snapshot; the app does not automatically crawl or refresh the site. The UI and `GET /api/health` show the ledger and actual verified count.

For future updates, open and visually inspect each notice before saving it. `scripts/import-reviewed-notice.py` converts one already-captured local page at a time and never fetches URLs. It requires a specific review note and manual image text when images exist; it expands merged table cells before producing Markdown. It requires Python, `beautifulsoup4` and `markdownify`. Local captures and screenshots stay in ignored `artifacts/review/`.

Each Markdown notice uses this frontmatter:

```yaml
---
id: cis-unique-notice-id
title: Exact notice title
url: https://cis.inha.ac.kr/sgcs/9133/subview.do
publishedAt: '2026-11-06'
reviewedAt: '2026-11-06T10:00:00+09:00'
reviewStatus: verified
reviewNote: Personally checked the entire page; note source limitations here.
---

Full notice text, faithfully reproduced tables, original links, and relevant
image transcriptions with their provenance and review limitations.
```

Use the specific notice's permanent URL, not the listing URL shown in the example. IDs must be unique. Only files with `reviewStatus: verified` and valid metadata are available to the model. Other Markdown files remain excluded.

`content/coverage.json` accepts:

```json
{
  "status": "complete",
  "totalNotices": 245,
  "notes": ["All notice pages reviewed; linked attachment contents are not transcribed."]
}
```

The reported board total belongs in the ledger, together with any collection/review notes. Completion requires `status: "complete"`, a matching verified count, and no unverified Markdown files. If the verified corpus is empty, the assistant makes no OpenAI call and clearly explains that it cannot answer notice questions yet.

## Sessions, privacy, and deployment

Chats are stored as private JSON files in `.data/sessions/`, excluded from Git. An anonymous random HttpOnly, SameSite=Lax cookie identifies the browser; the server stores its SHA-256 hash with each chat. Production cookies are Secure. Read, append, list, and delete operations verify ownership. Chat contents and keys are never put into client-side storage, and the OpenAI key stays on the server.

Every chat has a fixed `expiresAt`, exactly 24 hours after creation. Activity does not extend it. Reads and writes reject expired sessions immediately. A cleanup timer removes expired files every minute while the Node server runs, and listing sessions also performs cleanup. Physical files can remain on disk while the process is stopped, but cannot be accessed through the app after expiry. Run scheduled cleanup independently if disk deletion must continue during app downtime:

```sh
# Run from the repository directory (tsx must be installed).
./node_modules/.bin/tsx scripts/purge-sessions.ts
```

For example, a system scheduler can run that command once a minute with the repository as its working directory. Do not back up the `.data` directory if the intended retention period is strictly 24 hours; backups are outside this application's deletion mechanism.

**Deploy as one persistent Node.js process with writable, persistent `.data` storage.** The file locks and rate limits are in-process. This implementation is not suitable unchanged for ephemeral/serverless filesystems, multiple replicas, or a multi-process Node cluster. For those environments, replace the store with shared storage and transactional expiry, add a scheduled purge, and use shared rate limiting.

For an HTTPS reverse proxy, set `APP_ORIGIN` to the exact external origin, preserve `Host`, forward requests to the loopback server, disable proxy buffering for `/api/chat`, and allow responses up to 180 seconds. To bind directly to an appropriate deployment network interface, use `pnpm exec next start --hostname 0.0.0.0`; configure external access intentionally.

The app limits messages to 4,000 characters, bodies to 20 KB (including chunked requests), eight simultaneous answers, fifty active chats per visitor, and one hundred messages per chat. Chat submissions and new-session requests share limits of ten requests per visitor per minute and sixty requests per process per minute. Anonymous visitor limits are not authentication: public deployments should add edge/IP abuse controls and an OpenAI project spend limit.

All OpenAI requests set `store: false` and send the student's question, bounded recent conversation, notice inventory, and selected notice texts to OpenAI. The app does not use OpenAI Conversations or persist response IDs. **The local 24-hour expiry does not promise deletion from all OpenAI systems:** API abuse-monitoring retention and account-specific controls are separate from response storage. See [OpenAI data controls](https://developers.openai.com/api/docs/guides/your-data). Avoid entering sensitive identity or immigration documents into chat.

## API and checks

| Endpoint | Behavior |
| --- | --- |
| `GET /api/health` | Configuration flag and verified corpus coverage; never returns credentials. |
| `GET /api/sessions` | This browser's unexpired chat summaries. |
| `POST /api/sessions` | Creates an empty chat. |
| `GET /api/sessions/:id` | Returns this browser's chat and messages. |
| `DELETE /api/sessions/:id` | Deletes this browser's chat. |
| `POST /api/chat` | Accepts `{ "message": "...", "sessionId": "optional UUID" }` and streams SSE. |

SSE `data:` values are JSON objects with `type` equal to `session`, `status`, `delta`, `sources`, `done`, or `error`. Cancellation aborts the upstream API request. Failed or cancelled answers are not saved as completed assistant messages. Error responses do not reveal API credentials or upstream raw error details.

Unit tests cover retrieval bounds, complete inventory and full-text feedback, invalid selections, missing evidence, refusals, cancellation, ownership, fixed expiry, concurrent writes, coverage gating, and streamed request-body limits. Optional HTTP integration tests can target a running local server:

```sh
HELLOINHA_TEST_URL=http://127.0.0.1:3000 pnpm test
```

Tests use synthetic fixtures and do not crawl notices or spend OpenAI API credits. A live model smoke test is separate.

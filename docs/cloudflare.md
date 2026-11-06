# Cloudflare Workers deployment

Use the connected GitHub repository, production branch `main`, and Worker name `helloinha`.

| Setting | Value |
| --- | --- |
| Root directory | `/` |
| Build command | `pnpm run build` |
| Deploy command | `pnpm run deploy` |

The existing `npx wrangler deploy` command also uses the committed Wrangler configuration. `pnpm run deploy` explicitly uses the pinned OpenNext adapter. `pnpm run build` builds Next.js and packages it for Workers; `pnpm run build:next` builds only the regular Node application.

Under the Worker's **Settings → Variables and Secrets**, add `OPENAI_API_KEY` as a **Secret**. It is a runtime secret, not a build variable. Optional text variables are `OPENAI_MODEL` and `APP_ORIGIN` (the exact deployed origin, without a path). Dashboard variables are preserved on deployment.

The build pins pnpm, Wrangler, and OpenNext. The pnpm workspace explicitly permits the `esbuild` and `workerd` installation scripts. No database, R2 bucket, or chat storage service is needed. Chats remain in each visitor's browser for 24 hours.

All reviewed Markdown notices are validated and bundled during the build. They are server code, not public assets. Verify `/api/health` after deployment: `configured` should be `true`, with `corpus.verifiedCount: 245` and `corpus.status: "complete"` for the current library.

## Local verification

Run `pnpm install --frozen-lockfile`, `pnpm test`, and `pnpm run typecheck`. `pnpm run dev` continues to use Next.js and your local `.env` file.

Build the Worker from a checkout without `.env` files, then use `pnpm run preview`. OpenNext embeds local `.env` values in its output, so the production build deliberately refuses to run if those files are present. Cloudflare's clean Git checkout has none. For a local Worker preview, use ignored `.dev.vars` for runtime secrets instead. Do not commit either kind of secret file.

The rate guard is per Worker isolate, not a shared account-wide quota. Cloudflare plan limits and OpenAI API usage still apply.

References: [OpenNext setup](https://opennext.js.org/cloudflare/get-started), [static-assets caching](https://opennext.js.org/cloudflare/caching), [Worker secrets](https://developers.cloudflare.com/workers/configuration/secrets/).

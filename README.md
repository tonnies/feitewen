# Feite Wen

Satirical news site (in English for now; the name stays Afrikaans), built on [EmDash](https://docs.emdashcms.com) (Astro) and hosted on Cloudflare Workers with D1 (database) and R2 (media).

Started from the EmDash `blog-cloudflare` template (v1.7) and restyled as a newspaper.

## Local development

```bash
pnpm install
echo "EMDASH_SITE_URL=http://localhost:4321" > .dev.vars   # passkeys need the local origin
pnpm dev
```

Open http://localhost:4321/_emdash/admin to run the setup wizard. Choose "Include sample content" to load the placeholder articles from `seed/seed.json`.

## Routes

| Page | Route |
|---|---|
| Front page | `/` |
| All articles | `/posts` |
| Article | `/posts/:slug` |
| Section (category) | `/category/:slug` |
| Tag | `/tag/:slug` |
| Static page | `/pages/:slug` |
| Search | `/search` |
| RSS | `/rss.xml` |

## Content model

Defined in `seed/seed.json`. The Notion sync depends on it, so change it with care.

- Collection `posts` (label "Articles"), URL `/posts/{slug}`: `title` (string), `excerpt` (text), `content` (portableText, standard blocks only), `featured_image` (image), `notion_id` (string, unique, indexed; set by the Notion sync, do not edit by hand). Supports drafts, revisions, preview, search and SEO. Comments off.
- Collection `pages` (label "Pages"), URL `/pages/{slug}`: `title`, `content`.
- Taxonomies: `category` ("Sections", slugs politics, business, sport, local, world, lifestyle) and `tag` ("Tags", free-form).
- Byline: "Feite Wen Newsroom".
- SEO title and description use EmDash's built-in per-entry SEO panel (REST: `seo.title`, `seo.description`).

## Deploying

Deployed 2026-12-11 to https://feitewen.co.za. `wrangler.jsonc` names the Worker `feitewen`, the D1 database `feitewen` and the R2 bucket `feitewen-media`; Wrangler creates them on first deploy.

1. `pnpm build && pnpm wrangler deploy`
2. `pnpm wrangler secret put EMDASH_ENCRYPTION_KEY` (generate it with `pnpm emdash secrets generate` and back it up)
3. The `routes` entry attaches feitewen.co.za as a Worker custom domain (workers.dev is then off).
4. Run the setup wizard on https://feitewen.co.za/_emdash/admin. `EMDASH_SITE_URL` is set to the production domain, so passkeys made on the workers.dev address will not work.

See https://docs.emdashcms.com/deployment/cloudflare/.

# Feite Wen Notion sync

A Cloudflare Worker that publishes Feite Wen articles from the Notion database
"Feite Wen articles" to the EmDash site. People write in Notion; EmDash serves
the site.

## What it does

| Notion Status | On the site |
| --- | --- |
| Idea | Nothing. Stays in Notion. |
| Draft | Nothing. Stays in Notion. |
| Publish | Created in EmDash and published. Later edits are published once nobody has edited the page for 5 minutes. |
| Back to Draft or Idea | Unpublished (not deleted). |

A future **Publish date** schedules the article instead of publishing it now.
A past date backdates it.

The Worker fills in **Site** (Not on site, Live, Scheduled, Error), **Site
message**, **Live URL**, **Last published**, **EmDash ID** and **EmDash rev**.
On first publish it also fills an empty **Slug** and **Publish date**.

If someone edits an article in the EmDash admin, the next publish from Notion
stops with Site = Error rather than overwriting that edit. Clear **EmDash rev**
in Notion to publish over it.

## How it is triggered

1. Notion sends an integration webhook to `POST /notion/webhook` when a page changes.
2. The Worker checks the `X-Notion-Signature` HMAC and hands the page to a
   Durable Object (`ArticleSync`), one per Notion page.
3. The Durable Object sets an alarm: 20 seconds for a first publish or a
   take-down, 5 minutes for an edit to a live article. Each new edit moves the
   alarm, so a writer typing on a phone does not publish half a sentence.
4. When the alarm fires it reads the page and its body, converts the body to
   Portable Text, uploads new images to the EmDash media library, and saves and
   publishes through the EmDash REST API.
5. An hourly cron re-checks pages edited in the last two hours, in case a
   webhook went missing.

Events whose only authors are integrations (the Worker's own write-backs) are
ignored.

## Body conversion

Supported: paragraphs, headings (Notion H1 becomes H2, since the article title
is the page H1), bulleted, numbered and to-do lists with nesting, quotes,
callouts (as quotes), toggles (flattened), dividers, code, images with captions,
bookmarks (as links), columns and synced blocks (flattened). Bold, italic,
underline, strikethrough, inline code and links are kept; links into Notion are
dropped. Tables, embeds, video, audio, files and sub-pages are skipped and named
in **Site message**.

## Setup

Secrets:

```sh
npx wrangler secret put NOTION_TOKEN          # "Feite Wen sync" integration token
npx wrangler secret put EMDASH_TOKEN          # EmDash personal access token
npx wrangler secret put NOTION_WEBHOOK_TOKEN  # after step 3 below
```

1. Deploy the site Worker (`feitewen`) first. This Worker reaches it through the
   `EMDASH` service binding.
2. In the EmDash admin, create a personal access token with `content:read`,
   `content:write`, `media:read`, `media:write` and `taxonomies:manage`, and
   store it as `EMDASH_TOKEN`. Deploy with `npx wrangler deploy`.
3. In Notion's integration settings for "Feite Wen sync", add a webhook
   subscription to `https://<worker-url>/notion/webhook` for page events.
   Notion sends a verification token; it appears in the Worker logs as
   `notionVerificationToken`. Paste it into Notion to verify, and store it as
   `NOTION_WEBHOOK_TOKEN`.

The Notion database must stay shared with the "Feite Wen sync" integration.

## Development

```sh
npm install
npm test          # conversion, webhook and sync tests against fake Notion and EmDash APIs
npm run typecheck
```

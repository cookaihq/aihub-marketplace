## Tikin Dynamic Capability Catalog & Platform Workflow Guide

`tikin-social` uses Tikin's two-tier public capability & parameter catalog together with real-time console pricing, backed by a bundled offline fallback under `skills/tikin-endpoint-discovery/references/catalog/`.

### Dynamic Catalog Refresh, Caching, and Fallback

1. **Global index (`GET https://tikin.net/catalog/index.json`)**:
   - On each new task or standalone `tikin-find-endpoint` run, the helper sends a conditional `If-None-Match` request.
   - When unchanged, Nginx returns `HTTP 304 Not Modified` (0-byte body) and the local disk cache is reused.
   - When updated, the helper atomically replaces the cached index file in the OS user cache directory (`%LOCALAPPDATA%\tikin-social\cache\catalog` on Windows, `${XDG_CACHE_HOME:-~/.cache}/tikin-social/catalog` on macOS/Linux) while inheriting default OS directory permissions.
2. **Real-time pricing overlay (`GET https://console.tikin.net/api/pricing`)**:
   - Unauthenticated public endpoint returning currently enabled per-call models and live `model_price`.
   - Bounded timeout and finite retry apply; on network jitter or unavailability, the helper silently degrades to cached pricing or catalog list prices without blocking the business call.
3. **Per-platform lazy parameter shards (`GET https://tikin.net/catalog/platforms/<platform>.json`)**:
   - Loaded only when inspecting an endpoint (`tikin-find-endpoint --describe <path>`) or executing/validating a request on that platform.
   - Uses conditional `If-None-Match` caching and verifies exact byte-level `spec_sha256` against `index.json`. Tampered or mismatched shards are rejected and never overwrite valid cache entries.
4. **Same-task pagination reuse (`--record`)**:
   - `tikin-config request` records the verified task catalog snapshot inside `run.json`.
   - Follow-up pagination and async polling calls passing `--record` reuse that task snapshot with zero metadata/pricing HTTP requests.
5. **Offline fallback order**:
   - Remote conditional check → local OS cache directory → bundled `references/catalog/` (`index.json` + 23 platform shards).
   - Maintainers synchronize the bundled fallback copy from the sibling `tikin-ows/catalog/` directory with `python scripts/sync-fallback-catalog.py --update-distribution`.

### Unified `POST /api/v1/<endpoint>` Modes and Pre-Call Validation

All `/api/v1/*` data endpoints use `POST` + `Content-Type: application/json` on the wire (`GET /api/usage/token/` stays `GET`). Inspect any unfamiliar endpoint first:

```text
uv run --frozen --project "<tikin-endpoint-discovery-dir>" python "<tikin-endpoint-discovery-dir>/scripts/tikin-find-endpoint" --describe /api/v1/tiktok/app/v3/fetch_one_video
```

The `--describe` output returns `body_mode`, full `parameters` (`name`, `in`, `type`, `required`, `default`, `enum`, `example`, `desc_zh`, `desc_en`), effective `price_usd`, `rate_limit`, `side_effects`, `workflow`, `request_example`, and a ready-to-use `request_file_example`.

| `body_mode` | Wire JSON body | Example / Compatibility note |
| --- | --- | --- |
| `none` | JSON object `{...}` (or `{}` when parameterless); scalar or flat array values only | Both direct `"method": "POST", "body": {...}` and legacy 4.4.0 `"method": "GET", "query": {...}` work identically on the wire. |
| `object` | JSON object `{...}` | Supply fields under `"body"`; nested objects/arrays follow the shard schema. |
| `array` | Top-level JSON array `[...]` | Must pass a non-empty JSON array under `"body"`, e.g. `["7372484719365098283"]`. |
| `string` / `string?` | Top-level JSON string `"..."` (or `{}` / `null` when optional `string?` is omitted) | Never wrap an optional Cookie string as `{"cookie": "..."}`. Known raw Cookie string bodies are automatically redacted from local evidence. |
| `query+object` | JSON object `{...}` (`query_keys` may live either in `query` or flat inside `body`) | E.g. `/api/v1/zhihu/web/fetch_scholar_search_v3` (`query_keys`: `keyword`, `offset`, `limit`). |

Before sending any `/api/v1/*` business call, `tikin-config request` lightly normalizes common input glitches (extracting a clean URL from share copy in `share_text`/`share_url`/`url` and omitting empty-string optional locator keys such as `"note_id": ""` when another non-empty field is supplied) and validates `body_mode`, required parameters, parameter types, and `enum` constraints locally. On mismatch it exits non-zero with `"status": "invalid_parameters"`, `"sent": false`, missing/invalid details, and `request_example` — spending zero balance.

### Retryable Uncharged `HTTP 400` vs. Client Parameter Errors

- **Retryable temporary uncharged `HTTP 400`**: When Tikin returns `HTTP 400` with `error.code == "fetch_failed"` (or `error.retryable: true`) and `error.charged: false` (or the legacy uncharged retryable `detail.message` format), `tikin-config request` classifies it as a temporary service error and applies bounded retries on verified read-only endpoints (`side_effects: false`).
- **Non-retryable client `HTTP 400`**: Responses with `error.code == "invalid_request"`, `invalid_parameter`, `validation_error`, `charged: true`, or any unrecognized `HTTP 400` stop immediately without automatic replay; fix the parameters or endpoint choice before retrying.

### Asynchronous Workflows

#### LinkedIn Async Tasks (`linkedin-async`)

- Creation routes (`/api/v1/linkedin/web_v2/async/create_company_profile_task`, `create_post_detail_task`, `create_user_profile_task`) always retain `side_effects: true` and return a `task_id`. Repeating a known creation in the same `--record` returns `task_exists`; an ambiguous submission returns `submission_unknown` and must be reconciled instead of blindly re-created.
- Poll status and results using `/api/v1/linkedin/web_v2/async/get_task_status` and `/api/v1/linkedin/web_v2/async/get_task_result` with the same `--record` and `{"task_id": "<returned task_id>"}`.
- The shared executor enforces a 1-second minimum query spacing and a durable polling cap of 10 queries / 60 seconds per task. Only `ready: true` with a `records` array from `get_task_result` is terminal success; per-record `error`/`error_code` is a remote failure.

#### YouTube Captions (`youtube-captions`)

- `/api/v1/youtube/web_v2/get_video_captions` always retains `side_effects: true`. Omit `language_code` first to list available caption tracks.
- When the response returns `status: processing` and `job_id`, poll `/api/v1/youtube/web_v2/get_video_captions_result` with the same `--record` (2-second minimum spacing, 10 queries / 60 seconds durable polling budget).

### YouTube V3 Same-Proxy Downloads

- `/api/v1/youtube/web_v2/get_video_streams_v3` accepts `video_id`, required `proxy_url` (fixed public exit or sticky HTTP proxy with port), optional `itags` (1–4 unique numeric strings), and `verify_download`.
- Never place proxy credentials in URL queries, command arguments, or error reports. After metadata succeeds, use `tikin-config download` as documented in [same-proxy downloads](../../tikin-setup/references/downloads.md) to verify proxy exit IP and complete stream transfers without repeating the metadata call.

### Key Platform Pagination and Input Notes

- **Douyin Search**: `fetch_general_search_v3` and `fetch_video_search_v5` start with `offset: 0`, `page: 1`, `search_id: ""`, `backtrace: ""` and carry all returned cursor values forward until `has_more: 0`.
- **Instagram V3**: `v3/get_user_*` endpoints require `username` (not `user_id`); `v3/get_hashtag_posts` pages via `max_id`.
- **Bilibili Huahuo / Web**: Check `--describe` for `upper_mid` vs `mid`. `fetch_dynamic_comments` takes either `dynamic_id` or `oid` (`pagination_str` is a JSON string); `fetch_user_post_videos_v2` uses `pn >= 1` and `1 <= ps <= 100`.
- **Weibo**: Followers use `page` / `next_page`; following uses returned `since_id` (`timestamp|offset`).
- **Xiaohongshu PGY**: Strict object bodies; `get_live_blogger_list` carries prior `seed` and `page_num`.
- **Threads**: Use `search_posts` / `search_profiles_v2` (old top/recent search routes are retired); inspect `--describe` for current pagination behavior.
- **LinkedIn**: `get_company_posts` pages via `start` (0, 50, ...); `get_user_posts` does not support pagination even if `start`/`pagination_token` appear in optional parameters.
- **WeChat MP (`wechat_mp/v2/fetch_*`)**: The 11 verified read-only `wechat_mp/v2/fetch_*` endpoints (`fetch_account_articles`, `fetch_account_profile`, `fetch_account_services`, `fetch_article_ad`, `fetch_article_comments`, `fetch_article_detail`, `fetch_article_detail_h5`, `fetch_article_stats`, `fetch_article_stats_h5`, `fetch_comment_replies`, `fetch_related_articles`) are marked read-only (`side_effects: false`) and eligible for bounded retries on temporary `fetch_failed` 400/5xx responses. Prefer `wechat_mp/v2/fetch_article_detail_h5` for article details (same `$0.01` price, more stable during batch runs); if sequential calls on `wechat_mp/v2/fetch_article_detail` (~50+ articles) hit consecutive uncharged `400 (fetch_failed)` errors, switch to `wechat_mp/v2/fetch_article_detail_h5` or cool down **60–90 seconds** before retrying.
- **TikTok Ads**: `get_location_list`, `get_configure_safety`, and `get_top_ads_filters` use `body_mode: "string?"` (pass `{}` when no Cookie is needed, or a raw JSON Cookie string when authorized). `get_top_contents_list` uses a 10-digit Unix timestamp paired with `period_dimension` (`1`=weekly, `3`=daily, `5`=long period).

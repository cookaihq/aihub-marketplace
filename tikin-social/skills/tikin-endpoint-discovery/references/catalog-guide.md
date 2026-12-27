## Tikin Dynamic Capability Catalog & Platform Workflow Guide

### Finding the current contract and cost

1. Search the [public index](https://tikin.net/catalog/index.json) by platform or keyword. A new online task uses conditional HTTP with `ETag`. A 304 reuses the matching cached bytes.
2. Run `--describe <path>` to verify the platform file's raw `spec_sha256`, method, parameter count, required fields, body shape and list price against the index. An unmatched shard cannot be used. A retired path returns migration guidance only.
3. Use `price_usd` for one successful call. When `service.pricing_mode=static`, the helper neither queries console pricing nor applies a cached overlay. Estimate each operation separately, including pages, replies and detail calls. Account usage is authoritative for actual spend.
4. The public cache lives at `%LOCALAPPDATA%\tikin-social\cache\catalog` on Windows and `${XDG_CACHE_HOME:-~/.cache}/tikin-social/catalog` on macOS/Linux. Override it with `TIKIN_CATALOG_CACHE_DIR`. Offline or unreachable sources use a matching cache and then the bundled catalog. Index bytes must match the saved hash, source and installed bundle. No user key is sent for metadata.
5. Keep the same `--record` for pagination and status checks. The helper revalidates locally without extra metadata calls when the snapshot still matches. After an upgrade it checks current operations and prices before proceeding. It preserves the original record on a local rejection.

### Parameter and migration checks

`any_of` requires at least one value in each group. `exactly_one` requires one. `requires` maps each supplied field to its dependencies. Read nested `items` and `properties`, including lengths, limits and patterns. Zero and false count as present. Supply real task values for incomplete examples marked by `example_warnings`.

Each `ordered_pairs` entry requires the first value to be at most the second when both are present. Use `maximumDecimal` to read a large integer limit without rounding. A field with `consistentNoteTypes` requires repeated note IDs to use the same type, including the default. Newly listed reads absent from the installed catalog are not automatically replayed after an uncertain submission.

For IDs above `9007199254740991`, use the original decimal string when building a JSON request. Do not convert through a floating-point number. If a previous submission is uncertain, changing between a legacy query and the same POST body cannot make it safe to repeat.

If a batch appears online before the installed version supports its recovery rules, an uncertain submission pauses that operation within the record, including reordered inputs. Keep the record, reconcile the outcome and charges, and check for the client update before continuing. Other operations remain available.

- Bilibili video comments start at `pn=1`. Kuaishou hot-board detail uses the integer `boardId` with default 1.
- In Douyin Xingtu creator search, `price_type=2` means embedded video and `71` means custom video. The former duration categories 1, 2 (21–60 seconds) and 3 have been removed. Do not convert saved filters. Set the new type when supplying either price bound.
- Instagram V2 account info takes exactly one of `username` and `user_id`. Xiaohongshu Web V3 note detail takes at least one of `note_id` and `share_text`.
- YouTube caption creation requires `video_id` or `video_url`. Weibo V2 user lookup requires `uid` or `custom`. Where these requirements appear only in catalog notes, `--describe` identifies the source as `constraints_source=catalog_notes` and the same check runs before submission.
- For a discontinued operation read its migration hint. Verify the schema, price, pagination and output before making a fresh request. Five retired operations currently have no equivalent.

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

Before sending any `/api/v1/*` business call, `tikin-config request` lightly normalizes common input glitches (extracting a clean URL from share copy in `share_text`/`share_url`/`url` and omitting empty-string optional locator keys such as `"note_id": ""` when another non-empty field is supplied) and validates the supplied JSON, field constraints and alternative input groups locally. On mismatch it exits non-zero with `"status": "invalid_parameters"`, `"sent": false`, missing/invalid details, and `request_example` — spending zero balance.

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

### Batch prices and additional platforms

Treat prices below as examples from the bundled static index. Recheck the selected operation with `--describe`. Use [batch results](../../tikin-setup/references/requests.md#batch-results) for incomplete selections and follow-up estimates.

| Goal | Operation and limits |
|---|---|
| Douyin public play counts | Web `fetch_video_play_count` accepts one ID for $0.001. `fetch_multi_video_play_count` takes up to 20 comma-separated IDs for $0.02. Inspect `success` and `is_available` before using a count. |
| Threads and Instagram | Use V2 for paged post searches. Threads V4 post details accept an ID or URL. Instagram V1 `fetch_media_id_by_url` converts a link to a media ID for $0.001 when required. |
| Bilibili episodes | Under `bilibili/web`, `fetch_bangumi_detail` takes exactly one of `ep_id` or `season_id`. For `fetch_bangumi_comments`, follow the [episode paging instructions](#episode-comments). |
| Bilibili games | Under `bilibili/web`, use `search_games` or `search_game_guides` with `keyword`. Use a positive `game_base_id` up to `9223372036854775807` for `fetch_game_detail`, `fetch_game_content`, `fetch_related_games` and `fetch_game_comments`. Add `comment_no` for `fetch_game_comment_replies`. Match `fetch_game_ranking_types` to `fetch_game_ranking` and use `fetch_game_test_schedule` for trials. Paged calls start at 1 and accept at most 20 rows. Each game or episode call costs $0.001. |
| Reddit App | Use `fetch_explore_feed` or `fetch_topic_feed` with the latter's `tx1_` topic ID. Check `sort`, `time` and language tags. `fetch_generated_posts` and `fetch_generated_comments` return compact cards for up to 30 comma-separated IDs prefixed with `t3_` and `t1_` respectively. Each request costs $0.001. |
| Weibo Web V2 | Use `fetch_video_detail` and `fetch_video_comments` with the full `1034:` video object ID as `oid`. For a post link, obtain `data.page_info.object_id` from `fetch_post_detail`. If only post comments are needed use `fetch_post_comments` with the post ID directly. Video comments accept `count` from 1 to 20. Omit `max_id` initially, then pass the returned value. Stop on an empty or zero cursor. Each video call costs $0.001. |

For a Bilibili game ID above `9007199254740991`, send a decimal string. Use the exact limit in `parameters[].maximumDecimal` to avoid losing digits in a floating-point conversion.

### Episode comments

Keep `ep_id` and `mode` unchanged. On page one omit `pagination_str` or use the JSON string `"{\"offset\":\"\"}"`. For subsequent pages read `data.data.cursor.pagination_reply.next_offset` as a string and set `pagination_str` to `json.dumps({"offset": next_offset})` or its equivalent. Keep only the string member `offset` and stay within 16,384 characters. Never parse, reformat or numerically convert the offset itself.

Stop when `data.data.cursor.is_end` is true or the task budget is reached. An offset may repeat. If the response lacks a usable cursor, preserve the page and report the gap. Merge `top_replies` and `replies` by `rpid` across pages. The reported total may exceed the accessible count.

### Key Platform Pagination and Input Notes

- **Douyin Search**: `fetch_general_search_v3` and `fetch_video_search_v5` start with `offset: 0`, `page: 1`, `search_id: ""`, `backtrace: ""` and carry all returned cursor values forward until `has_more: 0`.
- **Instagram V3**: `v3/get_user_*` endpoints require `username` (not `user_id`); `v3/get_hashtag_posts` pages via `max_id`.
- **Bilibili Huahuo / Web**: Check `--describe` for `upper_mid` vs `mid`. `fetch_dynamic_comments` takes either `dynamic_id` or `oid` (`pagination_str` is a JSON string); `fetch_user_post_videos_v2` uses `pn >= 1` and `1 <= ps <= 100`.
- **Weibo**: Followers use `page` / `next_page`; following uses returned `since_id` (`timestamp|offset`).
- **Xiaohongshu PGY**: Strict object bodies; `get_live_blogger_list` carries prior `seed` and `page_num`.
- **Threads** uses `search_posts` for a simple lookup. For paging use `search_posts_v2`, `search_top_v2`, `search_recent_v2` or `search_profiles_v2`. Keep the operation, non-blank `query` (1–512 characters) and filters constant. While `has_more=true`, copy response `next_cursor` to request `end_cursor`. Profiles have up to 20 results per page, deduplicated by `pk`. Stop on missing or repeated cursors. Results expire after one hour.
- **LinkedIn** uses different offsets per operation. For `get_company_posts`, the catalog gives `start=0` for page one and `start=10` for page two. Ignore `pagination_token`. For `search_jobs`, use `start=0` then `start=25`. Stop if the results repeat or the budget runs out. Neither `start` nor `pagination_token` pages through `get_user_posts`. Select the desired posts, comments or reactions with `type`.
- **WeChat MP (`wechat_mp/v2/fetch_*`)**: The 11 verified read-only `wechat_mp/v2/fetch_*` endpoints (`fetch_account_articles`, `fetch_account_profile`, `fetch_account_services`, `fetch_article_ad`, `fetch_article_comments`, `fetch_article_detail`, `fetch_article_detail_h5`, `fetch_article_stats`, `fetch_article_stats_h5`, `fetch_comment_replies`, `fetch_related_articles`) are marked read-only (`side_effects: false`) and eligible for bounded retries on temporary `fetch_failed` 400/5xx responses. Prefer `wechat_mp/v2/fetch_article_detail_h5` for article details (same `$0.01` price, more stable during batch runs); if sequential calls on `wechat_mp/v2/fetch_article_detail` (~50+ articles) hit consecutive uncharged `400 (fetch_failed)` errors, switch to `wechat_mp/v2/fetch_article_detail_h5` or cool down **60–90 seconds** before retrying.
- **TikTok Ads**: `get_location_list`, `get_configure_safety`, and `get_top_ads_filters` use `body_mode: "string?"` (pass `{}` when no Cookie is needed, or a raw JSON Cookie string when authorized). `get_top_contents_list` uses a 10-digit Unix timestamp paired with `period_dimension` (`1`=weekly, `3`=daily, `5`=long period).

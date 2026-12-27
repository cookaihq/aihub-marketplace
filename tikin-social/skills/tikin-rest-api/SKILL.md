---
name: tikin-rest-api
metadata:
  version: "5.1.0"
description: v5.1.0｜通过共享请求工具调用 Tikin REST API，并保存本地错误报告。涵盖服务地址、Bearer 鉴权、统一 POST /api/v1/{platform}/... 传输、分页、限流、重试、错误处理，以及单次调用费用与余额信息；适用于直接调用 Tikin 数据接口。
---

# tikin — REST API

## 配置页面快捷入口

先分流：显式调用本 Skill 后，内容去掉首尾空白后恰为 `配置`、`配置页面`、`打开配置`、`打开配置页面`、`设置`、`设置页面`、`打开设置`、`打开设置页面` 中任一项时，直接按[配置快捷分支](../tikin-setup/references/credential-setup.md#配置页面快捷入口)打开本 Plugin 的统一配置中心，caller 为 `tikin-rest-api`。先取得可用链接和实际期限，交付后结束本次请求。

仅这些完整短语进入快捷分支；带业务正文、预设、参数或字面 `--` 的请求继续原流程。

新建、继续或交付业务任务前，读取并遵守[任务保存与产物页面](../tikin-setup/references/artifacts.md)；它规定任务命名、可靠会话/Agent 身份、最终文件登记与页面入口。离线查询或配置本身不创建成果任务。

纯凭证请求、首次配置或实际配置错误时，先按[统一凭证流程](../tikin-setup/references/credential-setup.md)检查真实来源并实际打开本 Plugin 配置中心；不为检查密钥执行整套 tikin-setup。已有可读配置正常执行业务，保留实际 caller、cwd、全局开关和原任务提交状态。

## 默认 Skill 检查

每次会话首次使用本 Plugin 时，先按[默认 Skill 检查与提醒](../tikin-setup/references/default-skills.md)核对当前 Agent 的实际规则。已有等效默认规则或已关闭提醒时不询问；否则按该流程的固定顺序和推荐项提供选择；选择设为默认后直接设置，完成后展示内容。同一 Plugin 本会话只提示一次，不阻塞当前任务；禁用全局配置时跳过。

Direct HTTP access to all 1,000+ tikin endpoints. Use `tikin-endpoint-discovery` to find the
right path, then call it here.

Before constructing a request, read the [dynamic catalog and workflow guide](../tikin-endpoint-discovery/references/catalog-guide.md) and run `tikin-find-endpoint --describe <path>` to confirm the current `body_mode`, required parameters, constraints, list price per successful call, Cookie prerequisites, and async task workflow (YouTube captions / LinkedIn tasks). `tikin-config request` validates parameters locally before sending any business HTTP request and checks the local contract again on `--record`. Unchanged pages reuse the verified snapshot without metadata HTTP.

## Runtime gate

On the first tikin use in each Agent session, follow the `tikin-setup` session update gate once
without blocking this task. Before the first tikin API call for the current user task:

1. Determine every affected platform. If this task disables global configuration, do not read
   `~/.config/tikin-social/settings.json`; use the built-in routing
   `{"routing":{"default":"auto","platforms":{}}}` and pass `--no-global-config` before every
   helper subcommand. Otherwise read that file as JSON from the runtime user’s home directory
   (no XDG or legacy alias lookup), using the same built-in routing when the file is absent.
2. Resolve each policy from `routing.platforms[platform]`, then `routing.default`. An explicit
   instruction in the current user request wins over stored settings.
3. For any `confirm` platform, ask once for the whole task and group the affected
   platforms/actions. Do not ask again for pagination within the approved task.
4. Never request a supported user-provided social-media content URL with `curl`, WebFetch, or a
   generic browser fetch. Parse identifiers locally or pass the original URL/share text to tikin.
   Calls to the configured tikin base URL and downloads from final media URLs returned by tikin are
   allowed.
5. Before any business API request, read [shared requests and local error reports](../tikin-setup/references/requests.md). Use `tikin-config request` with this Skill as caller and reuse the returned `--record` for the same task. Follow that reference for concise failure replies identifying aihub-tikin and at most one “查看错误详情” link; automatic retries stay inside the helper.

If the loader reports a missing key or there is evidence of a configuration problem, follow the linked credential flow. If the user declines tikin, explain the
limitation and ask before selecting an alternative; do not silently fetch the original page.

## Essentials

- **Base URL:** `https://console.tikin.net` (override with `TIKIN_BASE_URL`).
- **Auth header:** `Authorization: Bearer $TIKIN_API_KEY`.
- **Path scheme:** `/api/v1/{platform}/{api}/{action}` — e.g. `/api/v1/tiktok/app/v3/fetch_one_video`.
- All `/api/v1/*` calls use `POST` and `Content-Type: application/json`. Supply `body`, using `{}` for parameterless operations. Existing GET + query files for `body_mode=none` still become a JSON object. `GET /api/usage/token/` stays GET.
- Before sending, inspect `constraints`. Supply at least one non-blank value per `any_of` group, exactly one per `exactly_one` group and all dependencies in `requires`. Zero and false count as supplied. Check nested fields, enum, length, numeric, array and pattern limits. Use `--dry-run` to check without a business request.
- Specify each scalar once across the URL, query and body. Recreate a former Xingtu duration filter only after choosing the current type. To request embedded video, start a fresh POST with `price_type=2` in the body. A legacy query or old task will stop locally.
- `invalid_parameters` with `sent=false` spends no balance. Complete missing values from the user's input. On `retired_endpoint` explain the migration hint and any price or pagination change. Never forward old input automatically. On `catalog_mismatch` refresh the catalog or repair the installation. A prior record cannot authorize an unknown path.

## Action — example request files

```json
{
  "original_request": "<用户原始需求原文>",
  "method": "POST",
  "side_effects": false,
  "path": "/api/v1/tiktok/app/v3/fetch_one_video",
  "body": {
    "aweme_id": "7372484719365098283"
  }
}
```

```json
{
  "original_request": "<用户原始需求原文>",
  "method": "POST",
  "side_effects": false,
  "path": "/api/v1/instagram/v2/fetch_user_info",
  "body": {
    "username": "instagram"
  }
}
```

```json
{
  "original_request": "<用户原始需求原文>",
  "method": "POST",
  "path": "/api/v1/douyin/search/fetch_general_search_v1",
  "body": {
    "keyword": "美食",
    "offset": 0,
    "count": 10
  }
}
```

```json
{
  "original_request": "<用户原始需求原文>",
  "method": "POST",
  "path": "/api/v1/tiktok/app/v3/fetch_multi_video",
  "body": [
    "7372484719365098283",
    "7372484719365098284"
  ]
}
```

Save each JSON example as a separate request file and execute it through the shared helper. Use the actual original user request. See [Reliability](#reliability) for failure handling.

Paths, methods, and parameters are exactly as returned by `tikin-find-endpoint` (the
`tikin-endpoint-discovery` skill's bundled search CLI) — pass them through unchanged.

## Pagination (param name varies by platform)

| Platform | Cursor param | Notes |
|---|---|---|
| TikTok / Douyin | `max_cursor` / `cursor` | response returns next cursor + `has_more` |
| Instagram | `pagination_token` | pass the token from the previous response |
| YouTube | `continuation_token` | pass to `..._replies` / next-page endpoints |
| Twitter | `cursor` | from previous timeline response |
| Threads profile search V2 | `end_cursor` | When `has_more=true` copy `next_cursor`, keep `query` unchanged and deduplicate by `pk`. Results expire after one hour. |
| Xiaohongshu | `cursor` (+ `index`) | |

Loop until the response's `has_more` is false or no next cursor is returned. **Each page is a
billed call — every loop needs a budget** (see [Reliability](#reliability); hand off to
`tikin-bulk-data-export` for big jobs).

## Reliability

**This section is the single source of truth for timeouts, retries, and pagination budgets across
every tikin skill.** Other skills point here instead of restating the numbers.

### Batch responses

Before a multi-item request, inspect [batch results](../tikin-setup/references/requests.md#batch-results) and the operation's `--describe` output. The protected batch operations are Douyin Web multi-video play counts and Reddit App generated posts and comments. Run `--dry-run` to inspect the request estimate. The executor leaves the operation and original input intact. Choose the least expensive option that supplies the required fields.

An accepted request can return `batch.status=partial`. Keep the successful rows. Inspect missing, failed, unavailable and unresolved input positions before planning individual follow-ups. Never replay a submitted whole batch on a timeout, transient server response or partial success. `batch_already_requested` means the same selection was already attempted within the record. Resolve the prior result before any further spend.

### Timeouts and retries

The shared helper implements 30-second API requests and a 90-second invocation budget.
At most 3 attempts are allowed in a transient failure sequence for verified reads, using 1s/2s
fallback backoff. Set `side_effects: false` when constructing a verified read. Valid numeric/date Retry-After
is honored in full and persists across processes. A wait beyond the time budget returns
`cooldown` with the next allowed time. Temporary connection errors, HTTP 429/5xx and
recognized temporary JSON business errors share this limit. For HTTP 400 on verified reads, the
helper recognizes both structured temporary uncharged failures (`error.code == "fetch_failed"` or
`error.retryable: true` with `error.charged` not true) and legacy `detail.message` starting with
`Request failed. Please retry.` and containing `You won't be charged for this request.`. Explicit
validation or client parameter errors (`error.code == "invalid_request"`, `invalid_parameter`,
`validation_error`), charged HTTP 400 responses, other HTTP 400/422 responses, and authentication,
permission, balance, certificate and terminal task errors stop without retry. The 11 verified
read-only WeChat MP `wechat_mp/v2/fetch_*` endpoints are eligible for replay-safe retry when
`side_effects: false`. For WeChat MP article details, prefer `wechat_mp/v2/fetch_article_detail_h5`
(same `$0.01` per call, more stable during sequential batches); if sequential calls to
`wechat_mp/v2/fetch_article_detail` (~50+ articles) encounter consecutive uncharged `HTTP 400`
(`fetch_failed`) responses, switch to `wechat_mp/v2/fetch_article_detail_h5` or cool down
**60–90 seconds** before retrying. Unknown operations and
GET calls that may create tasks retain write protection; only DNS failure or connection
refusal proves nothing was sent. An ambiguous result preserves the original record and
must not be replayed. Use an existing task's query if available.
Report generation never changes these decisions. Do not wrap the helper in another retry loop.

Final media downloads use a 300-second limit (curl.exe on native Windows); explicitly raise
the limit for unusually large files. API `timeout_seconds` can be set to a positive finite
value no greater than 300 in the request JSON. Keep every polling operation within a wall-clock
deadline; on expiry preserve the task ID and report waiting instead of resubmitting.

### Pagination budget

- Follow the operation's documented rate limit and actual Retry-After. There is no uniform
  10 RPS allowance across all operations; use sequential calls when the limit is unknown.
- When the user gave a target (row count, post count, time window), that target is the budget.
- **When the user gave no target, the default budget is 50 pages or 5,000 items, whichever comes
  first.** Retries do not count against it — only pages actually retrieved do.
- Stop the loop on whichever comes first: `has_more` is false / no next cursor, the user's target,
  or the default budget.
- **When the budget stops the loop, say so explicitly** — report it as `budget exhausted`, state
  how many pages and items were fetched, whether more data remains (`has_more` still true), and the
  cursor to resume from. Never truncate silently and never present a budget-capped pull as complete.

## Cost & balance awareness

tikin bills per call against your prepaid balance. Check balance/usage anytime:

```json
{
  "original_request": "<用户原始需求原文>",
  "method": "GET",
  "path": "/api/usage/token/"
}
```

Sum planned calls × `price_usd` for each operation, including reply pages and follow-up detail calls. In static mode use the verified catalog and do not probe console pricing. The four LinkedIn company-post, user-post, job-detail and job-search calls each cost $0.05 at the current list rate. Check the selected operation again when budgeting. Zero-priced result checks still consume request and polling limits.

`billing.estimated_usd` estimates the current invocation at list rates. After retries, read `attempts`, `known_estimate_usd` and `unknown_attempts` together. Explicitly charged responses stop retries even on a temporary error. Use the usage ledger for actual charges and account multipliers. A missing response or ambiguous failure can leave the estimate null. Preserve the record and reconcile before another paid attempt.

On Xiaohongshu Web V3 single-note lookups the gateway can accept a request but the note can remain unavailable. Treat `note_unavailable` as a failure even with HTTP 200. The `accepted_with_error` estimate covers one call unless the service reports an explicit charge decision. Check usage before any further attempt.

For `linkedin/web_v2/get_user_profile`, pass the complete public profile URL in `url`. With `code=200`, a `data` object containing only `error`, `error_code` and `input` can still represent a billed failure. On `profile_unavailable`, do not export the error as a profile. Check the URL and actual charge before deciding whether to request it again. The current list price is $0.008 per call.

## Verification gate

Before claiming success:
1. HTTP 2xx and body is valid JSON; also inspect helper status and business error fields.
2. Not an auth/balance error (401 / insufficient balance).
3. Expected fields present (e.g. a video fetch returns a play/download URL).

## Red flags

- Hardcoding the API key in code/commits — always read `$TIKIN_API_KEY`.
- A `curl` call with no `--max-time` — one hung connection stalls the whole task.
- Retrying a 401/403/404/422 — it will fail identically; fix the cause instead.
- Unbounded pagination loops (runs up cost).
- Reporting a budget-capped pull as if it were complete.
- Ignoring `has_more` / next-cursor and re-fetching page 1.

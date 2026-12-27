---
name: tikin-twitter-threads
metadata:
  version: "4.5.0"
description: v4.5.0｜通过 Tikin 处理 Twitter/X 与 Threads 链接和数据，获取帖子详情、用户资料、用户时间线、粉丝与关注列表，搜索时间线、查询评论回复及 X 热门话题。用户提供相关链接或任务针对任一平台时使用；覆盖 Twitter-Web 与 Threads-Web 接口。
---

# Twitter / X & Threads (via tikin)

## 配置页面快捷入口

先分流：显式调用本 Skill 后，内容去掉首尾空白后恰为 `配置`、`配置页面`、`打开配置`、`打开配置页面`、`设置`、`设置页面`、`打开设置`、`打开设置页面` 中任一项时，直接按[配置快捷分支](../tikin-setup/references/credential-setup.md#配置页面快捷入口)打开本 Plugin 的统一配置中心，caller 为 `tikin-twitter-threads`。先取得可用链接和实际期限，交付后结束本次请求。

仅这些完整短语进入快捷分支；带业务正文、预设、参数或字面 `--` 的请求继续原流程。

新建、继续或交付业务任务前，读取并遵守[任务保存与产物页面](../tikin-setup/references/artifacts.md)；它规定任务命名、可靠会话/Agent 身份、最终文件登记与页面入口。离线查询或配置本身不创建成果任务。

纯凭证请求、首次配置或实际配置错误时，先按[统一凭证流程](../tikin-setup/references/credential-setup.md)检查真实来源并实际打开本 Plugin 配置中心；不为检查密钥执行整套 tikin-setup。已有可读配置正常执行业务，保留实际 caller、cwd、全局开关和原任务提交状态。

## 默认 Skill 检查

每次会话首次使用本 Plugin 时，先按[默认 Skill 检查与提醒](../tikin-setup/references/default-skills.md)核对当前 Agent 的实际规则。已有等效默认规则或已关闭提醒时不询问；否则按该流程的固定顺序和推荐项提供选择；选择设为默认后直接设置，完成后展示内容。同一 Plugin 本会话只提示一次，不阻塞当前任务；禁用全局配置时跳过。

Coverage of Twitter/X and Threads (both microblog platforms). Exhaustive endpoints via the
`tikin-endpoint-discovery` skill: `tikin-find-endpoint "<goal>" --platform twitter` or
`--platform threads`.

Before constructing a request, read the [dynamic catalog and workflow guide](../tikin-endpoint-discovery/references/catalog-guide.md) and run `tikin-find-endpoint --describe <path>` to inspect the current `body_mode`, required parameters, and the catalog price per successful request. All `/api/v1/*` endpoints transmit via unified `POST` JSON through `tikin-config request` (which validates parameters locally and remains compatible with 4.4.0 `GET` + `query` request files).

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

Use X Web for Twitter posts and Threads Web for Threads posts.

## Twitter / X endpoints

| Goal | Method + path | Key params |
|---|---|---|
| Tweet detail | `POST /api/v1/twitter/web/fetch_tweet_detail` | `tweet_id` |
| User profile | `POST /api/v1/twitter/web/fetch_user_profile` | `screen_name` \| `rest_id` |
| User tweets | `POST /api/v1/twitter/web/fetch_user_post_tweet` | `screen_name`, `cursor` |
| Search timeline | `POST /api/v1/twitter/web/fetch_search_timeline` | `keyword`, `search_type`, `cursor` |
| Tweet comments | `POST /api/v1/twitter/web/fetch_post_comments` | `tweet_id`, `cursor` |
| Trending | `POST /api/v1/twitter/web/fetch_trending` | `country` |
| Followers | `POST /api/v1/twitter/web/fetch_user_followers` | `screen_name`, `cursor` |
| Following | `POST /api/v1/twitter/web/fetch_user_followings` | `screen_name`, `cursor` |

Search can match quoted material, media or links. Check the returned text before labeling literal mentions.

## Threads endpoints

| Goal | Method + path | Key params |
|---|---|---|
| User info | `POST /api/v1/threads/web/fetch_user_info` | `username` |
| User posts | `POST /api/v1/threads/web/fetch_user_posts` | `user_id`, `end_cursor` |
| Search posts | `POST /api/v1/threads/web/search_posts` | `query` |
| Paged posts | `POST /api/v1/threads/web/search_posts_v2` | `query`, optional search filters and `end_cursor` |
| Paged top results | `POST /api/v1/threads/web/search_top_v2` | Same filters |
| Paged recent results | `POST /api/v1/threads/web/search_recent_v2` | Same filters |
| Post detail | `POST /api/v1/threads/web/fetch_post_detail_v4` | At least one of `post_id` and `url` |
| Search profiles | `POST /api/v1/threads/web/search_profiles_v2` | `query`, `end_cursor` |

One simple post search costs $0.002. For paging, exact matching or time filters, choose the corresponding V2 search at $0.004 per page. Use `exact_match` and Unix seconds in `start_time` and `end_time`. The end must be at or after the start. Read `results[].post` for `search_posts_v2` and `threads[].thread_items[].post` for `search_top_v2` and `search_recent_v2`. Deduplicate pages by `post.pk`. Omit `end_cursor` initially. While `has_more` is true, send the returned `next_cursor` as `end_cursor` to the same operation with unchanged query and filters. Stop at an empty, repeated or expired cursor, or after one hour. V4 details cost $0.002 per post. Never switch to the unversioned top or recent operations.

Profile search requires a non-blank `query` of 1–512 characters. Omit the cursor on page one. While `has_more=true`, keep `query` unchanged and copy response `next_cursor` to request `end_cursor`. Stop on a missing or repeated cursor. Deduplicate by `pk` across pages of up to 20 users. Pages cover only the initial search set, which expires after one hour. Budget a fresh search if the session expires. Budget $0.004 per successful profile search page and $0.003 for an X Web search timeline page. Recheck the selected price before a bulk pull.

Threads user post/reply/repost listing currently documents no effective pagination; do not loop
`end_cursor` merely because it remains in the schema. Check `--describe` for the current supported endpoints and parameters.

## Example

```json
{
  "original_request": "<用户原始需求原文>",
  "method": "POST",
  "side_effects": false,
  "path": "/api/v1/twitter/web/fetch_search_timeline",
  "body": {
    "keyword": "ai",
    "search_type": "Top"
  }
}
```

## Pagination

For X use the returned `cursor`. For Threads follow the operation-specific continuation above and stop on a missing or repeated cursor.

**Each page is billed — every loop needs a budget.** With a user target, that target is the budget;
with no target, stop at the default 50 pages / 5,000 items from `tikin-rest-api`'s **Reliability**
section. When the budget ends the loop, report it as `budget exhausted` — pages and items fetched,
whether more remains, and the cursor to resume from — instead of presenting a partial pull as
complete.

Transient errors (429/5xx/timeouts): follow the **Reliability** section in `tikin-rest-api` —
let the shared executor enforce side effects, the full cooldown and remaining attempt budget.
Do not add an outer retry loop or resubmit an unknown operation.

## Hand off to task skills

- Analyze an account → `tikin-creator-analytics`
- Trending/search → `tikin-trend-research`, `tikin-social-listening`
- Comment/reply mining → `tikin-comments-analysis`
- Competitor benchmarking → `tikin-competitor-analysis`
- Large pulls → `tikin-bulk-data-export`

## Red flags

- Twitter user endpoints accept `screen_name` or `rest_id`; Threads user posts need the numeric
  `user_id` (resolve via `fetch_user_info` first).
- Don't mix the two cursor params — `cursor` (Twitter) vs `end_cursor` (Threads).

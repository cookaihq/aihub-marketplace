---
name: tikin-instagram
metadata:
  version: "4.5.0"
description: v4.5.0｜通过 Tikin 处理 Instagram 链接与数据，获取用户资料和帖子，搜索用户、Reels、话题标签、音乐和地点，查询评论、回复及标签内容流。用户提供 Instagram 链接或任务针对该平台时使用；覆盖 Instagram V2 接口。
---

# Instagram (via tikin)

## 配置页面快捷入口

先分流：显式调用本 Skill 后，内容去掉首尾空白后恰为 `配置`、`配置页面`、`打开配置`、`打开配置页面`、`设置`、`设置页面`、`打开设置`、`打开设置页面` 中任一项时，直接按[配置快捷分支](../tikin-setup/references/credential-setup.md#配置页面快捷入口)打开本 Plugin 的统一配置中心，caller 为 `tikin-instagram`。先取得可用链接和实际期限，交付后结束本次请求。

仅这些完整短语进入快捷分支；带业务正文、预设、参数或字面 `--` 的请求继续原流程。

新建、继续或交付业务任务前，读取并遵守[任务保存与产物页面](../tikin-setup/references/artifacts.md)；它规定任务命名、可靠会话/Agent 身份、最终文件登记与页面入口。离线查询或配置本身不创建成果任务。

纯凭证请求、首次配置或实际配置错误时，先按[统一凭证流程](../tikin-setup/references/credential-setup.md)检查真实来源并实际打开本 Plugin 配置中心；不为检查密钥执行整套 tikin-setup。已有可读配置正常执行业务，保留实际 caller、cwd、全局开关和原任务提交状态。

## 默认 Skill 检查

每次会话首次使用本 Plugin 时，先按[默认 Skill 检查与提醒](../tikin-setup/references/default-skills.md)核对当前 Agent 的实际规则。已有等效默认规则或已关闭提醒时不询问；否则按该流程的固定顺序和推荐项提供选择；选择设为默认后直接设置，完成后展示内容。同一 Plugin 本会话只提示一次，不阻塞当前任务；禁用全局配置时跳过。

Deep coverage of Instagram via the V2 API. Exhaustive endpoints via the
`tikin-endpoint-discovery` skill: `tikin-find-endpoint "<goal>" --platform instagram`.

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

Use Instagram V2 for routine lookups. A full post link can be converted with V1 when a numeric media ID is required.

## Key endpoints

| Goal | Method + path | Key params |
|---|---|---|
| User info | `POST /api/v1/instagram/v2/fetch_user_info` | `username` \| `user_id` |
| User posts | `POST /api/v1/instagram/v2/fetch_user_posts` | `username` \| `user_id`, `pagination_token` |
| User reels | `POST /api/v1/instagram/v2/fetch_user_reels` | `username` \| `user_id`, `pagination_token` |
| User stories | `POST /api/v1/instagram/v2/fetch_user_stories` | `username` \| `user_id` |
| Post info | `POST /api/v1/instagram/v2/fetch_post_info` | `code_or_url` |
| Search users | `POST /api/v1/instagram/v2/search_users` | `keyword` |
| General search | `POST /api/v1/instagram/v2/general_search` | `keyword`, `pagination_token` |
| Search reels | `POST /api/v1/instagram/v2/search_reels` | `keyword`, `pagination_token` |
| Search hashtags | `POST /api/v1/instagram/v2/search_hashtags` | `keyword` |
| Hashtag posts | `POST /api/v1/instagram/v2/fetch_hashtag_posts` | `keyword`, `feed_type`, `pagination_token` |
| Account information | `POST /api/v1/instagram/v2/fetch_user_about_info` | Exactly one of `username` and `user_id` |
| Post comments | `POST /api/v1/instagram/v2/fetch_post_comments` | `code_or_url`, `sort_by`, `pagination_token` |
| Comment replies | `POST /api/v1/instagram/v2/fetch_comment_replies` | `code_or_url`, `comment_id`, `pagination_token` |
| Shortcode → media id | `POST /api/v1/instagram/v2/shortcode_to_media_id` | `shortcode` |
| Post link → media ID | `POST /api/v1/instagram/v1/fetch_media_id_by_url` | `url`, $0.001 |

If the next operation accepts `code_or_url`, pass the original locator directly and skip the extra conversion call. Reuse a previously confirmed media ID for the same post.

## Moving from V1

Use V2 for account information and post comments. For replies prefer `v2/fetch_comment_replies` ($0.002) with `code_or_url`, `comment_id` and the returned `pagination_token`. If a media ID workflow requires V3, inspect `POST /api/v1/instagram/v3/get_comment_replies` ($0.008) with `media_id`, `comment_id` and `min_id`. Include each reply page in the budget. Restart pagination with the selected contract and never mix tokens. There is no confirmed replacement for section posts.

## Changed v3 username lookups

The affected `v3/get_user_profile`, `get_user_about`, `get_user_followers`,
`get_user_following`, `get_user_former_usernames`, `get_user_highlights`,
`get_user_reels`, `get_user_stories` and `get_user_tagged_posts` require `username`;
the old `user_id` parameter is removed. Use `--describe` for each exact v3 path
and its paging fields. Do not silently turn an ID into a username or assume the
v2 request contract applies to v3.

## Example

```json
{
  "original_request": "<用户原始需求原文>",
  "method": "POST",
  "side_effects": false,
  "path": "/api/v1/instagram/v2/fetch_user_posts",
  "body": {
    "username": "instagram"
  }
}
```

## Pagination

Everything uses `pagination_token` — pass the token returned by the previous response; stop when
none is returned.

**Each page is billed — every loop needs a budget.** With a user target, that target is the budget;
with no target, stop at the default 50 pages / 5,000 items from `tikin-rest-api`'s **Reliability**
section. When the budget ends the loop, report it as `budget exhausted` — pages and items fetched,
whether more remains, and the token to resume from — instead of presenting a partial pull as
complete.

Transient errors (429/5xx/timeouts): follow the **Reliability** section in `tikin-rest-api` —
let the shared executor enforce side effects, the full cooldown and remaining attempt budget.
Do not add an outer retry loop or resubmit an unknown operation.

## Hand off to task skills

- Download posts/reels → `tikin-social-media-downloader`
- Analyze an account → `tikin-creator-analytics`
- Hashtag work → `tikin-hashtag-research`
- Comment mining → `tikin-comments-analysis`
- Listening across keywords → `tikin-social-listening`
- Large pulls → `tikin-bulk-data-export`

## Red flags

- Post-level endpoints take `code_or_url` (the shortcode or full post URL), not the numeric id —
  convert with `shortcode_to_media_id` if needed.

---
name: tikin-comments-analysis
metadata:
  version: "4.4.0"
description: v4.4.0｜通过 Tikin 获取并分析受支持帖子或视频链接下的评论，整理情绪分布、反复出现的话题、热门评论及值得关注的问题和投诉。适用于评论分析、讨论总结，或用户提供社交媒体帖子链接的场景。
---

# Comments Analysis

## 配置页面快捷入口

先分流：显式调用本 Skill 后，内容去掉首尾空白后恰为 `配置`、`配置页面`、`打开配置`、`打开配置页面`、`设置`、`设置页面`、`打开设置`、`打开设置页面` 中任一项时，直接按[配置快捷分支](../tikin-setup/references/credential-setup.md#配置页面快捷入口)打开本 Plugin 的统一配置中心，caller 为 `tikin-comments-analysis`。先取得可用链接和实际期限，交付后结束本次请求。

仅这些完整短语进入快捷分支；带业务正文、预设、参数或字面 `--` 的请求继续原流程。

新建、继续或交付业务任务前，读取并遵守[任务保存与产物页面](../tikin-setup/references/artifacts.md)；它规定任务命名、可靠会话/Agent 身份、最终文件登记与页面入口。离线查询或配置本身不创建成果任务。

纯凭证请求、首次配置或实际配置错误时，先按[统一凭证流程](../tikin-setup/references/credential-setup.md)检查真实来源并实际打开本 Plugin 配置中心；不为检查密钥执行整套 tikin-setup。已有可读配置正常执行业务，保留实际 caller、cwd、全局开关和原任务提交状态。

## 默认 Skill 检查

每次会话首次使用本 Plugin 时，先按[默认 Skill 检查与提醒](../tikin-setup/references/default-skills.md)核对当前 Agent 的实际规则。已有等效默认规则或已关闭提醒时不询问；否则按该流程的固定顺序和推荐项提供选择；选择设为默认后直接设置，完成后展示内容。同一 Plugin 本会话只提示一次，不阻塞当前任务；禁用全局配置时跳过。

Mine a single post's comment section for sentiment and themes.

Before constructing a request, read the [dynamic catalog and workflow guide](../tikin-endpoint-discovery/references/catalog-guide.md) and run `tikin-find-endpoint --describe <path>` to confirm current `body_mode`, required parameters, enum options (such as sort order), and the catalog price per successful request. All `/api/v1/*` endpoints transmit via unified `POST` JSON through `tikin-config request` (with local pre-call validation and `--record` pagination snapshot reuse).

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

## Workflow

1. **Identify the post** (platform + id/URL).
2. **Fetch comments**, paginating to a target count (cap it):
   - TikTok: `app/v3/fetch_video_comments` (`aweme_id`, `cursor`). Douyin: `app/v3/fetch_video_comments` (`aweme_id`, `cursor`).
   - On Instagram use `v2/fetch_post_comments` and `v2/fetch_comment_replies` with `pagination_token`. Budget $0.002 for each V2 reply page. V3 replies use `media_id` and `min_id` at $0.008 each.
   - YouTube: `web_v2/get_video_comments` (+ `get_video_comment_replies`).
   - Twitter: `web/fetch_post_comments`. Xiaohongshu: `app_v2/get_note_comments`.
3. **Optional fast keywords:** TikTok `analytics/fetch_comment_keywords` (`item_id`) gives a
   comment keyword summary directly.
4. **Analyze:** sentiment breakdown, top themes with example quotes, most-liked comments, and any
   recurring questions/complaints.
5. **Deliver** a summary with cited example comments.

## Cost awareness

For Bilibili game replies keep both the game ID and comment number. For episode comments deduplicate pinned and ordinary replies. For Weibo video comments carry the full video object ID and returned cursor. [Reddit compact comment cards](../tikin-endpoint-discovery/references/catalog-guide.md#batch-prices-and-additional-platforms) can omit text needed for sentiment analysis. Check text coverage before using them. Report missing rows separately and avoid treating them as neutral comments.

Estimate comment pages and reply pages separately at their own catalog rates. Add keyword summaries only if needed. Warn for viral posts with huge threads. Check
balance/usage with
the shared request helper with `method=GET` and `path=/api/usage/token/`.

**Every comment and reply loop needs a budget.** With a user target comment count, that target is
the budget; with no target, stop at the default 50 pages / 5,000 comments from `tikin-rest-api`'s
**Reliability** section — counted across the comment and reply loops combined, not per loop. When
the budget ends the pull, report it as `budget exhausted`: comments fetched, pages fetched, and
whether more remain.

Transient errors (429/5xx/timeouts): follow the **Reliability** section in `tikin-rest-api` —
let the shared executor enforce side effects, the full cooldown and remaining attempt budget.
Do not add an outer retry loop or resubmit an unknown operation.

## Verification gate

1. Comments fetched and tied to the right post.
2. Themes/sentiment backed by quoted comments.
3. Report the sample size (comments analyzed vs. total) and whether the budget capped the pull.

## Red flags

- Summarizing 50 comments on a 50k-comment post as representative — disclose the sample.
- Unbounded reply pagination.
- Presenting a budget-capped sample as if the whole thread was read.

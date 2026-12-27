---
name: tikin-hashtag-research
metadata:
  version: "4.4.0"
description: v4.4.0｜通过 Tikin 研究话题标签或关键词，查询受支持平台的热度指标、热门与最新内容及相关标签。适用于话题标签研究、关联标签查询、内容选题，或用户提供受支持的话题标签链接。
---

# Hashtag Research

## 配置页面快捷入口

先分流：显式调用本 Skill 后，内容去掉首尾空白后恰为 `配置`、`配置页面`、`打开配置`、`打开配置页面`、`设置`、`设置页面`、`打开设置`、`打开设置页面` 中任一项时，直接按[配置快捷分支](../tikin-setup/references/credential-setup.md#配置页面快捷入口)打开本 Plugin 的统一配置中心，caller 为 `tikin-hashtag-research`。先取得可用链接和实际期限，交付后结束本次请求。

仅这些完整短语进入快捷分支；带业务正文、预设、参数或字面 `--` 的请求继续原流程。

新建、继续或交付业务任务前，读取并遵守[任务保存与产物页面](../tikin-setup/references/artifacts.md)；它规定任务命名、可靠会话/Agent 身份、最终文件登记与页面入口。离线查询或配置本身不创建成果任务。

纯凭证请求、首次配置或实际配置错误时，先按[统一凭证流程](../tikin-setup/references/credential-setup.md)检查真实来源并实际打开本 Plugin 配置中心；不为检查密钥执行整套 tikin-setup。已有可读配置正常执行业务，保留实际 caller、cwd、全局开关和原任务提交状态。

## 默认 Skill 检查

每次会话首次使用本 Plugin 时，先按[默认 Skill 检查与提醒](../tikin-setup/references/default-skills.md)核对当前 Agent 的实际规则。已有等效默认规则或已关闭提醒时不询问；否则按该流程的固定顺序和推荐项提供选择；选择设为默认后直接设置，完成后展示内容。同一 Plugin 本会话只提示一次，不阻塞当前任务；禁用全局配置时跳过。

Assess a hashtag/keyword and surface its top content and related tags.

Before constructing a request, read the [dynamic catalog and workflow guide](../tikin-endpoint-discovery/references/catalog-guide.md) and run `tikin-find-endpoint --describe <path>` to confirm current `body_mode`, required parameters, and the catalog price per successful request. All `/api/v1/*` endpoints transmit via unified `POST` JSON through `tikin-config request` (with local pre-call validation and `--record` pagination snapshot reuse).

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

1. **Pick platform(s)** and the hashtag/keyword.
2. **Pull signals + content:**
   - TikTok: `ads/get_trends_hashtag_detail` (`hashtag_id`) and `ads/get_trends_hashtag_list`;
     pull videos under a hashtag with `app/v3/fetch_hashtag_video_list` (`ch_id`).
   - Douyin: `search/fetch_general_search_v2` (POST) for hashtag/keyword content.
   - Instagram: `v2/search_hashtags` + `v2/fetch_hashtag_posts`.
   - Xiaohongshu: `app_v2/search_notes` (keyword).
   - Discover exact paths via the `tikin-endpoint-discovery` skill (`tikin-find-endpoint "hashtag" --platform <slug>`).
3. **Summarize**: estimated popularity/volume, top posts (engagement), recent momentum, and a list
   of related/co-occurring hashtags pulled from the top posts.
4. **Recommend** a tag set for the user's niche.

## Cost awareness

For Threads, use [V2 search](../tikin-twitter-threads/SKILL.md#threads-endpoints) when paging, time bounds or exact matching are required. Count each page at $0.004. Verify literal hashtag presence in the returned post before attributing volume, especially for X results that can match quoted or linked material.

Estimate detail, listing and top-post pages separately at their catalog prices. Count related-tag lookups and warn before deep pulls. Use the shared helper for timeout and retry limits.

**Budget the top-posts loop.** With a user target post count, that target is the budget; with no
target, stop at **5 pages per hashtag per platform**, inside the overall 50-page / 5,000-item
default from `tikin-rest-api`'s **Reliability** section. When the budget ends the loop, report it
as `budget exhausted` (pages and posts fetched, whether more remain) and say that the related-tag
list is derived from that sample only.

Transient errors (429/5xx/timeouts): follow the **Reliability** section in `tikin-rest-api` —
let the shared executor enforce side effects, the full cooldown and remaining attempt budget.
Do not add an outer retry loop or resubmit an unknown operation. A 404 here usually means the hashtag does not exist — report "no data", do not retry.

## Verification gate

1. Hashtag resolved (or clearly report "no data / low volume").
2. Top posts are actually tagged with the hashtag.
3. Related tags derived from real co-occurrence, not guessed.
4. Sample size stated, including whether the budget capped the pull.

## Red flags

- Inventing volume numbers — only report what the API returns; otherwise say "not available".
- Recommending banned/irrelevant tags.

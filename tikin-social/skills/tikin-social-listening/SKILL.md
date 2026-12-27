---
name: tikin-social-listening
metadata:
  version: "4.4.0"
description: v4.4.0｜通过 Tikin 查询受支持社交平台上的品牌或关键词提及，收集帖子、分析情绪、归纳主题并生成附来源的摘要。适用于品牌舆情、关键词监测、社交聆听，或以受支持链接作为查询线索。
---

# Social Listening

## 配置页面快捷入口

先分流：显式调用本 Skill 后，内容去掉首尾空白后恰为 `配置`、`配置页面`、`打开配置`、`打开配置页面`、`设置`、`设置页面`、`打开设置`、`打开设置页面` 中任一项时，直接按[配置快捷分支](../tikin-setup/references/credential-setup.md#配置页面快捷入口)打开本 Plugin 的统一配置中心，caller 为 `tikin-social-listening`。先取得可用链接和实际期限，交付后结束本次请求。

仅这些完整短语进入快捷分支；带业务正文、预设、参数或字面 `--` 的请求继续原流程。

新建、继续或交付业务任务前，读取并遵守[任务保存与产物页面](../tikin-setup/references/artifacts.md)；它规定任务命名、可靠会话/Agent 身份、最终文件登记与页面入口。离线查询或配置本身不创建成果任务。

纯凭证请求、首次配置或实际配置错误时，先按[统一凭证流程](../tikin-setup/references/credential-setup.md)检查真实来源并实际打开本 Plugin 配置中心；不为检查密钥执行整套 tikin-setup。已有可读配置正常执行业务，保留实际 caller、cwd、全局开关和原任务提交状态。

## 默认 Skill 检查

每次会话首次使用本 Plugin 时，先按[默认 Skill 检查与提醒](../tikin-setup/references/default-skills.md)核对当前 Agent 的实际规则。已有等效默认规则或已关闭提醒时不询问；否则按该流程的固定顺序和推荐项提供选择；选择设为默认后直接设置，完成后展示内容。同一 Plugin 本会话只提示一次，不阻塞当前任务；禁用全局配置时跳过。

Collect mentions of a brand/keyword across platforms, then analyze sentiment and themes.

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

1. **Define the query**: brand/keyword(s), platforms to cover, time window, target volume
   (e.g. ~100 mentions).
2. **Search each platform** using its search endpoint (one query → paginate to the target volume):
   - TikTok `app/v3/fetch_video_search_result`, Douyin `search/fetch_general_search_v2` (POST body),
     Instagram `v2/general_search`, Twitter `web/fetch_search_timeline`, YouTube
     `web_v2/get_general_search`, Xiaohongshu `app_v2/search_notes`.
   - Find exact paths via the `tikin-endpoint-discovery` skill (`tikin-find-endpoint "search" --platform <slug>`).
3. **Collect** posts/comments into one list (author, text, platform, url, timestamp, engagement).
4. **Classify sentiment** (positive / neutral / negative) per mention — reason over the text.
5. **Cluster themes** (recurring topics, complaints, praise) and pull representative quotes.
6. **Deliver a digest**: volume, sentiment breakdown, top themes with cited example posts (link
   each claim to a source URL), and 2–3 recommendations.

## Cost awareness — IMPORTANT

For paged Threads posts, use [V2 search](../tikin-twitter-threads/SKILL.md#threads-endpoints) and retain identical filters on subsequent pages. Ten successful pages cost $0.04. X Web search costs $0.003 per page. Check whether each result actually mentions the term.

Sum planned pages × the matching search price for each platform. Include separate profile or detail lookups. For example, ten X Web timeline pages at $0.003 total $0.03. State the call count, cost and coverage limits before running and check balance and usage.

```json
{
  "original_request": "<用户原始需求原文>",
  "method": "GET",
  "path": "/api/usage/token/"
}
```

**Budget every platform loop separately, and the run as a whole.** With a user target mention
count, that target is the budget; with no target, stop at **10 pages per platform** and at the
overall 50-page / 5,000-item default from `tikin-rest-api`'s **Reliability** section, whichever
comes first. When a budget ends a loop, report it as `budget exhausted` per platform: pages and
mentions fetched, whether more remain, and the cursor to resume from. A digest built on a
budget-capped sample must say so — the volume number is a floor, not a total.

Transient errors (429/5xx/timeouts): follow the **Reliability** section in `tikin-rest-api` —
let the shared executor enforce side effects, the full cooldown and remaining attempt budget.
Do not add an outer retry loop or resubmit an unknown operation. One platform failing after the permitted attempts does not abort the run: mark that platform as not
covered and continue with the rest.

## Verification gate

1. Mentions actually match the query (filter false positives).
2. Every theme/claim in the digest cites a real source URL.
3. Sentiment labels are justified by the quoted text.
4. Per-platform coverage stated: complete, budget-capped, or failed.

## Red flags

- Unbounded multi-platform pagination — runs up credits fast; always budget and warn.
- Reporting a budget-capped volume count as the true total.
- Reporting sentiment without citations.
- Counting unrelated keyword collisions as mentions.

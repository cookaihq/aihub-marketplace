---
name: tikin-trend-research
metadata:
  version: "4.4.0"
description: v4.4.0｜通过 Tikin 发现受支持平台的热点趋势，包括热门内容、上升话题标签、热门音频和排行榜。适用于查询当前热点、生成地区或垂直领域趋势报告，或以受支持链接作为趋势研究线索。
---

# Trend Research

## 配置页面快捷入口

先分流：显式调用本 Skill 后，内容去掉首尾空白后恰为 `配置`、`配置页面`、`打开配置`、`打开配置页面`、`设置`、`设置页面`、`打开设置`、`打开设置页面` 中任一项时，直接按[配置快捷分支](../tikin-setup/references/credential-setup.md#配置页面快捷入口)打开本 Plugin 的统一配置中心，caller 为 `tikin-trend-research`。先取得可用链接和实际期限，交付后结束本次请求。

仅这些完整短语进入快捷分支；带业务正文、预设、参数或字面 `--` 的请求继续原流程。

新建、继续或交付业务任务前，读取并遵守[任务保存与产物页面](../tikin-setup/references/artifacts.md)；它规定任务命名、可靠会话/Agent 身份、最终文件登记与页面入口。离线查询或配置本身不创建成果任务。

纯凭证请求、首次配置或实际配置错误时，先按[统一凭证流程](../tikin-setup/references/credential-setup.md)检查真实来源并实际打开本 Plugin 配置中心；不为检查密钥执行整套 tikin-setup。已有可读配置正常执行业务，保留实际 caller、cwd、全局开关和原任务提交状态。

## 默认 Skill 检查

每次会话首次使用本 Plugin 时，先按[默认 Skill 检查与提醒](../tikin-setup/references/default-skills.md)核对当前 Agent 的实际规则。已有等效默认规则或已关闭提醒时不询问；否则按该流程的固定顺序和推荐项提供选择；选择设为默认后直接设置，完成后展示内容。同一 Plugin 本会话只提示一次，不阻塞当前任务；禁用全局配置时跳过。

Surface trending content, hashtags, sounds, and rankings, optionally scoped to a region or niche.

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

## Sources by platform

| Platform | What | Endpoint |
|---|---|---|
| TikTok | Trending hashtags | `POST /api/v1/tiktok/ads/get_trends_hashtag_list` |
| Twitter/X | Trending topics | `POST /api/v1/twitter/web/fetch_trending` (`country`) |

For niche trends, also run keyword/hashtag search on the relevant platform skill. For other
platforms' trend sources, use the `tikin-endpoint-discovery` skill
(`tikin-find-endpoint "<goal>" --platform <slug>`).

## Workflow

1. Clarify scope: platform(s), region/country, niche/keyword, time window.
2. Pull the relevant trend boards above (one call each).
3. Normalize into a single ranked list (rank, name, volume/score, example content, platform).
4. Deliver a trend report; optionally drill into a hot hashtag via `tikin-hashtag-research`.

## Cost awareness

For Bilibili game trends, inspect [ranking types, rankings and test schedules](../tikin-endpoint-discovery/references/catalog-guide.md#batch-prices-and-additional-platforms) at $0.001 per request. Record the ranking type and collection window. Keep Reddit explore and topic feeds separate by language, sort and time range. Avoid adding engagement counts from duplicate cards.

Count each trend board once at its catalog price. Estimate extra pages and detail lookups for each trend separately. Warn before deep dives. The shared helper enforces the request timeout.

**Budget the drill-downs.** The trend boards themselves are one call each and need no budget. Once
you start pulling content under a trend, the user's target is the budget; with no target, stop
after **5 drill-downs of 2 pages each**, inside the overall 50-page / 5,000-item default from
`tikin-rest-api`'s **Reliability** section. When the budget ends the run, report it as
`budget exhausted` and name the trends that were not drilled into.

Transient errors (429/5xx/timeouts): follow the **Reliability** section in `tikin-rest-api` —
let the shared executor enforce side effects, the full cooldown and remaining attempt budget.
Do not add an outer retry loop or resubmit an unknown operation. A board that fails after the permitted attempts is reported as unavailable for that platform; the rest
of the report still runs.

## Verification gate

1. Each board returns a non-empty ranked list, or is explicitly marked unavailable.
2. Region/period filters were actually applied (echo them in the report).
3. Any trend left un-drilled because of the budget is named.

## Red flags

- Presenting Ads-API "trends" as organic virality without noting the source.
- Mixing regions/time windows in one ranked table without labeling them.

---
name: tikin-competitor-analysis
metadata:
  version: "4.4.0"
description: v4.4.0｜通过 Tikin 对比多个社交媒体账号的粉丝数、互动率、发布频率、热门内容和增长迹象。适用于账号对比，或用户提供受支持平台的账号主页链接进行竞品分析。
---

# Competitor Analysis

## 配置页面快捷入口

先分流：显式调用本 Skill 后，内容去掉首尾空白后恰为 `配置`、`配置页面`、`打开配置`、`打开配置页面`、`设置`、`设置页面`、`打开设置`、`打开设置页面` 中任一项时，直接按[配置快捷分支](../tikin-setup/references/credential-setup.md#配置页面快捷入口)打开本 Plugin 的统一配置中心，caller 为 `tikin-competitor-analysis`。先取得可用链接和实际期限，交付后结束本次请求。

仅这些完整短语进入快捷分支；带业务正文、预设、参数或字面 `--` 的请求继续原流程。

新建、继续或交付业务任务前，读取并遵守[任务保存与产物页面](../tikin-setup/references/artifacts.md)；它规定任务命名、可靠会话/Agent 身份、最终文件登记与页面入口。离线查询或配置本身不创建成果任务。

纯凭证请求、首次配置或实际配置错误时，先按[统一凭证流程](../tikin-setup/references/credential-setup.md)检查真实来源并实际打开本 Plugin 配置中心；不为检查密钥执行整套 tikin-setup。已有可读配置正常执行业务，保留实际 caller、cwd、全局开关和原任务提交状态。

## 默认 Skill 检查

每次会话首次使用本 Plugin 时，先按[默认 Skill 检查与提醒](../tikin-setup/references/default-skills.md)核对当前 Agent 的实际规则。已有等效默认规则或已关闭提醒时不询问；否则按该流程的固定顺序和推荐项提供选择；选择设为默认后直接设置，完成后展示内容。同一 Plugin 本会话只提示一次，不阻塞当前任务；禁用全局配置时跳过。

Compare several accounts head-to-head. For a single account, use `tikin-creator-analytics`.

Before constructing requests, read the [dynamic catalog and workflow guide](../tikin-endpoint-discovery/references/catalog-guide.md) and use `tikin-find-endpoint --describe <path>` when checking platform-specific schemas or the catalog price per successful request. All `/api/v1/*` calls transmit via unified `POST` JSON through `tikin-config request` (with local pre-call validation and `--record` pagination snapshot reuse).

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

1. **Collect the account list** (handles/URLs) and the platform(s).
2. **For each account, run the `tikin-creator-analytics` workflow** (resolve → profile → recent posts →
   metrics). Use the same post-count budget for every account so the comparison is fair.
3. **Build a comparison table**: followers, avg engagement, engagement rate, posts/week, top post,
   median views. One row per account.
4. **Rank and summarize**: who leads on reach vs. engagement vs. consistency; notable content
   strategies; gaps/opportunities.

## Cost awareness

Use the same eligible fields and time window for every account. For Douyin, quote full groups of 20 play counts at $0.02 and remainders at $0.001 each. Follow [batch results](../tikin-setup/references/requests.md#batch-results), deduplicate across accounts and report the number of usable observations per competitor.

For each account add the profile price, post pages × page price and planned detail calls. Sum across accounts and state the total before running. A LinkedIn profile lists at $0.008 and each posts call at $0.05. Check balance/usage with
the shared request helper with `method=GET` and `path=/api/usage/token/`.

**Budget both dimensions.** With user-stated numbers, those are the budget; with no target, the
defaults are **10 accounts and 5 post-pages per account**, inside the overall 50-page / 5,000-item
cap from `tikin-rest-api`'s **Reliability** section. When a budget ends the run, report it as
`budget exhausted`: which accounts were fully covered, which were cut short, and which were not
fetched at all — never quietly drop accounts from the comparison table.

Transient errors (429/5xx/timeouts): follow the **Reliability** section in `tikin-rest-api` —
let the shared executor enforce side effects, the full cooldown and remaining attempt budget.
Do not add an outer retry loop or resubmit an unknown operation.

## Verification gate

1. Every account resolved and has a non-empty post sample.
2. Same sample size/time window across accounts (note any account with fewer posts).
3. Rates within sane bounds.
4. Any account skipped or truncated by the budget is named in the report.

## Red flags

- Comparing accounts with wildly different sample sizes or date ranges — normalize first.
- Treating follower count alone as "winning" — lead with engagement rate.

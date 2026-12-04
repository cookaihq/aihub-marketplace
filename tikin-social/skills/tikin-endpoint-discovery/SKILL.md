---
name: tikin-endpoint-discovery
metadata:
  version: "3.3.0"
description: v3.3.0｜从 Tikin 支持的平台接口中查找合适的数据接口。适用于已知目标但不清楚接口路径，或 LinkedIn、Reddit、哔哩哔哩、微博、微信、快手、知乎、Lemon8 等没有专属 Skill 的平台；检索随包索引并对应到 REST 调用。
---

# tikin — Endpoint Discovery

## 配置页面快捷入口

先分流：显式调用本 Skill 后，内容去掉首尾空白后恰为 `配置`、`配置页面`、`打开配置`、`打开配置页面`、`设置`、`设置页面`、`打开设置`、`打开设置页面` 中任一项时，直接按[配置快捷分支](../tikin-setup/references/credential-setup.md#配置页面快捷入口)打开本 Plugin 的统一配置中心，caller 为 `tikin-endpoint-discovery`。先取得可用链接和实际期限，交付后结束本次请求。

仅这些完整短语进入快捷分支；带业务正文、预设、参数或字面 `--` 的请求继续原流程。

新建、继续或交付业务任务前，读取并遵守[任务保存与产物页面](../tikin-setup/references/artifacts.md)；它规定任务命名、可靠会话/Agent 身份、最终文件登记与页面入口。离线查询或配置本身不创建成果任务。

纯凭证请求、首次配置或实际配置错误时，先按[统一凭证流程](../tikin-setup/references/credential-setup.md)检查真实来源并实际打开本 Plugin 配置中心；不为检查密钥执行整套 tikin-setup。已有可读配置正常执行业务，保留实际 caller、cwd、全局开关和原任务提交状态。

## 默认 Skill 检查

每次会话首次使用本 Plugin 时，先按[默认 Skill 检查与提醒](../tikin-setup/references/default-skills.md)核对当前 Agent 的实际规则。已有等效默认规则或已关闭提醒时不询问；否则按该流程的固定顺序和推荐项提供选择；选择设为默认后直接设置，完成后展示内容。同一 Plugin 本会话只提示一次，不阻塞当前任务；禁用全局配置时跳过。

This skill searches the current bundled catalog, then hands off to `tikin-rest-api`.
Read the [first-batch contract and migration guide](references/first-batch.md) for
method changes, request constraints, retirement and candidate replacement status.

For selected new queries, read the [second-batch workflow guide](references/second-batch.md) before constructing a request. It records exact cohort scope, platform-specific inputs, pagination, Cookie prerequisites, prices and candidate limitations; LinkedIn task creation uses its shared asynchronous workflow.

## Runtime gate

On the first tikin use in each Agent session, follow the `tikin-setup` session update gate once
without blocking endpoint discovery. The bundled index remains searchable offline without a key.

When the user supplies a supported social-media URL, identify its platform before making a
call. If this task disables global configuration, do not read
`~/.config/tikin-social/settings.json`; use the built-in routing
`{"routing":{"default":"auto","platforms":{}}}` and pass `--no-global-config` before every
helper subcommand. Otherwise read that file as JSON from the runtime user’s home directory
(no XDG or legacy alias lookup), using the same built-in routing when the file is absent.
An explicit user instruction wins over the platform override and routing default. Ask once per
task for `confirm` platforms.

Never request the user-provided social-media content page with `curl`, WebFetch, or a generic
browser fetch. Parse identifiers locally or pass the original URL/share text to the selected tikin
endpoint. Before calling an endpoint, resolve and require the key:

Before any business API request, read [shared requests and local error reports](../tikin-setup/references/requests.md). Use `tikin-config request` with this Skill as caller and reuse the returned `--record` for the same task. Follow that reference for concise failure replies identifying aihub-tikin and at most one “查看错误详情” link; automatic retries stay inside the helper.

## Use the bundled search CLI

`scripts/tikin-find-endpoint` — bundled **inside this skill's directory** — searches a trimmed
index of every endpoint (method, path, tag, summary, params). Run it by path relative to this
skill's directory (it works from any cwd; no PATH setup needed):

```bash
# goal-based search, scoped to a platform
uv run --frozen --project "<this-skill-dir>" python "<this-skill-dir>/scripts/tikin-find-endpoint" "one video" --platform tiktok
uv run --frozen --project "<this-skill-dir>" python "<this-skill-dir>/scripts/tikin-find-endpoint" "user posts" --platform douyin
uv run --frozen --project "<this-skill-dir>" python "<this-skill-dir>/scripts/tikin-find-endpoint" "comments" --platform youtube --method GET

# no platform filter — search everything
uv run --frozen --project "<this-skill-dir>" python "<this-skill-dir>/scripts/tikin-find-endpoint" "trending hashtag"
```

(`<this-skill-dir>` = the directory containing this SKILL.md. Other skills refer to this tool
as `tikin-find-endpoint` for short — it always means this script.)

The CLI runs on this skill's own pinned interpreter, declared by `pyproject.toml`, `uv.lock`
and `.python-version` beside this file. Install the sibling `tikin-setup` Skill for the shared bootstrap. Always launch it through `uv run --frozen --project "<this-skill-dir>" python`; never through a
bare `python3` or the bare script path, which resolve to whatever the PATH happens to point at. It
needs [uv](https://docs.astral.sh/uv/) >= 0.8 — if `uv` is missing the CLI says so and prints the
install command. The CLI also re-execs itself into `<this-skill-dir>/.venv` and rebuilds that
environment from `uv.lock` when it is missing, so a wrong or absent interpreter is repaired rather
than silently used. Searching the index needs no network and no API key.

Output lines look like:
```
GET  /api/v1/tiktok/app/v3/fetch_one_video  [TikTok-App-V3-API]  params: aweme_id
```

The index lives at `references/endpoint-index.json` (beside the script, inside this skill),
ships with the skill, and is refreshed on new releases when the API surface changes.

## Map a result to a call

Before constructing a changed request, inspect the full frozen contract offline:

```text
uv run --frozen --project "<this-skill-dir>" python "<this-skill-dir>/scripts/tikin-find-endpoint" --describe /api/v1/tiktok/ads/get_location_list --method POST
```

The JSON includes the operation, referenced components, required fields, defaults,
constraints, catalog identity and snapshot price/rate. Preserve `$ref` siblings.
Catalog identity retains the frozen source hashes and records distributed hashes and
documentation-only changes separately. Placeholder-host credential-request examples
are removed; construct requests through `tikin-rest-api` with the confirmed service.
Use the method from discovery; old methods and retired operations return an explicit
local absence with migration information. Catalog `candidate` status is not service
publication evidence. A snapshot zero price does not establish current live billing.

Given `GET /api/v1/{platform}/{api}/{action}` from discovery, call it via `tikin-config request` (see `tikin-rest-api`). The helper transmits all `/api/v1/*` calls over unified `POST` JSON on the wire, accepting either the logical `query` form below or direct `"method": "POST"` with `"body": {...}` (or `{}` when no parameters are needed):

```json
{
  "original_request": "<用户原始需求原文>",
  "method": "GET",
  "path": "/api/v1/tiktok/app/v3/fetch_one_video",
  "query": {
    "aweme_id": "..."
  }
}
```

Timeouts, which failures to retry (and which never to), and pagination budgets: follow the
**Reliability** section in `tikin-rest-api`.

## Platforms without a dedicated skill

For LinkedIn, Reddit, Bilibili, Weibo, WeChat, Kuaishou, Zhihu, Lemon8, Toutiao, Xigua,
and more, discovery + REST is the path — there are no dedicated platform skills.

## Red flags

- Guessing endpoint paths instead of searching the index (paths and param names are specific).
- Forgetting param names — the CLI prints them; pass them exactly.

---
name: tikin-xiaohongshu
metadata:
  version: "4.4.0"
description: v4.4.0｜通过 Tikin 处理小红书 / RedNote 链接与数据，获取图文或视频笔记详情、用户资料、已发布笔记，搜索笔记、用户、商品和图片，查询评论及子评论。用户提供小红书链接、分享文本或任务针对小红书时使用；覆盖 Xiaohongshu App-V2 接口。
---

# Xiaohongshu / RedNote / 小红书 (via tikin)

## 配置页面快捷入口

先分流：显式调用本 Skill 后，内容去掉首尾空白后恰为 `配置`、`配置页面`、`打开配置`、`打开配置页面`、`设置`、`设置页面`、`打开设置`、`打开设置页面` 中任一项时，直接按[配置快捷分支](../tikin-setup/references/credential-setup.md#配置页面快捷入口)打开本 Plugin 的统一配置中心，caller 为 `tikin-xiaohongshu`。先取得可用链接和实际期限，交付后结束本次请求。

仅这些完整短语进入快捷分支；带业务正文、预设、参数或字面 `--` 的请求继续原流程。

新建、继续或交付业务任务前，读取并遵守[任务保存与产物页面](../tikin-setup/references/artifacts.md)；它规定任务命名、可靠会话/Agent 身份、最终文件登记与页面入口。离线查询或配置本身不创建成果任务。

纯凭证请求、首次配置或实际配置错误时，先按[统一凭证流程](../tikin-setup/references/credential-setup.md)检查真实来源并实际打开本 Plugin 配置中心；不为检查密钥执行整套 tikin-setup。已有可读配置正常执行业务，保留实际 caller、cwd、全局开关和原任务提交状态。

## 默认 Skill 检查

每次会话首次使用本 Plugin 时，先按[默认 Skill 检查与提醒](../tikin-setup/references/default-skills.md)核对当前 Agent 的实际规则。已有等效默认规则或已关闭提醒时不询问；否则按该流程的固定顺序和推荐项提供选择；选择设为默认后直接设置，完成后展示内容。同一 Plugin 本会话只提示一次，不阻塞当前任务；禁用全局配置时跳过。

Use App V2 and Web V3 note details here. Find the full list through `tikin-endpoint-discovery`.
`tikin-find-endpoint "<goal>" --platform xiaohongshu`.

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

For a known note type, use the corresponding App V2 method. For a share link of unknown type, inspect Web V3 note detail first. Check discovery for other operations.

## Key endpoints

| Goal | Method + path | Key params |
|---|---|---|
| Web V3 note detail | `POST /api/v1/xiaohongshu/web_v3/fetch_note_detail` | At least one of `note_id` and `share_text`, optional `xsec_token` |
| Video note detail | `POST /api/v1/xiaohongshu/app_v2/get_video_note_detail` | `note_id`, `share_text` |
| Image note detail | `POST /api/v1/xiaohongshu/app_v2/get_image_note_detail` | `note_id`, `share_text` |
| User info | `POST /api/v1/xiaohongshu/app_v2/get_user_info` | `user_id`, `share_text` |
| User's notes | `POST /api/v1/xiaohongshu/app_v2/get_user_posted_notes` | `user_id`, `cursor` |
| Search notes | `POST /api/v1/xiaohongshu/app_v2/search_notes` | `keyword`, `page`, `sort_type`, `note_type` |
| Search users | `POST /api/v1/xiaohongshu/app_v2/search_users` | `keyword`, `page` |
| Search products | `POST /api/v1/xiaohongshu/app_v2/search_products` | `keyword`, `page` |
| Search images | `POST /api/v1/xiaohongshu/app_v2/search_images` | `keyword`, `page` |
| Note comments | `POST /api/v1/xiaohongshu/app_v2/get_note_comments` | `note_id`, `cursor`, `index` |
| Note sub-comments | `POST /api/v1/xiaohongshu/app_v2/get_note_sub_comments` | `note_id`, `comment_id`, `cursor` |

For Web V3, extract the full URL from fresh share text and keep all query parameters. Keep a supplied `xsec_token` with the matching note and private. A token alone cannot identify a note. Even with `code=200`, check `data.success`. If false, verify the link and any charge before deciding whether to pay for a follow-up.

An HTTP 200 can contain a failed note lookup. On `note_unavailable`, do not export a note or try another method automatically. A request accepted by the gateway may cost $0.01 even when the note is unavailable. Reconcile `billing` against usage first.

## Example

```json
{
  "original_request": "<用户原始需求原文>",
  "method": "POST",
  "side_effects": false,
  "path": "/api/v1/xiaohongshu/app_v2/search_notes",
  "body": {
    "keyword": "护肤",
    "page": 1,
    "sort_type": "general"
  }
}
```

## Pagination

Note/comment lists use `cursor` (+`index` for comments); search uses `page`. Loop until the
response signals no more results.

**Each page is billed — every loop needs a budget.** With a user target, that target is the budget;
with no target, stop at the default 50 pages / 5,000 items from `tikin-rest-api`'s **Reliability**
section. When the budget ends the loop, report it as `budget exhausted` — pages and items fetched,
whether more remains, and the cursor/page to resume from — instead of presenting a partial pull as
complete.

For temporary errors, let the shared request helper enforce replay safety, the full cooldown
and remaining attempt budget. See [Reliability](../tikin-rest-api/SKILL.md#reliability).
Do not add an outer retry loop or resubmit an unknown operation.

## Hand off to task skills

- Download note media → `tikin-social-media-downloader`
- Analyze a creator → `tikin-creator-analytics`
- Search/product/keyword research → `tikin-hashtag-research`, `tikin-social-listening`
- Comment mining → `tikin-comments-analysis`
- Large pulls → `tikin-bulk-data-export`

## Red flags

- **`share_text` 只传完整 URL**。从 App 分享文案中提取链接，保留所有查询参数。支持 `xiaohongshu.com`、`xhslink.cn` 和 `xhslink.com`。文字紧接在链接后面且无法判断参数边界时，请用户单独粘贴链接，避免猜测或截断后付费查询。
- 按接口要求提供 `note_id` 或 `share_text`，省略空字段。Web V3 至少需要其中一项。
- 短链类型未知时先核对可用的定位信息和接口要求。避免为了判断类型而依次付费尝试图文和视频接口。
- Comment paging needs both `cursor` and `index`.

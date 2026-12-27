# Shared requests and local error reports

All tikin business API calls use the bundled `tikin-config request` command, including usage checks, platform queries, search, batch calls, pagination and queries of an existing asynchronous task. It loads the actual caller's configuration, captures the request and response, and saves a local report on the first HTTP, protocol or business error. Keep the existing routing and task authorization choices. Offline endpoint discovery and local configuration inspection do not send requests.

## Execute one operation

Resolve the installed `tikin-setup` directory and the actual calling Skill name. Write a request JSON outside the installation, preserving the user's original words in `original_request`. Copy the endpoint path and parameter schema from `tikin-find-endpoint --describe <path>`. For `/api/v1/*` data endpoints, the shared helper transmits every call over unified `POST /api/v1/...` with `Content-Type: application/json`: prefer `"method": "POST"` with `"body": {...}` (or `{}` when parameterless, an array for `body_mode: "array"`, a string for `body_mode: "string?"`, or `"query"` + `"body"` for `body_mode: "query+object"`); for 4.4.0 compatibility, if `body` is omitted (for example `"method": "GET"` with `query` or a bodyless `POST`), `query` is automatically encoded as the JSON object body (`{}` when empty). Direct unified `POST` + `body` specs for catalog read endpoints preserve `side_effects: false` retry safety and async task polling. Non-`/api/v1/` endpoints such as `GET /api/usage/token/` keep their declared HTTP method. Do not put API keys in this file; the helper reads the existing configuration.

```json
{
  "original_request": "读取我给出的这个 TikTok 视频详情",
  "method": "POST",
  "side_effects": false,
  "path": "/api/v1/tiktok/app/v3/fetch_one_video",
  "body": {"aweme_id": "7372484719365098283"}
}
```

The same command works in native Windows PowerShell, macOS and Linux shells; quote each actual path. No POSIX shell or curl is used for API requests:

```text
uv run --frozen --project "<installed tikin-setup directory>" python "<installed tikin-setup directory>/scripts/tikin-config" --skill tikin-tiktok request --request-file "<absolute request.json>" --task-name "TikTok视频详情"
```

For a new run, the Agent derives a concise Chinese or English task summary and supplies
it through `--task-name`. Use the task's purpose, without account IDs, source URLs or
credentials; do not make another model/API request just to name a directory. The helper
normalizes the name, keeps Chinese characters, ASCII letters and digits, converts other
runs of characters to `-`, and limits the name to 32 characters. An absent or empty name
fails locally before sending or creating the run. `--dry-run` creates no run and needs no name.

The default parent is `data/tikin-social/`, relative to the command's working directory.
`--output-dir "<absolute parent directory>"` can override that parent. Every new run creates
`<YYYYMMDDHHmmss>-<task-name>-run-<8 lowercase hexadecimal characters>/run.json`, using the
runtime computer's local time. For example: `20261103143025-抖音评论分析-run-a1b2c3d4/`.
Exclusive directory creation retries a random collision instead of sharing a task directory.
The normalized summary is also saved as `task_name` in `run.json`.

On follow-up calls for the **same user task**, pass `--record "<absolute run.json returned by the first call>"`. Keep the same caller, service and credential. Submit the actual next cursor or status request. An unchanged verified local snapshot needs no metadata HTTP during pagination. After an upgrade or change of source, the helper rechecks membership, parameters and price. Saved endpoints and prices cannot reactivate old calls. Preserve pending submissions, task IDs and cooldowns. Never replay an ambiguous submission.

New online tasks refresh the [index](https://tikin.net/catalog/index.json) conditionally and load only the target platform. Local `--dry-run` uses the cached or bundled catalog by default. The [catalog guide](../../tikin-endpoint-discovery/references/catalog-guide.md) covers cache location, offline operation and pricing. With `service.pricing_mode=static`, estimate each successful request at its catalog price. Do not apply old console prices. Use the account ledger for actual charges. Each exchange stores its list-price estimate. If a verified read recovers after a timeout or ambiguous response, report the known estimate and the count of attempts with unknown charges separately. Check account usage before deciding on any additional calls. A server report of `charged=true` anywhere in the error envelope ends automatic retries.

Before submission the helper extracts a URL from share text and omits empty optional locator strings when another value is supplied. It checks body shape, required values, types, enum, ranges, lengths, patterns, nested arrays, objects and cross-field constraints. Invalid, unknown, retired or unverified operations return `invalid_parameters`, `sent=false`, with details before creating a new task. Correct the original input or refresh the catalog. Never translate an old endpoint or filter silently.

Resumption needs no new name: `--record` determines the existing directory, and any supplied
name or output parent does not rename it. Directory names are not record identities; existing
records are opened by their returned paths. There is no automatic relocation or expiry cleanup.

`--no-global-config` goes before `request` when this task disables global configuration; it skips both Plugin and ordinary Skill global files. The actual loader retains the existing precedence and does not save credentials. The `run -- <command>` subcommand remains a configuration utility; it does not capture arbitrary child HTTP traffic and is not the business request entrypoint.

Optional request fields: `timeout_seconds` (default 30), `time_budget_seconds`
(default 90 for the entire invocation, including retries and waits), `side_effects`
(default true), and `reference_materials` (necessary source paths, URLs or descriptive
metadata, without binary content). Both time limits must be finite, positive and at
most 300 seconds. Set `side_effects: false` only for a verified read; the HTTP method
alone does not establish that a request is harmless. Task creation, including caption
and LinkedIn task-creation endpoints, uses true. Non-read operations retain write protection.
Response request IDs are captured from `X-Request-Id` or `X-Oneapi-Request-Id`.
Configuration and request validation errors are local errors, not evidence that an
upstream service failed.

## Batch results

For Douyin Web multi-video play counts and Reddit App generated posts or comments, run `request --dry-run` before execution. `batch.estimated_usd` covers the whole request. Check `input_count`, `unique_count` and `duplicates` before sending. In static mode, `single_requests` compares individual lookups when applicable. The helper never changes the selected operation.

Inspect `batch.status` even when the top-level request is `ok`. The batch can be `complete`, `partial`, `failed` or `unresolved`. Treat only confirmed results as usable. The original response remains available for checking fields and reconciling IDs. All indices start at zero in the original comma-separated list.

| Field | Follow-up |
|---|---|
| `success_indices` | Keep each matched result once. |
| `failed_indices` | Review explicit failures and price only the follow-up operations that the task still needs. |
| `missing_indices` | An expected ID was absent. Verify the input and service result before deciding whether to look it up. |
| `unavailable_indices` | Keep unavailable metrics out of aggregates. An available zero is valid. |
| `unresolved_indices`, `unmatched_results` | Identity, payload or outcome remains uncertain. Do not assign results by position. Check the saved response. Conflicting values for the same ID stay unresolved. |
| `duplicates` | Map repeated inputs to `first_index` for reporting. Avoid counting them twice. |
| `inconsistent_response` | The row counts disagree with the reported summary or a list is malformed. Inspect the saved response before using any results. |

One successful batch can cost the full unit price with missing or failed rows. Preserve the same `--record` and its successful results. The executor does not automatically replay a submitted batch after a network failure. Within that record a previously submitted batch can return `batch_already_requested` or `submission_unknown` even after reordering or removing repeated IDs. This check also covers older records with matching or inconclusive batch evidence, even when an optional default was spelled out on the second attempt. After an interruption on an older client, the record may identify only the original batch operation. Requests for that operation stay blocked until the outcome is reconciled. Stop and check the original record. Never start another record to get around that protection. If a follow-up is needed, use a corrected request or an individual operation for the affected input, subject to the remaining budget.

A read-only batch keeps its original `side_effects` value for approval. Its `auto_replay` is false. Explicitly uncharged rejections and clear parameter rejections can be retried by a deliberate new invocation after correction and any `Retry-After` delay. Respect the attempt limit. Never assume a 200 response with a business error was free.

## Reliability and results

The helper allows at most 3 attempts in a transient failure sequence for explicitly
verified reads, with 1s/2s fallback backoff and the complete valid numeric/date
`Retry-After`. It never shortens a server cooldown. When the wait exceeds the time
budget it returns `cooldown`, `not_before` and `retry_after_seconds`; continue with
the same record after that time. The attempt count and cooldown survive process
replacement. Timeouts, disconnects, HTTP 429/5xx, [Tikin's retryable uncharged HTTP 400 response](../../tikin-rest-api/SKILL.md#timeouts-and-retries)
(both `error.code == "fetch_failed"` / `error.retryable: true` with `charged` not true and the legacy uncharged retryable `detail` format),
and explicitly recognized temporary JSON business errors use the same retry budget for verified reads (including the 11 verified read-only `wechat_mp/v2/fetch_*` endpoints when `side_effects: false`). Client parameter errors (`invalid_request`, `invalid_parameter`, `validation_error`, charged 400), authentication,
permission, balance and terminal task errors stop without retry; unknown business
codes are not assumed temporary. Deterministic 4xx are not retried. Only DNS failure or connection refusal
proves a write was not sent. HTTP 5xx/429, a timeout or disconnect can leave writes,
including side-effecting GETs, in `submission_unknown`; changing the semantic label
does not clear their replay protection. Report creation never adds requests.
Continue to apply the pagination budget in `tikin-rest-api`; do not create an
unbounded polling loop.

For explicitly approved regression, use [the shared approval and ledger](regression.md)
through this same request entry. Every business attempt, including retries and
resumption, reserves before sending. An ambiguous paid read is also not retried.
This opt-in campaign does not impose its allowance on ordinary user requests.

For `note_unavailable` and `profile_unavailable`, the requested record was unavailable even if the gateway returned HTTP 200. Do not export it or retry automatically. With `billing.basis=accepted_with_error`, budget for one call and verify actual usage before trying again. An explicit charge decision takes precedence.

Read `status`, `http_status` and `response` before claiming success. A 2xx JSON envelope with `error`, `success=false`, a failing business `code`, or an asynchronous `status=failed/error` is a failure. Unknown response shapes require the endpoint's normal verification gate; do not infer success merely from a request ID. Preserve usable returned media URLs for the authorized download, but do not paste their signatures into an error report. Final media downloads use the existing bounded downloader and do not resend the data API request.

`request_sha256` and `client_base_url` identify the exact attempted request; keep the
complete successful output when handing it to [the YouTube V3 downloader](downloads.md).
That downloader only consumes existing metadata and never repeats the API call.

`response_headers.retry-after` exposes a valid server value. Recognized envelope
error messages are replaced with a stable local explanation; non-JSON error pages
are not echoed as public diagnostics. Legal nested business fields, task state and
signed media URLs remain intact. Private reports retain separately sanitized evidence.

Caption and LinkedIn workflows additionally return `waiting`, `task_exists` or
`poll_budget_exhausted` with the existing job. `waiting` and `task_exists` exit
successfully but are not final business data; inspect the structured status.
The same record preserves the bounded query count and deadline, including in-flight
query time. A query response for another task cannot complete the requested task.

## User-facing results and failures

Keep the returned `record` path available even on success. For retrospective questions, read
its `exchanges` in order, then `events` and any asynchronous task state. Distinguish actual
client HTTP responses, business/task outcomes, scheduled retries and missing evidence.
These files record helper activity, not the Agent's entire analysis or every external tool.
If the process stopped before a response was durably saved, do not infer an outcome from
`in_flight` or a reserved attempt. Redacted/truncated evidence is not a full data export.

Let the shared helper finish its bounded retries without sending a failure report for
each attempt. Do not wrap it in another retry loop. If it succeeds, deliver the normal
result; saved earlier errors do not require a warning or diagnostic links on recovery.

After a final failure, briefly state the task result or missing scope, the confirmed
cause and an actionable next step. Deliver any usable partial content and explain
what is still missing. Identify **aihub-tikin** as the affected service, using evidence:
“aihub-tikin 返回错误” for a service response, “连接 aihub-tikin 超时” only for an
observed connection timeout, or “aihub-tikin 未返回可用内容，具体原因尚未确定” when
the cause is unknown. Local configuration, validation or report-save errors remain
local errors; they do not establish a service failure. Do not infer an outage or deleted
source content. Mention an attempt count only when recorded actual attempts support it.

`feedback.user_notice` is a short evidence-based starting point; adapt its request-level
impact to the user's actual task. A normal failure reply may include **at most one**
`feedback.details_link`, labelled “查看错误详情”, targeting a real saved file. Absolute
paths belong only in the link target. `artifact_links` retains the complete local evidence
list for inspection; it is not a list to paste into the conversation. Avoid repeating the
same diagnostic links on repeated observations, recovery and the final reply. Additional
technical materials are for an explicit troubleshooting request.

Read existing records to resolve questions the evidence can answer before replying.
“我会核对诊断记录” is a progress update only while actually investigating, not a final
answer. For an uncertain submission, query an existing task first and preserve its ID;
do not offer blind resubmission. Respect a saved cooldown before continuing the record.

Recovery updates the same `error-report.md`, with links from that report to
`diagnostic.json`, `issue-draft.md` and `run.json`. Repeated terminal task observations
update one error; actual failed attempts remain separate in the private evidence. A
report-save warning leaves the business result intact. If available, the single details
link falls back to an existing diagnostic or record and notes that it may be stale;
never resubmit a business request just to recreate a report.

Local reports include original requirements, actual parameters and sanitized request/response JSON. Credentials, Authorization, Cookie and signed URL query values are redacted; binary/Base64 and oversized content have explicit omission markers. `http_status` means the client-to-tikin response, not the supplier's status. API-exposed upstream fields retain their source; missing provider, route, trace, internal timing or retry information is unknown. `service_unavailable` alone does not prove an outage. An administrator can use the local task/request ID to inspect backend logs.

Reports stay local. They can contain private queries and source identifiers. The public Issue draft deliberately excludes private prompts, URLs, paths, raw IDs and responses. Link to that draft when the user asks to review or submit feedback, and send it only after an explicit user instruction. Never upload the local diagnostic automatically.

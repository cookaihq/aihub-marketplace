"""Shared JSON request transport for all tikin Skills. No business request is sent by report code."""
import hashlib
from http.client import HTTPException
from datetime import datetime
import json
import math
import re
import os
from pathlib import Path
import socket
import ssl
import subprocess
import sys
import time
import tomllib
import uuid
import unicodedata
from typing import Any, Mapping
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qsl, quote, quote_plus, unquote, unquote_plus, urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener
from request_reporting import DISCORD_LINK_RE, atomic_write, existing_feedback, feedback, now, record_lock, redact, secret_values, upstream_fields
from regression import GateError, GUARD_HEADER, Regression
from catalog_contract import CREATOR_SEARCH, PRICE_TYPE_NOTICE, endpoint_error
from catalog import (
    is_catalog_only_batch,
    is_read_operation,
    prepare_task_catalog,
    resolve_from_task_snapshot,
    side_effects as catalog_side_effects,
    validate_request_parameters,
)
import async_tasks
import batch_results
import task_info

MAX_ATTEMPTS = 3
DEFAULT_TIMEOUT = 30
MAX_RESPONSE_BYTES = 32 * 1024 * 1024
READ_METHODS = {'GET', 'HEAD', 'OPTIONS'}
DEFAULT_OUTPUT_DIR = 'data/tikin-social'
PERMANENT_ERRORS = {
    'authentication': {'401', 'unauthorized', 'invalid_api_key', 'invalid_key', 'invalid_token', 'token_expired', 'authentication_failed', 'authentication_error'},
    'permission': {'403', 'forbidden', 'permission_denied', 'insufficient_permissions'},
    'balance': {'402', 'insufficient_balance', 'balance_insufficient', 'insufficient_funds', 'payment_required'},
    'parameters': {'400', '422', 'invalid_parameter', 'invalid_parameters', 'invalid_input', 'invalid_request', 'validation_error'},
}
TRANSIENT_ERRORS = {'429', '500', '502', '503', '504', 'service_unavailable', 'temporarily_unavailable',
                    'upstream_unavailable', 'upstream_timeout', 'gateway_timeout', 'request_timeout',
                    'timeout', 'internal_server_error', 'rate_limited', 'too_many_requests'}
NON_RETRYABLE_400_CODES = (
    PERMANENT_ERRORS['authentication']
    | PERMANENT_ERRORS['permission']
    | PERMANENT_ERRORS['balance']
    | (PERMANENT_ERRORS['parameters'] - {'400'})
)
# Chinese text often surrounds a shared link. A query value itself may contain
# unescaped Chinese characters followed by more fields, including xsec_token.
URL_EXTRACT_RE = re.compile(
    r'https?://[^\s?\u3000-\u303f\u4e00-\u9fff\u3400-\u4dbf\uff00-\uffef\u2018\u2019\u201c\u201d<>"\'`]+'
    r'(?:\?[^\s\u3000-\u303f\uff00-\uffef\u2018\u2019\u201c\u201d<>"\'`]*)?', re.I)
URL_TRAILING_PUNCT = '。，、！？；：）》】"\'`'
URL_FIELDS = frozenset(('share_text', 'share_url', 'url'))
OPTIONAL_LOCATOR_FIELDS = frozenset((
    'note_id', 'user_id', 'aweme_id', 'item_id',
    'bv_id', 'bvid', 'aid', 'comment_id',
))


def _extract_clean_url(text: str) -> str:
    stripped = text.strip()
    if not stripped:
        return text
    match = URL_EXTRACT_RE.search(stripped)
    if not match:
        return text
    has_surrounding = (
        any(ch.isspace() for ch in stripped)
        or match.start() > 0
        or match.end() < len(stripped)
    )
    candidate = match.group(0).rstrip(URL_TRAILING_PUNCT)
    if not has_surrounding and candidate == stripped:
        return text
    return candidate


def _note_token_values(path, query, body):
    """Protect exactly the supplied note tokens and their URL-encoded echoes."""
    if not path.startswith('/api/v1/xiaohongshu/'):
        return []
    fields = [*parse_qsl(urlsplit(path).query), *query.items()]
    if isinstance(body, dict):
        fields.extend(body.items())
    tokens = set()
    for name, value in fields:
        if not isinstance(value, str):
            continue
        if name.lower() == 'xsec_token':
            tokens.add(value)
        elif name in URL_FIELDS:
            # Reuse the wire parser so punctuation outside the URL is never part of a token.
            link = _extract_clean_url(value)
            for pair in link.partition('?')[2].partition('#')[0].split('&'):
                key, _, raw = pair.partition('=')
                if unquote_plus(key).lower() == 'xsec_token':
                    tokens.add(raw)
    spellings = set()
    for token in tokens:
        for item in (token, unquote(token), unquote_plus(token)):
            if item.strip():
                spellings.update((item, quote(item, safe=''), quote_plus(item, safe='')))
    return sorted(spellings, key=len, reverse=True)


def normalize_v1_payload(payload: Any, required_names: set[str] | frozenset[str] = frozenset()) -> Any:
    """Lightly normalize JSON object payloads for /api/v1/* endpoints before validation/send."""
    if not isinstance(payload, dict):
        return payload
    cleaned: dict[str, Any] = {}
    for key, value in payload.items():
        if key in URL_FIELDS and isinstance(value, str):
            cleaned[key] = _extract_clean_url(value)
        else:
            cleaned[key] = value
    has_other_non_empty = any(
        val is not None and val != '' and not (key in OPTIONAL_LOCATOR_FIELDS and val == '')
        for key, val in cleaned.items()
    )
    if has_other_non_empty:
        for key in list(cleaned.keys()):
            if key in OPTIONAL_LOCATOR_FIELDS and key not in required_names and cleaned[key] == '':
                del cleaned[key]
    return cleaned


def _scrub_support_links(value: Any) -> Any:
    if isinstance(value, str):
        return DISCORD_LINK_RE.sub('[REDACTED support link]', value)
    if isinstance(value, list):
        return [_scrub_support_links(item) for item in value]
    if isinstance(value, dict):
        return {k: _scrub_support_links(v) for k, v in value.items()}
    return value


def task_directory_name(value, secrets):
    """Use the Agent's task summary, never infer a title from private request parameters."""
    if not isinstance(value, str) or not value.strip():
        raise ValueError('task-name is required for a new run')
    value = unicodedata.normalize('NFKC', value.strip())
    if redact(value, secrets) != value:
        raise ValueError('task-name must not contain credentials or signed URLs')
    name = re.sub(r'[^A-Za-z0-9\u3400-\u4dbf\u4e00-\u9fff]+', '-', value).strip('-')[:32].rstrip('-')
    if not name:
        raise ValueError('task-name must contain a short Chinese or English task summary')
    return name


def create_record(output_dir, task_name):
    """Reserve a distinct directory even if short random suffixes collide."""
    timestamp = datetime.now().astimezone().strftime('%Y%m%d%H%M%S')
    output_dir.mkdir(parents=True, exist_ok=True)
    for _ in range(10):
        directory = output_dir / f'{timestamp}-{task_name}-run-{uuid.uuid4().hex[:8]}'
        try:
            directory.mkdir()
        except FileExistsError:
            continue
        return directory / 'run.json'
    raise FileExistsError('could not reserve a unique run directory')


def request_fingerprint(method: str, url: str, body: Any, body_present: bool = False) -> str:
    value = [method, url, body]
    if body_present and body is None:
        value.append({'body_present': True})
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False).encode()).hexdigest()


def result_data(value, key, depth=0):
    """Keep full business results and usable media URLs; report limits apply only to evidence."""
    if isinstance(value, dict):
        credentials = {'authorization', 'cookie', 'set-cookie', 'api_key', 'accessToken', 'refreshToken'}
        return {name: '[REDACTED]' if depth == 0 and name in credentials else result_data(item, key, depth + 1)
                for name, item in value.items()}
    if isinstance(value, list):
        return [result_data(item, key, depth + 1) for item in value]
    if isinstance(value, str):
        for secret in ([key] if isinstance(key, str) else key):
            value = value.replace(secret, '[REDACTED]')
    return value


WEB_NOTE_DETAIL = '/api/v1/xiaohongshu/web_v3/fetch_note_detail'


def note_unavailable(body, path):
    """Only inspect known single-note envelopes, never arbitrary posts or batch members."""
    if path != WEB_NOTE_DETAIL:
        return False
    for _ in range(2):
        body = body.get('data') if isinstance(body, dict) else None
        if not isinstance(body, dict):
            return False
        if body.get('success') is False or body.get('error') or body.get('code') in (300031, '300031'):
            return True
    return False


def lookup_error(body, path):
    """Recognize accepted lookups with no usable result, without copying private input."""
    if note_unavailable(body, path):
        return {'code': 'note_unavailable',
                'message': 'The note is unavailable. Check the record and charges before another request.'}
    if (path == '/api/v1/linkedin/web_v2/get_user_profile' and isinstance(body, dict)
            and body.get('code') in (200, '200')):
        data = body.get('data')
        if (isinstance(data, dict) and set(data) == {'error', 'error_code', 'input'}
                and (data['error'] or data['error_code'] not in (None, 0, '0', ''))):
            return {'code': 'profile_unavailable',
                    'message': 'The profile is unavailable. Check the full public profile URL and charges first.'}
    return None


def public_result(body, key, failed, path=''):
    """Project only recognized error positions; business data and signed URLs stay usable."""
    if failed and (error := lookup_error(body, path)):
        return {'error': error}
    clean = result_data(body, key)
    if not failed:
        return clean
    if not isinstance(clean, dict):
        return {'error': {'code': 'invalid_response', 'message': 'The service returned an unreadable response.'}}
    task = clean.get('data')
    scopes = [clean]
    if isinstance(task, dict) and task.get('status') in ('failed', 'error'):
        scopes.append(task)
    scopes.extend(async_tasks.failed_records(path, clean))
    for scope in scopes:
        if 'error' in scope:
            error = scope['error']
            code = error.get('code') if isinstance(error, dict) else None
            scope['error'] = {'code': code if isinstance(code, str) and re.fullmatch(r'[a-zA-Z0-9_.-]{1,64}', code)
                             else 'request_failed', 'message': 'The request failed; see the private local report.'}
        for field in ('message', 'msg', 'detail', 'support'):
            if field in scope:
                scope[field] = 'The request failed; see the private local report.'
    return _scrub_support_links(clean)


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None  # Never forward credentials or replay a POST to another location.


def retry_after(headers: Mapping[str, str | None]) -> float | None:
    raw = headers.get('retry-after')
    if not isinstance(raw, str):
        return None
    try:
        if re.fullmatch(r'[0-9]+', raw.strip()):
            seconds = float(raw)
        else:
            from email.utils import parsedate_to_datetime
            date = parsedate_to_datetime(raw)
            if date.tzinfo is None:
                return None
            seconds = date.timestamp() - time.time()
    except (ValueError, TypeError, OverflowError):
        return None
    return max(0, seconds) if math.isfinite(seconds) else None


def retry_delay(headers, attempt):
    seconds = retry_after(headers)
    return seconds if seconds is not None else 2 ** (attempt - 1)


def business_error(body, path=''):
    if not isinstance(body, dict):
        return None, None
    nested = body.get('data')
    task = nested if isinstance(nested, dict) else body
    if async_tasks.failed_records(path, body):
        return {'code': 'task_record_failed', 'message': 'The scrape contains failed records.'}, task.get('task_id')
    if task.get('status') in ('failed', 'error'):
        return task.get('error') or {'code': 'unknown_error'}, task.get('id') or task.get('task_id') or task.get('job_id')
    if body.get('error'):
        return body['error'], None
    code = body.get('code')
    success_codes = (None, 0, '0', 'ok', 'success')
    if isinstance(code, bool):
        code_ok = code
    else:
        code_ok = code in success_codes or (str(code).isdigit() and 200 <= int(str(code)) < 300)
    if body.get('success') is False or not code_ok:
        return {'code': code, 'message': body.get('message') or body.get('msg')}, None
    if error := lookup_error(body, path):
        return error, None
    return None, None


def reported_charge(body):
    if not isinstance(body, dict):
        return None
    flags = [part.get('charged') for part in (body, body.get('error'), body.get('detail')) if isinstance(part, dict)]
    if any(flag is True for flag in flags):
        return True
    return False if any(flag is False for flag in flags) else None


def billing_estimate(price, status, body, failed, not_sent=False, *, path='', catalog_only_batch=False):
    """Estimate list-price spend for one attempt. Never infer a bill from an unknown outcome."""
    charged = reported_charge(body)
    if not_sent or charged is False:
        basis, estimate = 'not_sent' if not_sent else 'uncharged', 0
    elif charged is True or not failed:
        basis, estimate = 'reported_charged' if charged is True else 'success', price
    elif (status is not None and 200 <= status < 300 and lookup_error(body, path)
          and business_error(body)[0] is None):
        # The service accepted the lookup, even though the resource was unavailable.
        basis, estimate = 'accepted_with_error', price
    elif status in (400, 401, 402, 403, 404, 422, 429) or (
            not catalog_only_batch and path != WEB_NOTE_DETAIL and path not in batch_results.INPUTS
            and status is not None and 200 <= status < 300
            and business_error(body)[0] is not None):
        basis, estimate = 'rejected', 0
    else:
        basis, estimate = 'unknown', None
    return {'basis': basis, 'estimated_usd': estimate, 'unit': 'request'}


def retryable_tikin_400(body):
    """Match gateway fetch_failed / retryable HTTP 400 or legacy uncharged retryable 400."""
    if not isinstance(body, dict) or reported_charge(body) is True:
        return False
    top_code = str(body.get('code', '')).strip().lower()
    if top_code and top_code not in ('400', 'fetch_failed'):
        return False
    err = body.get('error')
    if isinstance(err, dict):
        err_code = str(err.get('code', '')).strip().lower()
        if err_code in NON_RETRYABLE_400_CODES:
            return False
        if err.get('charged') is True or err.get('retryable') is False:
            return False
        if err_code == 'fetch_failed' or err.get('retryable') is True:
            return True
    detail = body.get('detail')
    if isinstance(detail, dict):
        if isinstance(err, dict) and err.get('code') is not None:
            return False
        message = detail.get('message')
        return (body.get('code', 400) in (400, '400') and detail.get('code', 400) in (400, '400')
                and isinstance(message, str) and message.lstrip().startswith('Request failed. Please retry.')
                and "You won't be charged for this request." in message)
    return False


def failure_kind(status, error, business, remote_failed, body):
    code = str(business.get('code', '') if isinstance(business, dict) else business or '').strip().lower()
    if (status == 400 and error is None and not remote_failed
            and code not in NON_RETRYABLE_400_CODES
            and retryable_tikin_400(body)):
        return 'service'
    for kind, codes in PERMANENT_ERRORS.items():
        if str(status) in codes or code in codes:
            return kind
    if isinstance(error, ssl.SSLCertVerificationError):
        return 'certificate'
    if remote_failed:
        return 'remote_task'  # Re-querying a terminal task cannot restart its execution.
    if status is not None and 400 <= status < 500 and status != 429:
        return 'remote'
    if isinstance(error, TimeoutError):
        return 'timeout'
    if isinstance(error, (ConnectionError, HTTPException, ssl.SSLEOFError)):
        return 'connection'
    if isinstance(error, OSError):
        return 'network'
    if status == 429 or code in ('429', 'rate_limited', 'too_many_requests'):
        return 'rate_limited'
    if (status is not None and status >= 500) or code in TRANSIENT_ERRORS:
        return 'service'
    return 'response' if error is not None or status is None else 'remote'


def exchange(method, url, headers, body, timeout, body_present=False):
    """Return actual status/body plus a transport error; never guess a provider status."""
    response, status, response_headers = None, None, {}
    started = time.monotonic()
    try:
        request = Request(url, method=method, headers=headers,
                          data=json.dumps(body, ensure_ascii=False).encode('utf-8') if body_present else None)
        try:
            response = build_opener(NoRedirect).open(request, timeout=timeout)
        except HTTPError as error:
            response = error
        status = response.code
        response_headers = {key.lower(): value for key, value in response.headers.items()}
        chunks, size = [], 0
        while True:
            remaining = timeout - (time.monotonic() - started)
            if remaining <= 0:
                raise TimeoutError('request deadline exceeded while reading response')
            # urllib's per-read socket timeout is reduced to the remaining wall-clock budget.
            sock = getattr(getattr(getattr(response, 'fp', None), 'raw', None), '_sock', None)
            if sock:
                sock.settimeout(remaining)
            chunk = response.read1(min(65536, MAX_RESPONSE_BYTES + 1 - size))
            if not chunk:
                break
            size += len(chunk)
            if size > MAX_RESPONSE_BYTES:
                return status, response_headers, '[OMITTED: response exceeds 32 MiB]', ValueError('response_too_large'), 'response_body'
            chunks.append(chunk)
        text = b''.join(chunks).decode('utf-8', errors='replace')
        try:
            return status, response_headers, json.loads(text), None, None
        except ValueError:
            return status, response_headers, text, ValueError('invalid_json_response'), None
    except (URLError, OSError, HTTPException) as error:
        reason = error.reason if isinstance(error, URLError) else error
        phase = ('response_body' if status is not None else 'request_before_response_headers') if isinstance(reason, (TimeoutError, socket.timeout)) else None
        return status, response_headers, None, reason, phase
    finally:
        if response:
            response.close()


def execute(values, skill, request_file, record_input=None, output_dir=DEFAULT_OUTPUT_DIR, regression_approval=None, dry_run=False, task_name=None):
    key, base = values.get('TIKIN_API_KEY'), values['TIKIN_BASE_URL'].rstrip('/')
    if not key:
        raise ValueError('missing TIKIN_API_KEY; run config-check, then follow tikin-setup/references/credential-setup.md to open the Setup 2.3.0 local configuration page. Preserve the original caller, cwd and submission state.')
    spec = json.loads(Path(request_file).read_text(encoding='utf-8-sig'))
    if not isinstance(spec, dict) or set(spec) - {'method', 'path', 'query', 'body', 'original_request', 'timeout_seconds', 'time_budget_seconds', 'side_effects', 'reference_materials'}:
        raise ValueError('request-file has unknown fields or is not an object')
    if not isinstance(spec.get('original_request'), str) or not spec['original_request'].strip():
        raise ValueError('original_request must preserve the user request')
    method, path = str(spec.get('method', 'GET')).upper(), spec.get('path')
    if method not in {'GET', 'HEAD', 'OPTIONS', 'POST', 'PUT', 'PATCH', 'DELETE'}:
        raise ValueError('unsupported HTTP method')
    if not isinstance(path, str) or not path.startswith('/api/') or path.startswith('//') or urlsplit(path).fragment:
        raise ValueError('path must be a relative /api/... path from endpoint discovery')
    query = spec.get('query', {})
    if not isinstance(query, dict):
        raise ValueError('query must be an object')
    timeout = spec.get('timeout_seconds', DEFAULT_TIMEOUT)
    if isinstance(timeout, bool) or not isinstance(timeout, (int, float)) or not math.isfinite(timeout) or not 0 < timeout <= 300:
        raise ValueError('timeout_seconds must be finite and between 0 and 300')
    side_effects = spec.get('side_effects', True)
    if not isinstance(side_effects, bool):
        raise ValueError('side_effects must be a boolean')
    canonical_path = urlsplit(path).path
    is_v1 = canonical_path.startswith('/api/v1/')
    reviewed_effects = catalog_side_effects(canonical_path, method)
    if reviewed_effects is not None:
        side_effects = reviewed_effects
    read_only = (method in READ_METHODS or (method == 'POST' and is_read_operation(canonical_path))) and not side_effects
    time_budget = spec.get('time_budget_seconds', 90)
    if isinstance(time_budget, bool) or not isinstance(time_budget, (int, float)) or not math.isfinite(time_budget) or not 0 < time_budget <= 300:
        raise ValueError('time_budget_seconds must be finite and between 0 and 300')
    url = base + path
    if query:
        url += ('&' if '?' in path else '?') + urlencode(query, doseq=True)
    body = spec.get('body')
    body_present = 'body' in spec
    if is_v1:
        wire_method = 'POST'
        if body_present:
            wire_url, wire_body, wire_body_present = url, body, True
        else:
            wire_url, wire_body, wire_body_present = base + path, dict(query), True
    else:
        wire_method, wire_url, wire_body, wire_body_present = method, url, body, body_present
    effective_query = {**(body if isinstance(body, dict) else {}), **query}
    secrets = [key, *_note_token_values(path, query, body), *secret_values({'query': query, 'body': body})]
    if canonical_path in ('/api/v1/douyin/web/fetch_query_user', '/api/v1/tiktok/ads/get_configure_safety',
                          '/api/v1/tiktok/ads/get_location_list', '/api/v1/tiktok/ads/get_top_ads_filters') and isinstance(body, str) and body:
        secrets.append(body)
    headers = {'Authorization': 'Bearer ' + key, 'Accept': 'application/json'}
    if wire_body_present:
        headers['Content-Type'] = 'application/json'
    output_root = Path(output_dir).resolve()
    record = Path(record_input).resolve() if record_input else None
    setup_root = Path(__file__).resolve().parents[1]
    plugin_root = setup_root.parent.parent
    manifest_path = plugin_root / '.claude-plugin/plugin.json'
    installation = plugin_root if manifest_path.is_file() else setup_root
    if (record if record is not None else output_root).is_relative_to(installation):
        raise ValueError('reports must be outside the Plugin installation')
    # Skills-only installs still carry the pinned project version, but no Plugin manifest.
    version = (json.loads(manifest_path.read_text(encoding='utf-8'))['version'] if manifest_path.is_file()
               else tomllib.loads((setup_root / 'pyproject.toml').read_text(encoding='utf-8'))['project']['version'])
    binding = hashlib.sha256((base + '\0' + key).encode()).hexdigest()
    legacy_fingerprint = request_fingerprint(method, url, body)
    fingerprint = request_fingerprint(method, url, body, body_present)

    def gateway_query():
        # The gateway appends JSON fields to URL values, skipping nulls.
        if not cat_info or cat_info['endpoint_spec']['body_mode'] != 'none' or not isinstance(wire_body, dict):
            return None
        values = {}
        for name, value in parse_qsl(urlsplit(wire_url).query, keep_blank_values=True):
            values.setdefault(name, []).append(value)
        for name, group in wire_body.items():
            for value in group if isinstance(group, list) else [group]:
                if value is None:
                    continue
                if isinstance(value, bool):
                    value = 'true' if value else 'false'
                elif isinstance(value, float) and value.is_integer():
                    value = int(value)
                values.setdefault(name, []).append(str(value))
        return values

    def transmission_id():
        # Approvals stay bound to the original request file.
        values = gateway_query()
        if values is not None:
            return request_fingerprint(wire_method, base + canonical_path, values, True)
        return request_fingerprint(wire_method, wire_url, wire_body, wire_body_present)

    def unresolved(state):
        if transmission_id() in state.get('pending_transmissions', {}):
            return True
        pending = set(state.get('pending_writes', [state.get('pending_write')])) - {None}
        if not pending:
            return False
        # Older records retained the input fingerprint. Compare known request
        # forms without changing the actual request or issuing a second call.
        aliases = {fingerprint, legacy_fingerprint}
        values = gateway_query()
        for verb in ('GET', 'POST'):
            aliases.add(request_fingerprint(verb, wire_url, wire_body, wire_body_present))
            if values is not None:
                plain = base + canonical_path
                fields = {k: v[0] if len(v) == 1 else v for k, v in values.items()}
                aliases.add(request_fingerprint(verb, plain, fields, True))
                address = plain + ('?' + urlencode(values, doseq=True) if values else '')
                aliases.add(request_fingerprint(verb, address, None))
                aliases.add(request_fingerprint(verb, address, {}, True))
            elif isinstance(wire_body, dict):
                address = wire_url
                if wire_body:
                    address += ('&' if '?' in address else '?') + urlencode(wire_body, doseq=True)
                aliases.add(request_fingerprint(verb, address, None))
        return not aliases.isdisjoint(pending)

    def apply_v1_normalization(cat_info: dict[str, Any] | None) -> None:
        nonlocal wire_body, effective_query
        if not is_v1 or not isinstance(wire_body, dict):
            return
        endpoint_spec = cat_info.get('endpoint_spec') if isinstance(cat_info, dict) else None
        params = (
            endpoint_spec.get('parameters')
            if isinstance(endpoint_spec, dict) and isinstance(endpoint_spec.get('parameters'), list)
            else []
        )
        required_names = {
            p['name'] for p in params
            if isinstance(p, dict) and p.get('required') and isinstance(p.get('name'), str)
        }
        wire_body = normalize_v1_payload(wire_body, required_names)
        effective_query = {**wire_body, **query} if body_present else dict(wire_body)

    def read_record():
        state = json.loads(record.read_text(encoding='utf-8'))
        if state.get('kind') != 'tikin-run' or state.get('binding') != binding or state.get('skill') != skill:
            raise ValueError('record belongs to another Skill, service or credential')
        batch_results.preserve_interrupted_batch(state)
        return state

    batch = None

    catalog_only_batch = False

    def check_catalog_parameters(cat_info: dict[str, Any], state=None) -> dict[str, Any] | None:
        nonlocal catalog_only_batch
        nonlocal side_effects, read_only, batch
        snapshot = cat_info['snapshot']
        reviewed = catalog_side_effects(canonical_path, method, snapshot)
        side_effects = reviewed if reviewed is not None else spec.get('side_effects', True)
        read_only = (method in READ_METHODS or (method == 'POST' and is_read_operation(canonical_path, snapshot))) and not side_effects
        apply_v1_normalization(cat_info)
        endpoint_spec = cat_info.get('endpoint_spec')
        if isinstance(endpoint_spec, dict):
            invalid = validate_request_parameters(endpoint_spec, spec, wire_body, query, secrets=secrets)
            if invalid is not None:
                if cat_info.get('endpoint_price') is not None:
                    invalid['price_usd'] = cat_info['endpoint_price']
                invalid['catalog'] = catalog_summary(cat_info)
                return invalid
            catalog_only_batch = is_catalog_only_batch(endpoint_spec)
            if state and catalog_only_batch and canonical_path in state.get('pending_transmissions', {}).values():
                return {'status': 'submission_unknown', 'record': str(record), 'sent': False,
                        'user_notice': '在线目录新增的批量操作有未决记录。请先核对结果和费用，勿改序重发。'}
            if state and unresolved(state):
                return {'status': 'submission_unknown', 'record': str(record), 'sent': False,
                        'error': 'Previous submission outcome is unknown. Check the record before continuing.'}
            if canonical_path == CREATOR_SEARCH:
                # A new POST body can select the new type 2. A saved 4.x task or
                # a legacy query cannot express consent to reinterpret a duration.
                url_type_two = any(k == 'price_type' and v.strip() == '2'
                                   for k, v in parse_qsl(urlsplit(wire_url).query))
                body_type_two = isinstance(wire_body, dict) and str(wire_body.get('price_type')).strip() == '2'
                old_record = state is not None and (
                    str(state.get('plugin_version', '')).split('.')[0] in ('', '1', '2', '3', '4')
                    or not (state.get('catalog_snapshot') or {}).get('bundle_sha256'))
                if url_type_two or (body_type_two and (old_record or method != 'POST' or not body_present)):
                    return {'status': 'invalid_parameters', 'error_code': 'price_type_changed', 'sent': False,
                            'path': canonical_path, 'errors': [PRICE_TYPE_NOTICE], 'hint': PRICE_TYPE_NOTICE,
                            'user_notice': PRICE_TYPE_NOTICE + ' 明确新类型后，请用 POST 请求体开始新任务。'}
            if canonical_path in batch_results.INPUTS:
                values = dict(parse_qsl(urlsplit(wire_url).query, keep_blank_values=True))
                values.update((k, v) for k, v in wire_body.items() if v is not None)
                batch = batch_results.prepare(canonical_path, values)
                if state and batch_results.already_requested(batch, state, fingerprint):
                    return {'status': 'batch_already_requested', 'sent': False, 'path': canonical_path,
                            'record': str(record), 'batch': batch.summary(),
                            'user_notice': '本任务已发送或可能已发送同一批输入。请先核对记录、费用与缺失项，勿重发整批。'}
            return None
        code, hint = endpoint_error(canonical_path, canonical_path in cat_info['index_by_path'])
        return {
            'status': 'invalid_parameters',
            'sent': False,
            'error_code': code,
            'path': canonical_path,
            'errors': [hint],
            'hint': hint,
            'catalog': catalog_summary(cat_info),
            'user_notice': f'接口 {canonical_path} 未通过本地目录校验，未发送付费请求。{hint}',
        }

    def catalog_summary(info: dict[str, Any]) -> dict[str, Any]:
        result = {'source': info['catalog_source'], 'shard_source': info['shard_source'],
                  'price_usd': info['endpoint_price'], 'pricing_source': info['price_source'],
                  'pricing_mode': info['snapshot']['pricing_mode'],
                  'index_sha256': info['snapshot']['index_sha256']}
        if canonical_path == CREATOR_SEARCH:
            result['migration_notice'] = PRICE_TYPE_NOTICE
        return result

    cat_info: dict[str, Any] | None = None
    if dry_run:
        if is_v1:
            dry_offline = not bool(os.environ.get('TIKIN_CATALOG_BASE_URL', '').strip())
            cat_info = prepare_task_catalog(canonical_path, api_base_url=base, offline=dry_offline)
            invalid = check_catalog_parameters(cat_info, read_record() if record_input else None)
            if invalid is not None:
                return invalid
        dry_out = {'status': 'ok', 'sent': False, 'request_sha256': fingerprint, 'method': method, 'path': path,
                   'client_base_url': base, 'test_token_sha256': hashlib.sha256(key.encode()).hexdigest(),
                   'side_effects': not read_only, 'body_present': body_present}
        if cat_info and isinstance(cat_info.get('endpoint_spec'), dict):
            dry_out['catalog'] = catalog_summary(cat_info)
            if batch:
                rows = cat_info['index_by_path'] if cat_info['snapshot']['pricing_mode'] == 'static' else {}
                dry_out['batch'] = batch_results.estimate(batch, cat_info['endpoint_price'], rows)
        return dry_out

    # Validate regression target, identity and ledger offline before any dynamic catalog network IO.
    regression = Regression(regression_approval, base, key, fingerprint) if regression_approval else None
    if record is None and is_v1:
        cat_info = prepare_task_catalog(canonical_path, api_base_url=base)
        invalid = check_catalog_parameters(cat_info)
        if invalid is not None:
            return invalid
    if regression and (record is None or not is_v1):
        regression.verify_side_effects(not read_only)

    regression_ref = regression.reference if regression else None
    if regression:
        headers[GUARD_HEADER] = regression.binding
    if record is None:
        task_name = task_directory_name(task_name, secrets)
        record = create_record(output_root, task_name)
        task_info.create(record, task_name, skill, version, secrets)
    with record_lock(record):
        if record_input:
            state = read_record()
            if state.get('regression') != regression_ref:
                raise GateError('record_regression_mismatch')
            if {fingerprint, legacy_fingerprint}.intersection(state.get('pending_writes', [state.get('pending_write')])):
                output: dict[str, Any] = {'status': 'submission_unknown', 'record': str(record), 'sent': False,
                          'error': 'Previous submission outcome is unknown. Check the record before continuing.'}
                try:
                    output['feedback'] = (feedback(record, {**state, 'status': 'submission_unknown'})
                                          or existing_feedback(record, {**state, 'status': 'submission_unknown'}))
                except (OSError, ValueError, subprocess.SubprocessError):
                    output['feedback_warning'] = '无法保存错误报告；先前写入结果仍然未知，不要因此重新提交。'
                    output['feedback'] = existing_feedback(record, {**state, 'status': 'submission_unknown'}, stale=True)
                return output
            if is_v1:
                if isinstance(state.get('catalog_snapshot'), dict):
                    cat_info = resolve_from_task_snapshot(canonical_path, state['catalog_snapshot'], api_base_url=base)
                else:
                    cat_info = prepare_task_catalog(canonical_path, api_base_url=base)
                invalid = check_catalog_parameters(cat_info, state)
                if invalid is not None:
                    return {**invalid, 'record': str(record)}
                if regression:
                    regression.verify_side_effects(not read_only)
                state['catalog_snapshot'] = cat_info['snapshot']
        else:
            state = {'schema_version': 1, 'kind': 'tikin-run', 'plugin': 'tikin-social', 'plugin_version': version,
                     'skill': skill, 'task_name': task_name, 'binding': binding, 'created_at': now(), 'updated_at': now(),
                     'original_request': redact(spec['original_request'], secrets), 'status': 'ready', 'events': [], 'exchanges': []}
            state['regression'] = regression_ref
            if cat_info is not None:
                state['catalog_snapshot'] = cat_info['snapshot']

        def save():
            state['updated_at'] = now()
            atomic_write(record, json.dumps(state, ensure_ascii=False, indent=2) + '\n')

        # An operation introduced by the live catalog can be read-only but
        # still charge per batch. Keep approval separate from automatic replay.
        new_read = is_v1 and read_only and not is_read_operation(canonical_path)
        replay_safe = read_only and not new_read and batch is None
        # Start business invocation time budget after local catalog preparation and record setup.
        deadline = time.monotonic() + time_budget
        pending = set(state.get('pending_writes', [state.get('pending_write')])) - {None}
        state.pop('pending_write', None)
        task_gate = async_tasks.before_send(state, canonical_path, effective_query, fingerprint)
        if task_gate:
            return {**result_data(task_gate, secrets), 'record': str(record),
                    'feedback': existing_feedback(record, {**state, 'status': task_gate['status']})}
        poll_deadline = async_tasks.start_poll(state, canonical_path, effective_query)
        if poll_deadline is not None:
            deadline = min(deadline, time.monotonic() + max(0, poll_deadline - time.time()))
            save()
        remaining_cooldown = state.get('not_before', 0) - time.time()
        slept_cooldown = remaining_cooldown > 0
        if remaining_cooldown > 0:
            if remaining_cooldown >= deadline - time.monotonic():
                return {'status': 'cooldown', 'record': str(record), 'not_before': state['not_before'],
                        'retry_after_seconds': remaining_cooldown,
                        'feedback': existing_feedback(record, {**state, 'status': 'cooldown'})}
            time.sleep(remaining_cooldown)
        attempts = state.setdefault('retry_attempts', {}).get(fingerprint, 0)
        if attempts >= MAX_ATTEMPTS:
            return {'status': 'retry_exhausted', 'record': str(record),
                    'feedback': existing_feedback(record, {**state, 'status': 'retry_exhausted'})}
        state['pending_writes'] = sorted(pending)
        save()
        warning = None
        latest_feedback = None
        billing_attempts = []
        result_body, status = None, None
        task = None
        for attempt in range(attempts + 1, MAX_ATTEMPTS + 1):
            remaining_time = deadline - time.monotonic()
            if remaining_time <= 0:
                return {'status': 'time_budget_exhausted', 'record': str(record),
                        'feedback': existing_feedback(record, {**state, 'status': 'time_budget_exhausted'})}
            task_gate = async_tasks.before_send(state, canonical_path, effective_query, fingerprint)
            if task_gate:
                return {**result_data(task_gate, secrets), 'record': str(record),
                        'feedback': existing_feedback(record, {**state, 'status': task_gate['status']})}
            reservation = None
            if regression:
                try:
                    proof_status, _, proof_body, proof_error, _ = exchange(
                        'GET', base + '/_tikin/regression-binding', headers, None, min(timeout, remaining_time))
                    if proof_status != 200 or proof_error is not None:
                        raise GateError('server_binding_unproven')
                    regression.verify_server(proof_body)
                    remaining_time = deadline - time.monotonic()
                    if remaining_time <= 0:
                        raise GateError('time_budget_exhausted')
                    reservation = regression.reserve(record)
                except GateError as blocked:
                    return {'status': 'regression_blocked', 'reason': blocked.reason, 'record': str(record),
                            'feedback': existing_feedback(record, {**state, 'status': 'regression_blocked'})}
            if not replay_safe:
                pending.add(fingerprint)
                state['pending_writes'] = sorted(pending)
            if is_v1 and (not replay_safe or regression):
                state.setdefault('pending_transmissions', {})[transmission_id()] = canonical_path
            if batch:
                state.setdefault('batch_requests', {})[batch.key] = fingerprint
            state['retry_attempts'][fingerprint] = attempt
            async_tasks.reserve_query(state, canonical_path, effective_query)
            state['status'] = 'in_flight'
            task_info.participate(record, secrets, invalidate_delivery=True)
            save()
            if attempt == attempts + 1 and not slept_cooldown and not regression:
                deadline = time.monotonic() + time_budget
                if poll_deadline is not None:
                    deadline = min(deadline, time.monotonic() + max(0, poll_deadline - time.time()))
                remaining_time = deadline - time.monotonic()
                if remaining_time <= 0:
                    return {'status': 'time_budget_exhausted', 'record': str(record),
                            'feedback': existing_feedback(record, {**state, 'status': 'time_budget_exhausted'})}
            start, at = time.monotonic(), now()
            status, response_headers, result_body, error, timeout_stage = exchange(
                wire_method, wire_url, headers, wire_body, min(timeout, remaining_time), wire_body_present)
            elapsed_ms = round((time.monotonic() - start) * 1000)
            business, task_id = business_error(result_body, canonical_path)
            if error is None and business is None and status is not None and 200 <= status < 300:
                if not async_tasks.valid_query_response(canonical_path, effective_query, result_body):
                    error = ValueError('invalid_task_response_identity')
            task_body = result_body.get('data', result_body) if isinstance(result_body, dict) else None
            if not isinstance(task_body, dict):
                task_body = result_body
            remote_failed = bool(task_id and business) or isinstance(task_body, dict) and task_body.get('status') in ('failed', 'error')
            failed = error is not None or status is None or not 200 <= status < 300 or business is not None
            not_sent = status is None and isinstance(error, (socket.gaierror, ConnectionRefusedError))
            kind = failure_kind(status, error, business, remote_failed, result_body) if failed else None
            # The HTTP 400 retry contract applies only to replay-safe reads.
            transient = (kind in ('timeout', 'connection', 'network', 'rate_limited', 'service')
                         and (status != 400 or replay_safe))
            ambiguous = not replay_safe and not not_sent and (error is not None or transient or (status is not None and status >= 500))
            if (catalog_only_batch and failed and not not_sent and
                    (reported_charge(result_body) is True or (status is not None and 200 <= status < 300))):
                ambiguous = True
            if (new_read or batch or catalog_only_batch) and failed and error is None and reported_charge(result_body) is False:
                ambiguous = False
            if regression and not not_sent and error is not None:
                ambiguous = True
            retry = transient and attempt < MAX_ATTEMPTS and (replay_safe or not_sent)
            if (regression and ambiguous) or reported_charge(result_body) is True:
                retry = False
            delay = retry_delay(response_headers, attempt) if retry or 'retry-after' in response_headers else None
            if delay is not None:
                state['not_before'] = max(state.get('not_before', 0), time.time() + delay)
                if retry:
                    delay = max(delay, state['not_before'] - time.time())
            if not transient:
                state['retry_attempts'].pop(fingerprint, None)
            query_pairs = parse_qsl(urlsplit(url).query, keep_blank_values=True)
            evidence = redact({'id': str(uuid.uuid4()), 'at': at, 'method': method, 'url': url,
                               'wire_method': wire_method, 'wire_url': wire_url,
                               'elapsed_ms': elapsed_ms, 'attempt': attempt, 'max_attempts': MAX_ATTEMPTS,
                               'retry_policy': ('batch-no-replay' if batch else 'new-read-no-replay' if new_read
                                                else 'read-only' if replay_safe else 'may-have-side-effects'),
                               'retry_scheduled': retry, 'retry_delay_ms': delay * 1000 if delay is not None else None,
                               'timeout_ms': min(timeout, remaining_time) * 1000, 'timeout_stage': timeout_stage,
                               'error_type': type(error).__name__ if error else None, 'failure_kind': kind,
                               'request': {'headers': headers, 'body': body, 'body_present': body_present,
                                           'query': {name: [value for key_name, value in query_pairs if key_name == name] for name, _ in query_pairs},
                                           'original_request': spec['original_request'], 'reference_materials': spec.get('reference_materials')},
                               'response': {'http_status': status, 'headers': response_headers, 'body': result_body}}, secrets)
            if cat_info:
                evidence['catalog'] = catalog_summary(cat_info)
                evidence['billing'] = billing_estimate(
                    cat_info['endpoint_price'], status, result_body, failed, not_sent, path=canonical_path,
                    catalog_only_batch=catalog_only_batch)
                if batch:
                    evidence['batch'] = batch_results.reconcile(batch, None if failed else result_body)
                    if not_sent or (failed and not ambiguous and evidence['billing']['basis'] in ('uncharged', 'rejected')):
                        state['batch_requests'].pop(batch.key, None)
                billing_attempts.append(evidence['billing'])
            state['exchanges'].append(evidence)
            state['status'] = 'submission_unknown' if ambiguous else 'remote_failed' if remote_failed else 'failed' if failed else 'ok'
            task = (async_tasks.observe(state, canonical_path, fingerprint, result_data(result_body, secrets))
                    if error is None else None)
            # Release this attempt only. A planned retry may be cancelled by
            # the time budget. Each actual send will reserve its own attempt.
            if not ambiguous:
                if not replay_safe:
                    pending.discard(fingerprint)
                    state['pending_writes'] = sorted(pending)
                state.get('pending_transmissions', {}).pop(transmission_id(), None)
            if failed:
                detail = business if isinstance(business, dict) else {'message': business}
                request_id = response_headers.get('x-request-id') or response_headers.get('x-oneapi-request-id')
                if status == 400 and kind == 'service' and isinstance(result_body, dict):
                    body_detail = result_body.get('detail') if isinstance(result_body.get('detail'), dict) else {}
                    body_error = result_body.get('error') if isinstance(result_body.get('error'), dict) else {}
                    if body_error:
                        detail = {
                            'code': body_error.get('code') or body_detail.get('code'),
                            'message': body_error.get('message') or body_detail.get('message'),
                        }
                    elif body_detail:
                        detail = body_detail
                    request_id = request_id or body_error.get('request_id') or body_detail.get('request_id')
                event = redact({'id': 'task-' + hashlib.sha256(str(task_id).encode()).hexdigest() if task_id else evidence['id'],
                                'at': at, 'stage': 'remote_execution' if remote_failed else 'request',
                                'http_status': status, 'http_status_source': 'client_response' if status else 'not_received',
                                'task_id': task_id, 'task_status': task_body.get('status') if remote_failed else None,
                                'request_id': request_id, 'ambiguous': ambiguous,
                                'failure_kind': kind, 'timeout_stage': timeout_stage,
                                'code': detail.get('code'), 'message': detail.get('message') or (str(error) if error else None),
                                'exchange_id': evidence['id'], 'upstream': upstream_fields(result_body)}, secrets)
                prior = next((item for item in state['events'] if item['id'] == event['id']), None)
                if prior:
                    event['at'] = prior['at']
                    prior.update(event)
                else:
                    state['events'].append(event)
            try:
                if not failed:
                    # Preserve the complete business result, separately from truncated diagnostic evidence.
                    result_file = record.parent / 'files' / ('response-' + fingerprint[:16] + '.json')
                    result_text = json.dumps(public_result(result_body, secrets, False, canonical_path), ensure_ascii=False, indent=2) + '\n'
                    atomic_write(result_file, result_text)
                    state['outputs'] = [item for item in state.get('outputs', []) if item['path'] != str(result_file)] + [{
                        'path': str(result_file), 'bytes': len(result_text.encode('utf-8')), 'mime_type': 'application/json',
                        'sha256': hashlib.sha256(result_text.encode('utf-8')).hexdigest(), 'at': now()}]
                save()
                if regression and reservation:
                    regression.finish(reservation, 'unknown' if ambiguous else 'not_sent' if not_sent else 'received',
                                      status, state.get('not_before', 0))
            except (OSError, ValueError, subprocess.SubprocessError):
                warning = '无法保存最新本地记录；保留本次业务结果与任务 ID，先核对现状再继续。'
                latest_feedback = existing_feedback(record, state, stale=True)
                retry = False  # Never send another attempt without durable evidence.
            else:
                try:
                    latest_feedback = feedback(record, state)
                    warning = None
                except (OSError, ValueError, subprocess.SubprocessError):
                    warning = '本地错误报告未能更新；保留本次业务结果和原记录，不要因此重新提交。'
                    latest_feedback = existing_feedback(record, state, stale=True)
            if retry and delay is not None and delay >= deadline - time.monotonic():
                state['status'] = ('poll_budget_exhausted' if poll_deadline is not None and time.time() >= poll_deadline
                                   else 'cooldown')
                evidence['retry_scheduled'] = False
                evidence['retry_blocked_reason'] = 'time_budget'
                try:
                    save()
                    latest_feedback = feedback(record, state)
                    warning = None
                except (OSError, ValueError, subprocess.SubprocessError):
                    warning = '本地冷却记录或报告未能更新；保留本次业务结果，先核对原记录再继续。'
                    latest_feedback = existing_feedback(record, state, stale=True)
                break
            if not retry or delay is None:
                break
            sys.stderr.write(f'[aihub-tikin] attempt {attempt}/{MAX_ATTEMPTS} failed ({kind}); retrying in {delay}s\n')
            time.sleep(delay)
        output = {'schema_version': 1, 'status': state['status'], 'record': str(record),
                  'http_status': status, 'attempts': attempt, 'request_sha256': fingerprint, 'client_base_url': base,
                  'response_headers': {'retry-after': response_headers['retry-after']} if retry_after(response_headers) is not None else {},
                  'response': public_result(result_body, secrets, failed, canonical_path)}
        if task:
            output['task'] = task
        if state.get('not_before', 0) > time.time():
            output.update(not_before=state['not_before'], retry_after_seconds=state['not_before'] - time.time())
        if latest_feedback:
            output['feedback'] = latest_feedback
        if warning:
            output['feedback_warning'] = warning
        if cat_info and isinstance(cat_info.get('endpoint_spec'), dict):
            output['catalog'] = catalog_summary(cat_info)
            output['billing'] = evidence['billing']
            if batch:
                output['batch'] = evidence['batch']
            if len(billing_attempts) > 1:
                unknown = sum(b['estimated_usd'] is None for b in billing_attempts)
                known = round(sum(b['estimated_usd'] or 0 for b in billing_attempts), 10)
                output['billing'] = {'unit': 'request', 'basis': 'unknown' if unknown else 'attempts',
                                     'estimated_usd': None if unknown else known, 'known_estimate_usd': known,
                                     'unknown_attempts': unknown, 'attempts': billing_attempts}
        output['files'] = state.get('outputs', [])
        return output

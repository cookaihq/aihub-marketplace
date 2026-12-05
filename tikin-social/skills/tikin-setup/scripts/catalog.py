"""Two-tier dynamic capability catalog client, cache, live pricing overlay, and pre-call validator."""
from __future__ import annotations

from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
import hashlib
from http.client import HTTPException
import json
import math
import os
from pathlib import Path
import re
import socket
import ssl
import tempfile
import time
from typing import Any, Mapping
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qsl, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

from request_reporting import redact, secret_values

# Preserved workflow constants (imported by async_tasks.py)
CAPTION_CREATE = '/api/v1/youtube/web_v2/get_video_captions'
CAPTION_RESULT = '/api/v1/youtube/web_v2/get_video_captions_result'
LINKEDIN_PREFIX = '/api/v1/linkedin/web_v2/async/'
LINKEDIN_CREATES = frozenset(
    LINKEDIN_PREFIX + suffix
    for suffix in (
        'create_company_profile_task',
        'create_post_detail_task',
        'create_user_profile_task',
    )
)
LINKEDIN_STATUS = LINKEDIN_PREFIX + 'get_task_status'
LINKEDIN_RESULT = LINKEDIN_PREFIX + 'get_task_result'

# Explicitly verified read-only endpoints whose underlying wire method is POST.
# Keep this allowlist narrow; never blanket-mark arbitrary POST endpoints read-only.
VERIFIED_READ_ENDPOINTS = frozenset((
    'wechat_mp/v2/fetch_account_articles',
    'wechat_mp/v2/fetch_account_profile',
    'wechat_mp/v2/fetch_account_services',
    'wechat_mp/v2/fetch_article_ad',
    'wechat_mp/v2/fetch_article_comments',
    'wechat_mp/v2/fetch_article_detail',
    'wechat_mp/v2/fetch_article_detail_h5',
    'wechat_mp/v2/fetch_article_stats',
    'wechat_mp/v2/fetch_article_stats_h5',
    'wechat_mp/v2/fetch_comment_replies',
    'wechat_mp/v2/fetch_related_articles',
))

# ADR 0006 named network & cache constants:
# Lightweight (<1 MB) public metadata and pricing GET requests use a 10s per-request timeout
# and 25s wall-clock budget (up to 3 attempts, 1s/2s backoff) so offline or jittery environments
# degrade promptly to local cache or bundled fallback without blocking business calls.
DEFAULT_CATALOG_BASE_URL = 'https://tikin.net/catalog'
DEFAULT_PRICING_URL = 'https://console.tikin.net/api/pricing'
CATALOG_TIMEOUT_SECONDS = 10.0
CATALOG_BUDGET_SECONDS = 25.0
CATALOG_MAX_ATTEMPTS = 3
CATALOG_BACKOFF_SECONDS = (1.0, 2.0)
MAX_CATALOG_BYTES = 16 * 1024 * 1024
USER_AGENT = 'tikin-social/4.5.1'

BUNDLED_CATALOG_DIR = Path(__file__).resolve().parents[2] / 'tikin-endpoint-discovery' / 'references' / 'catalog'
SAFE_PLATFORM_RE = re.compile(r'^[a-z0-9_]{1,40}$')
SAFE_SPEC_PATH_RE = re.compile(r'^platforms/[a-z0-9_]{1,40}\.json$')
INT_STRING_RE = re.compile(r'^[+-]?\d+$')
FLOAT_STRING_RE = re.compile(r'^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$')

_BUNDLED_INDEX_BY_PATH: dict[str, dict[str, Any]] | None = None


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _is_loopback_or_local(url: str) -> bool:
    host = (urlsplit(url).hostname or '').lower()
    return host in ('127.0.0.1', 'localhost', '::1')


def default_cache_dir(cache_dir: str | Path | None = None) -> Path:
    """Resolve OS-level public metadata cache directory (outside Plugin installation)."""
    if cache_dir is not None:
        return Path(cache_dir)
    override = os.environ.get('TIKIN_CATALOG_CACHE_DIR', '').strip()
    if override:
        return Path(override)
    if os.name == 'nt':
        base = os.environ.get('LOCALAPPDATA', '').strip()
        root = Path(base) if base else (Path.home() / 'AppData' / 'Local')
        return root / 'tikin-social' / 'cache' / 'catalog'
    xdg = os.environ.get('XDG_CACHE_HOME', '').strip()
    root = Path(xdg) if xdg else (Path.home() / '.cache')
    return root / 'tikin-social' / 'catalog'


def write_cache_bytes_atomic(path: Path, data: bytes) -> bool:
    """Atomically write public catalog cache data using OS default directory permissions.

    Strictly follows docs/agents/skill-directory-permissions.md: never passes restrictive
    directory modes (e.g. 0700) and never tightens ACLs on cache directories or public metadata.
    Returns False without raising if the target cache path is read-only or unavailable.
    """
    fd: int | None = None
    tmp_path: Path | None = None
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp_name = tempfile.mkstemp(dir=path.parent, prefix=f'.{path.name}.', suffix='.tmp')
        tmp_path = Path(tmp_name)
        with os.fdopen(fd, 'wb') as stream:
            fd = None
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(tmp_path, path)
        return True
    except OSError:
        return False
    finally:
        if fd is not None:
            try:
                os.close(fd)
            except OSError:
                pass
        if tmp_path is not None:
            try:
                tmp_path.unlink(missing_ok=True)
            except OSError:
                pass


def _write_cache_json_atomic(path: Path, payload: dict[str, Any]) -> bool:
    encoded = (json.dumps(payload, ensure_ascii=False, sort_keys=True) + '\n').encode('utf-8')
    return write_cache_bytes_atomic(path, encoded)


def _read_json_file(path: Path) -> Any | None:
    try:
        raw = path.read_bytes()
        if len(raw) > MAX_CATALOG_BYTES:
            return None
        return json.loads(raw.decode('utf-8'))
    except (OSError, ValueError, UnicodeDecodeError):
        return None


def _parse_retry_after(headers: Mapping[str, str]) -> float | None:
    raw = headers.get('retry-after')
    if not isinstance(raw, str) or not raw.strip():
        return None
    text = raw.strip()
    try:
        if re.fullmatch(r'[0-9]+(?:\.[0-9]+)?', text):
            seconds = float(text)
        else:
            parsed = parsedate_to_datetime(text)
            if parsed.tzinfo is None:
                return None
            seconds = parsed.timestamp() - time.time()
    except (ValueError, TypeError, OverflowError):
        return None
    return max(0.0, seconds) if math.isfinite(seconds) else None


def fetch_conditional(
    url: str,
    etag: str | None = None,
    timeout: float = CATALOG_TIMEOUT_SECONDS,
    budget: float = CATALOG_BUDGET_SECONDS,
    max_attempts: int = CATALOG_MAX_ATTEMPTS,
) -> tuple[int | None, dict[str, str], bytes, str | None]:
    """Fetch a public JSON asset with optional If-None-Match and ADR 0006 bounded retry.

    Returns (http_status, lowercase_headers, raw_body, error_reason).
    HTTP 304 Not Modified returns (304, headers, b'', None).
    """
    deadline = time.monotonic() + budget
    headers = {
        'Accept': 'application/json',
        'User-Agent': USER_AGENT,
    }
    if etag:
        headers['If-None-Match'] = etag

    last_error: str | None = None
    for attempt in range(1, max_attempts + 1):
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            return None, {}, b'', last_error or 'budget_exhausted'
        per_call_timeout = min(timeout, remaining)
        req = Request(url, method='GET', headers=headers)
        response = None
        status: int | None = None
        resp_headers: dict[str, str] = {}
        transient = False
        try:
            try:
                response = build_opener(_NoRedirect).open(req, timeout=per_call_timeout)
                status = response.code
                resp_headers = {k.lower(): v for k, v in response.headers.items()}
            except HTTPError as exc:
                response = exc
                status = exc.code
                resp_headers = {k.lower(): v for k, v in exc.headers.items()} if exc.headers else {}
                if status == 304:
                    return 304, resp_headers, b'', None
                if status == 429 or status >= 500:
                    transient = True
                    last_error = f'http_{status}'
                else:
                    return status, resp_headers, b'', f'http_{status}'

            if not transient:
                chunks: list[bytes] = []
                size = 0
                while True:
                    left = deadline - time.monotonic()
                    if left <= 0:
                        raise TimeoutError('catalog read deadline exceeded')
                    sock = getattr(getattr(getattr(response, 'fp', None), 'raw', None), '_sock', None)
                    if sock:
                        sock.settimeout(min(per_call_timeout, left))
                    chunk = response.read1(min(65536, MAX_CATALOG_BYTES + 1 - size))
                    if not chunk:
                        break
                    size += len(chunk)
                    if size > MAX_CATALOG_BYTES:
                        return status, resp_headers, b'', 'response_too_large'
                    chunks.append(chunk)
                return status, resp_headers, b''.join(chunks), None
        except URLError as exc:
            reason = exc.reason
            if isinstance(reason, ssl.SSLCertVerificationError):
                return None, {}, b'', 'certificate_error'
            transient = True
            last_error = f'url_error:{type(reason).__name__}'
        except ssl.SSLCertVerificationError:
            return None, {}, b'', 'certificate_error'
        except (TimeoutError, socket.timeout, ConnectionError, HTTPException, OSError) as exc:
            transient = True
            last_error = f'transport_error:{type(exc).__name__}'
        finally:
            if response is not None:
                try:
                    response.close()
                except OSError:
                    pass

        if not transient or attempt >= max_attempts:
            return status, resp_headers, b'', last_error or 'request_failed'

        retry_after = _parse_retry_after(resp_headers)
        delay = retry_after if retry_after is not None else CATALOG_BACKOFF_SECONDS[min(attempt - 1, len(CATALOG_BACKOFF_SECONDS) - 1)]
        if delay >= (deadline - time.monotonic()):
            return status, resp_headers, b'', 'cooldown_exceeds_budget'
        if delay > 0:
            time.sleep(delay)

    return None, {}, b'', last_error or 'request_failed'


def should_refresh_online(api_base_url: str | None = None, offline: bool = False) -> bool:
    """Determine whether remote catalog/pricing refresh should run."""
    if offline:
        return False
    if os.environ.get('TIKIN_CATALOG_OFFLINE', '').strip().lower() in ('1', 'true', 'yes'):
        return False
    if os.environ.get('TIKIN_CATALOG_BASE_URL', '').strip() or os.environ.get('TIKIN_PRICING_URL', '').strip():
        return True
    if api_base_url is None:
        return True
    host = (urlsplit(api_base_url).hostname or '').lower()
    return host == 'console.tikin.net' or host.endswith('.tikin.net')


def resolve_catalog_base_url() -> str:
    override = os.environ.get('TIKIN_CATALOG_BASE_URL', '').strip()
    return (override or DEFAULT_CATALOG_BASE_URL).rstrip('/')


def resolve_pricing_url(api_base_url: str | None = None, index_doc: dict[str, Any] | None = None) -> str:
    override = os.environ.get('TIKIN_PRICING_URL', '').strip()
    if override:
        return override
    catalog_override = os.environ.get('TIKIN_CATALOG_BASE_URL', '').strip()
    if catalog_override and _is_loopback_or_local(catalog_override):
        parsed = urlsplit(catalog_override)
        return f'{parsed.scheme}://{parsed.netloc}/api/pricing'
    if api_base_url:
        host = (urlsplit(api_base_url).hostname or '').lower()
        if host == 'console.tikin.net' or host.endswith('.tikin.net'):
            return api_base_url.rstrip('/') + '/api/pricing'
    if isinstance(index_doc, dict):
        svc = index_doc.get('service')
        if isinstance(svc, dict) and isinstance(svc.get('pricing_api_url'), str) and svc['pricing_api_url'].startswith('http'):
            return svc['pricing_api_url']
    return DEFAULT_PRICING_URL


def _is_valid_index(doc: Any) -> bool:
    return (
        isinstance(doc, dict)
        and doc.get('schema_version') == '2.0.0'
        and isinstance(doc.get('platforms'), list)
        and len(doc['platforms']) > 0
        and isinstance(doc.get('endpoints'), list)
        and len(doc['endpoints']) > 0
    )


def _is_valid_shard(doc: Any, expected_platform: str) -> bool:
    return (
        isinstance(doc, dict)
        and doc.get('schema_version') == '2.0.0'
        and isinstance(doc.get('platform'), dict)
        and doc['platform'].get('id') == expected_platform
        and isinstance(doc.get('endpoints'), dict)
    )


def _read_cached_index(cache_dir: Path) -> tuple[dict[str, Any] | None, str | None, str | None]:
    idx_path = cache_dir / 'index.json'
    meta_path = cache_dir / 'index.meta.json'
    try:
        raw = idx_path.read_bytes()
        if len(raw) > MAX_CATALOG_BYTES:
            return None, None, None
        doc = json.loads(raw.decode('utf-8'))
        if not _is_valid_index(doc):
            return None, None, None
        sha = _sha256_bytes(raw)
        meta = _read_json_file(meta_path)
        etag = meta.get('etag') if isinstance(meta, dict) and isinstance(meta.get('etag'), str) else None
        return doc, sha, etag
    except (OSError, ValueError, UnicodeDecodeError):
        return None, None, None


def _read_bundled_index() -> tuple[dict[str, Any], str]:
    idx_path = BUNDLED_CATALOG_DIR / 'index.json'
    raw = idx_path.read_bytes()
    doc = json.loads(raw.decode('utf-8'))
    if not _is_valid_index(doc):
        raise ValueError('bundled fallback catalog index.json is invalid')
    return doc, _sha256_bytes(raw)


def _parse_pricing_doc(doc: Any) -> tuple[dict[str, dict[str, Any]], str | None, dict[str, Any]] | None:
    if not isinstance(doc, dict) or doc.get('success') is not True or not isinstance(doc.get('data'), list):
        return None
    models: dict[str, dict[str, Any]] = {}
    for item in doc['data']:
        if not isinstance(item, dict):
            continue
        name = item.get('model_name')
        if not isinstance(name, str) or not name.strip():
            continue
        price = item.get('model_price')
        if isinstance(price, bool) or not isinstance(price, (int, float)) or not math.isfinite(price) or price < 0:
            continue
        groups = item.get('enable_groups')
        models[name.strip()] = {
            'price_usd': float(price),
            'quota_type': item.get('quota_type'),
            'enable_groups': [str(g) for g in groups] if isinstance(groups, list) else [],
        }
    if not models:
        return None
    version = doc.get('pricing_version')
    group_ratio = doc.get('group_ratio') if isinstance(doc.get('group_ratio'), dict) else {}
    return models, (str(version) if isinstance(version, str) else None), group_ratio


def _read_cached_pricing(cache_dir: Path) -> tuple[dict[str, dict[str, Any]] | None, str | None]:
    doc = _read_json_file(cache_dir / 'pricing.json')
    if not isinstance(doc, dict) or not isinstance(doc.get('models'), dict):
        return None, None
    return doc['models'], doc.get('pricing_version') if isinstance(doc.get('pricing_version'), str) else None


def load_catalog_index(
    offline: bool = False,
    cache_dir: str | Path | None = None,
    api_base_url: str | None = None,
    fetch_pricing: bool = True,
) -> dict[str, Any]:
    """Load global catalog index + optional live pricing overlay along the fallback chain."""
    cdir = default_cache_dir(cache_dir)
    online = should_refresh_online(api_base_url=api_base_url, offline=offline)
    cached_doc, cached_sha, cached_etag = _read_cached_index(cdir)

    index_doc: dict[str, Any] | None = None
    index_sha = ''
    index_source = 'bundled_fallback'

    if online:
        index_url = f'{resolve_catalog_base_url()}/index.json'
        status, resp_headers, raw, _err = fetch_conditional(
            index_url,
            etag=cached_etag if cached_doc is not None else None,
        )
        if status == 304 and cached_doc is not None and cached_sha is not None:
            index_doc = cached_doc
            index_sha = cached_sha
            index_source = 'live_304'
            new_etag = resp_headers.get('etag') or cached_etag
            _write_cache_json_atomic(
                cdir / 'index.meta.json',
                {'etag': new_etag, 'sha256': cached_sha, 'fetched_at': _utc_now()},
            )
        elif status == 200 and raw:
            try:
                parsed = json.loads(raw.decode('utf-8'))
                if _is_valid_index(parsed):
                    index_doc = parsed
                    index_sha = _sha256_bytes(raw)
                    index_source = 'live_200'
                    write_cache_bytes_atomic(cdir / 'index.json', raw)
                    _write_cache_json_atomic(
                        cdir / 'index.meta.json',
                        {'etag': resp_headers.get('etag'), 'sha256': index_sha, 'fetched_at': _utc_now()},
                    )
            except (ValueError, UnicodeDecodeError):
                pass

    if index_doc is None:
        if cached_doc is not None and cached_sha is not None:
            index_doc = cached_doc
            index_sha = cached_sha
            index_source = 'cache'
        else:
            index_doc, index_sha = _read_bundled_index()
            index_source = 'bundled_fallback'

    pricing_models: dict[str, dict[str, Any]] | None = None
    pricing_version: str | None = None
    pricing_source = 'catalog'

    if fetch_pricing:
        if online:
            pricing_url = resolve_pricing_url(api_base_url=api_base_url, index_doc=index_doc)
            p_status, _p_headers, p_raw, _p_err = fetch_conditional(pricing_url)
            if p_status == 200 and p_raw:
                try:
                    parsed_pricing = _parse_pricing_doc(json.loads(p_raw.decode('utf-8')))
                except (ValueError, UnicodeDecodeError):
                    parsed_pricing = None
                if parsed_pricing is not None:
                    pricing_models, pricing_version, group_ratio = parsed_pricing
                    pricing_source = 'live'
                    _write_cache_json_atomic(
                        cdir / 'pricing.json',
                        {
                            'fetched_at': _utc_now(),
                            'pricing_version': pricing_version,
                            'group_ratio': group_ratio,
                            'models': pricing_models,
                        },
                    )
        if pricing_models is None:
            cached_pricing, cached_pver = _read_cached_pricing(cdir)
            if cached_pricing is not None:
                pricing_models = cached_pricing
                pricing_version = cached_pver
                pricing_source = 'cached_pricing'

    platforms_by_id: dict[str, dict[str, Any]] = {}
    for plat in index_doc.get('platforms', []):
        if isinstance(plat, dict) and isinstance(plat.get('id'), str):
            platforms_by_id[plat['id']] = plat

    index_by_path: dict[str, dict[str, Any]] = {}
    for row in index_doc.get('endpoints', []):
        if isinstance(row, dict) and isinstance(row.get('e'), str):
            index_by_path[row['e']] = row

    return {
        'index': index_doc,
        'index_sha256': index_sha,
        'index_source': index_source,
        'pricing_models': pricing_models,
        'pricing_source': pricing_source,
        'pricing_version': pricing_version,
        'platforms_by_id': platforms_by_id,
        'index_by_path': index_by_path,
        'online': online,
        'cache_dir': str(cdir),
    }


def _read_cached_shard(cache_dir: Path, platform: str) -> tuple[dict[str, Any] | None, str | None, str | None]:
    shard_path = cache_dir / 'platforms' / f'{platform}.json'
    meta_path = cache_dir / 'platforms' / f'{platform}.meta.json'
    try:
        raw = shard_path.read_bytes()
        if len(raw) > MAX_CATALOG_BYTES:
            return None, None, None
        doc = json.loads(raw.decode('utf-8'))
        if not _is_valid_shard(doc, platform):
            return None, None, None
        sha = _sha256_bytes(raw)
        meta = _read_json_file(meta_path)
        etag = meta.get('etag') if isinstance(meta, dict) and isinstance(meta.get('etag'), str) else None
        return doc, sha, etag
    except (OSError, ValueError, UnicodeDecodeError):
        return None, None, None


def _read_bundled_shard(platform: str) -> tuple[dict[str, Any] | None, str | None]:
    if not SAFE_PLATFORM_RE.fullmatch(platform):
        return None, None
    shard_path = BUNDLED_CATALOG_DIR / 'platforms' / f'{platform}.json'
    try:
        raw = shard_path.read_bytes()
        doc = json.loads(raw.decode('utf-8'))
        if not _is_valid_shard(doc, platform):
            return None, None
        return doc, _sha256_bytes(raw)
    except (OSError, ValueError, UnicodeDecodeError):
        return None, None


def load_platform_shard(
    platform: str,
    index_result: dict[str, Any],
    offline: bool = False,
    cache_dir: str | Path | None = None,
) -> tuple[dict[str, Any] | None, str, str | None]:
    """Lazy-load a single platform parameter shard with If-None-Match & spec_sha256 check."""
    if not isinstance(platform, str) or not SAFE_PLATFORM_RE.fullmatch(platform):
        return None, 'unavailable', None

    cdir = default_cache_dir(cache_dir if cache_dir is not None else index_result.get('cache_dir'))
    plat_meta = index_result.get('platforms_by_id', {}).get(platform, {})
    spec_path = plat_meta.get('spec_path') if isinstance(plat_meta, dict) else None
    if not isinstance(spec_path, str) or not SAFE_SPEC_PATH_RE.fullmatch(spec_path):
        spec_path = f'platforms/{platform}.json'
    expected_sha = plat_meta.get('spec_sha256') if isinstance(plat_meta, dict) else None
    if not isinstance(expected_sha, str) or not expected_sha:
        expected_sha = None

    cached_doc, cached_sha, cached_etag = _read_cached_shard(cdir, platform)
    cached_matches = cached_doc is not None and (expected_sha is None or cached_sha == expected_sha)

    online = bool(index_result.get('online')) and not offline
    if online:
        shard_url = f'{resolve_catalog_base_url()}/{spec_path}'
        status, resp_headers, raw, _err = fetch_conditional(
            shard_url,
            etag=cached_etag if (cached_matches and cached_etag) else None,
        )
        if status == 304 and cached_matches and cached_doc is not None and cached_sha is not None:
            new_etag = resp_headers.get('etag') or cached_etag
            _write_cache_json_atomic(
                cdir / 'platforms' / f'{platform}.meta.json',
                {'etag': new_etag, 'sha256': cached_sha, 'fetched_at': _utc_now()},
            )
            return cached_doc, 'live_304', cached_sha
        if status == 200 and raw:
            actual_sha = _sha256_bytes(raw)
            if expected_sha is None or actual_sha == expected_sha:
                try:
                    parsed = json.loads(raw.decode('utf-8'))
                except (ValueError, UnicodeDecodeError):
                    parsed = None
                if _is_valid_shard(parsed, platform):
                    write_cache_bytes_atomic(cdir / 'platforms' / f'{platform}.json', raw)
                    _write_cache_json_atomic(
                        cdir / 'platforms' / f'{platform}.meta.json',
                        {'etag': resp_headers.get('etag'), 'sha256': actual_sha, 'fetched_at': _utc_now()},
                    )
                    return parsed, 'live_200', actual_sha
            # Integrity mismatch or invalid JSON: reject without overwriting valid cache.

    if cached_matches and cached_doc is not None:
        return cached_doc, 'cache', cached_sha

    bundled_doc, bundled_sha = _read_bundled_shard(platform)
    if bundled_doc is not None:
        return bundled_doc, 'bundled_fallback', bundled_sha

    if cached_doc is not None:
        return cached_doc, 'cache', cached_sha
    return None, 'unavailable', None


def _is_verified_read_endpoint(path_or_id: str) -> bool:
    ep_id = path_or_id.strip().removeprefix('/api/v1/').lstrip('/')
    return ep_id in VERIFIED_READ_ENDPOINTS


def _normalize_endpoint_path(path_or_id: str) -> str:
    value = path_or_id.strip()
    if not value.startswith('/'):
        value = '/' + value
    if not value.startswith('/api/v1/'):
        value = '/api/v1/' + value.lstrip('/')
    return urlsplit(value).path


def _extract_platform(path: str) -> str | None:
    if not path.startswith('/api/v1/'):
        return None
    parts = path.split('/')
    if len(parts) < 5:
        return None
    plat = parts[3].lower()
    return plat if SAFE_PLATFORM_RE.fullmatch(plat) else None


def _overlay_price(endpoint_id: str, catalog_price: float, index_result: dict[str, Any]) -> tuple[float, str, bool | None, list[str]]:
    pricing_models = index_result.get('pricing_models')
    pricing_source = index_result.get('pricing_source', 'catalog')
    if isinstance(pricing_models, dict):
        live_entry = pricing_models.get(endpoint_id)
        if isinstance(live_entry, dict) and isinstance(live_entry.get('price_usd'), (int, float)):
            src = 'live_pricing' if pricing_source == 'live' else 'cached_pricing'
            return float(live_entry['price_usd']), src, True, list(live_entry.get('enable_groups', []))
        return float(catalog_price), 'catalog', (False if pricing_source == 'live' else None), []
    return float(catalog_price), 'catalog', None, []


def list_platforms(
    offline: bool = False,
    cache_dir: str | Path | None = None,
    api_base_url: str | None = None,
) -> dict[str, Any]:
    """List all supported platforms with bilingual display names, counts, and price ranges."""
    loaded = load_catalog_index(offline=offline, cache_dir=cache_dir, api_base_url=api_base_url)
    index_doc = loaded['index']
    return {
        'platforms': index_doc.get('platforms', []),
        'stats': index_doc.get('stats', {}),
        'catalog': {
            'schema_version': index_doc.get('schema_version'),
            'spec_version': index_doc.get('spec_version'),
            'plugin_catalog_sha256': index_doc.get('plugin_catalog_sha256'),
            'index_sha256': loaded['index_sha256'],
            'index_source': loaded['index_source'],
            'pricing_source': loaded['pricing_source'],
            'pricing_version': loaded['pricing_version'],
        },
    }


def search_endpoints(
    terms: list[str],
    platform: str | None = None,
    method: str | None = None,
    limit: int = 20,
    offline: bool = False,
    cache_dir: str | Path | None = None,
    api_base_url: str | None = None,
) -> dict[str, Any]:
    """Search global catalog index without downloading any per-platform parameter shards."""
    loaded = load_catalog_index(offline=offline, cache_dir=cache_dir, api_base_url=api_base_url)
    index_doc = loaded['index']
    rows = list(index_doc.get('endpoints', []))

    if platform:
        plat_lower = platform.strip().lower()
        seg = '/' + plat_lower + '/'
        rows = [r for r in rows if r.get('p') == plat_lower or seg in str(r.get('e', '')).lower()]

    if method:
        m_upper = method.strip().upper()
        if m_upper == 'GET':
            # Backward-compatibility filter: unified wire method is POST, legacy GET maps to body_mode == "none".
            rows = [r for r in rows if r.get('bm') == 'none']
        elif m_upper == 'POST':
            rows = [r for r in rows if r.get('m', 'POST') == 'POST']
        else:
            rows = [r for r in rows if str(r.get('m', '')).upper() == m_upper]

    clean_terms = [t.lower() for t in terms if t.strip()]
    if clean_terms:
        scored: list[tuple[int, dict[str, Any]]] = []
        for row in rows:
            hay = ' '.join((
                str(row.get('e', '')),
                str(row.get('s', '')),
                str(row.get('sz', '')),
                str(row.get('tag', '')),
                str(row.get('p', '')),
                ' '.join(str(req) for req in row.get('req', [])),
            )).lower()
            hits = sum(1 for t in clean_terms if t in hay)
            if hits > 0:
                scored.append((hits, row))
        scored.sort(key=lambda item: (-item[0], len(str(item[1].get('e', ''))), str(item[1].get('e', ''))))
        matched = [row for _, row in scored]
    else:
        matched = sorted(rows, key=lambda r: str(r.get('e', '')))

    matched = matched[: max(0, limit)]
    results = []
    for row in matched:
        ep_id = str(row.get('id') or str(row.get('e', '')).removeprefix('/api/v1/'))
        cat_price = float(row.get('c', 0.0))
        eff_price, price_source, online_enabled, _groups = _overlay_price(ep_id, cat_price, loaded)
        results.append({
            'id': ep_id,
            'path': row['e'],
            'platform': row['p'],
            'method': row.get('m', 'POST'),
            'body_mode': row.get('bm', 'none'),
            'tag': row.get('tag', ''),
            'summary_en': row.get('s', ''),
            'summary_zh': row.get('sz', row.get('s', '')),
            'price_usd': eff_price,
            'catalog_price_usd': cat_price,
            'price_source': price_source,
            'online_enabled': online_enabled,
            'required': row.get('req', []),
            'param_count': row.get('pc', 0),
            'side_effects': False if _is_verified_read_endpoint(ep_id) else bool(row.get('se', True)),
            **({'query_keys': row['qk']} if 'qk' in row else {}),
            **({'workflow': row['wf']} if 'wf' in row else {}),
        })

    return {
        'results': results,
        'total_matched': len(results),
        'catalog': {
            'schema_version': index_doc.get('schema_version'),
            'spec_version': index_doc.get('spec_version'),
            'plugin_catalog_sha256': index_doc.get('plugin_catalog_sha256'),
            'index_sha256': loaded['index_sha256'],
            'index_source': loaded['index_source'],
            'pricing_source': loaded['pricing_source'],
            'pricing_version': loaded['pricing_version'],
        },
    }


def _build_request_file_example(endpoint_spec: dict[str, Any]) -> dict[str, Any]:
    ep_key = str(endpoint_spec.get('path') or endpoint_spec.get('id') or '')
    example: dict[str, Any] = {
        'original_request': '<用户原始需求原文>',
        'method': 'POST',
        'side_effects': False if _is_verified_read_endpoint(ep_key) else bool(endpoint_spec.get('side_effects', True)),
        'path': endpoint_spec['path'],
        'body': endpoint_spec.get('request_example', {}),
    }
    return example


def describe_endpoint(
    path_or_id: str,
    offline: bool = False,
    cache_dir: str | Path | None = None,
    api_base_url: str | None = None,
) -> dict[str, Any]:
    """Return full endpoint parameter contract by lazy-loading only its platform shard."""
    path = _normalize_endpoint_path(path_or_id)
    loaded = load_catalog_index(offline=offline, cache_dir=cache_dir, api_base_url=api_base_url)
    index_doc = loaded['index']
    platform = _extract_platform(path)

    if not platform or platform not in loaded['platforms_by_id']:
        return {
            'error': 'operation_not_in_catalog',
            'path': path,
            'hint': 'Run tikin-find-endpoint "<keywords>" to search active /api/v1/... endpoints.',
            'catalog': {
                'schema_version': index_doc.get('schema_version'),
                'spec_version': index_doc.get('spec_version'),
                'index_source': loaded['index_source'],
                'pricing_source': loaded['pricing_source'],
            },
        }

    shard_doc, shard_source, shard_sha = load_platform_shard(platform, loaded, offline=offline, cache_dir=cache_dir)
    endpoint_spec = shard_doc.get('endpoints', {}).get(path) if isinstance(shard_doc, dict) else None
    if not isinstance(endpoint_spec, dict):
        return {
            'error': 'operation_not_in_catalog',
            'path': path,
            'platform': platform,
            'hint': f'Run tikin-find-endpoint --platform {platform} to list active endpoints on this platform.',
            'catalog': {
                'schema_version': index_doc.get('schema_version'),
                'spec_version': index_doc.get('spec_version'),
                'index_source': loaded['index_source'],
                'shard_source': shard_source,
                'pricing_source': loaded['pricing_source'],
            },
        }

    ep_id = str(endpoint_spec.get('id') or path.removeprefix('/api/v1/'))
    cat_price = float(endpoint_spec.get('price_usd', 0.0))
    eff_price, price_source, online_enabled, enable_groups = _overlay_price(ep_id, cat_price, loaded)
    params = endpoint_spec.get('parameters', [])
    required_params = [p['name'] for p in params if isinstance(p, dict) and p.get('required')]

    result: dict[str, Any] = {
        'id': ep_id,
        'path': path,
        'platform': platform,
        'tag': endpoint_spec.get('tag', ''),
        'method': endpoint_spec.get('method', 'POST'),
        'body_mode': endpoint_spec.get('body_mode', 'none'),
        'summary_en': endpoint_spec.get('summary_en', ''),
        'summary_zh': endpoint_spec.get('summary_zh', ''),
        'price_usd': eff_price,
        'catalog_price_usd': cat_price,
        'price_source': price_source,
        'online_enabled': online_enabled,
        'enable_groups': enable_groups,
        'rate_limit': endpoint_spec.get('rate_limit'),
        'side_effects': False if _is_verified_read_endpoint(ep_id) else bool(endpoint_spec.get('side_effects', True)),
        'required_parameters': required_params,
        'parameters': params,
        'request_example': endpoint_spec.get('request_example', {}),
        'request_file_example': _build_request_file_example(endpoint_spec),
        'catalog': {
            'schema_version': index_doc.get('schema_version'),
            'spec_version': index_doc.get('spec_version'),
            'plugin_catalog_sha256': index_doc.get('plugin_catalog_sha256'),
            'index_sha256': loaded['index_sha256'],
            'spec_sha256': shard_sha,
            'index_source': loaded['index_source'],
            'shard_source': shard_source,
            'pricing_source': loaded['pricing_source'],
            'pricing_version': loaded['pricing_version'],
        },
    }
    if 'query_keys' in endpoint_spec:
        result['query_keys'] = endpoint_spec['query_keys']
    if 'notes_zh' in endpoint_spec:
        result['notes_zh'] = endpoint_spec['notes_zh']
    if 'notes_en' in endpoint_spec:
        result['notes_en'] = endpoint_spec['notes_en']
    if 'workflow' in endpoint_spec:
        result['workflow'] = endpoint_spec['workflow']
    return result


# Backward-compatible alias
def describe(path: str, method: str = 'POST', offline: bool = False, cache_dir: str | Path | None = None) -> dict[str, Any]:
    return describe_endpoint(path, offline=offline, cache_dir=cache_dir)


def _offline_index_by_path() -> dict[str, dict[str, Any]]:
    global _BUNDLED_INDEX_BY_PATH
    if _BUNDLED_INDEX_BY_PATH is None:
        try:
            doc, _ = _read_bundled_index()
            _BUNDLED_INDEX_BY_PATH = {
                row['e']: row
                for row in doc.get('endpoints', [])
                if isinstance(row, dict) and isinstance(row.get('e'), str)
            }
        except (OSError, ValueError, TypeError):
            _BUNDLED_INDEX_BY_PATH = {}
    return _BUNDLED_INDEX_BY_PATH


def _lookup_index_entry(path: str, snapshot: dict[str, Any] | None = None) -> dict[str, Any] | None:
    if isinstance(snapshot, dict):
        endpoints = snapshot.get('endpoints')
        if isinstance(endpoints, dict) and path in endpoints:
            spec = endpoints[path]
            if isinstance(spec, dict):
                return {'e': path, 'se': spec.get('side_effects')}
        index_map = snapshot.get('index_by_path')
        if isinstance(index_map, dict) and path in index_map:
            return index_map[path]
    return _offline_index_by_path().get(path)


def is_read_operation(path: str, snapshot: dict[str, Any] | None = None) -> bool:
    if path in LINKEDIN_CREATES or path == CAPTION_CREATE:
        return False
    if path in (CAPTION_RESULT, LINKEDIN_STATUS, LINKEDIN_RESULT):
        return True
    if _is_verified_read_endpoint(path):
        return True
    entry = _lookup_index_entry(path, snapshot)
    return bool(entry is not None and entry.get('se') is False)


def side_effects(path: str, method: str, snapshot: dict[str, Any] | None = None) -> bool | None:
    if path in LINKEDIN_CREATES or path == CAPTION_CREATE:
        return True
    if path in (CAPTION_RESULT, LINKEDIN_STATUS, LINKEDIN_RESULT):
        return False
    if _is_verified_read_endpoint(path):
        return None
    entry = _lookup_index_entry(path, snapshot)
    if entry is not None:
        if entry.get('se') is False:
            return None
        return True
    if method in ('GET', 'HEAD', 'OPTIONS'):
        return None
    return True


def _workflow_sibling_paths(endpoint_spec: dict[str, Any]) -> list[str]:
    wf = endpoint_spec.get('workflow')
    if not isinstance(wf, dict):
        return []
    out: list[str] = []
    for key in ('status_path', 'result_path'):
        target = wf.get(key)
        if isinstance(target, str) and target.startswith('/api/v1/'):
            out.append(target)
    return out


def prepare_task_catalog(
    canonical_path: str,
    api_base_url: str | None = None,
    offline: bool = False,
    cache_dir: str | Path | None = None,
) -> dict[str, Any]:
    """Load and verify catalog snapshot for a new task run (or dry-run)."""
    loaded = load_catalog_index(
        offline=offline,
        cache_dir=cache_dir,
        api_base_url=api_base_url,
        fetch_pricing=True,
    )
    index_doc = loaded['index']
    platform = _extract_platform(canonical_path)
    endpoint_spec: dict[str, Any] | None = None
    shard_source = 'not_loaded'
    shards_verified: list[str] = []
    cached_endpoints: dict[str, dict[str, Any]] = {}
    live_prices: dict[str, float] = {}

    if platform and platform in loaded['platforms_by_id']:
        shard_doc, shard_source, _shard_sha = load_platform_shard(
            platform,
            loaded,
            offline=offline,
            cache_dir=cache_dir,
        )
        if isinstance(shard_doc, dict):
            shards_verified.append(platform)
            ep_map = shard_doc.get('endpoints', {})
            spec = ep_map.get(canonical_path)
            if isinstance(spec, dict):
                endpoint_spec = spec
                cached_endpoints[canonical_path] = spec
                for sibling_path in _workflow_sibling_paths(spec):
                    sib_spec = ep_map.get(sibling_path)
                    if isinstance(sib_spec, dict):
                        cached_endpoints[sibling_path] = sib_spec

    endpoint_price: float | None = None
    price_source = loaded['pricing_source']
    online_enabled: bool | None = None
    if endpoint_spec is not None:
        ep_id = str(endpoint_spec.get('id') or canonical_path.removeprefix('/api/v1/'))
        endpoint_price, price_source, online_enabled, _ = _overlay_price(
            ep_id,
            float(endpoint_spec.get('price_usd', 0.0)),
            loaded,
        )
        live_prices[ep_id] = endpoint_price
        for sib_path, sib_spec in cached_endpoints.items():
            if sib_path == canonical_path:
                continue
            sib_id = str(sib_spec.get('id') or sib_path.removeprefix('/api/v1/'))
            sib_price, _, _, _ = _overlay_price(sib_id, float(sib_spec.get('price_usd', 0.0)), loaded)
            live_prices[sib_id] = sib_price

    platform_hashes = {
        pid: pmeta.get('spec_sha256')
        for pid, pmeta in loaded['platforms_by_id'].items()
        if isinstance(pmeta, dict) and isinstance(pmeta.get('spec_sha256'), str)
    }

    snapshot = {
        'schema_version': index_doc.get('schema_version'),
        'spec_version': index_doc.get('spec_version'),
        'plugin_catalog_sha256': index_doc.get('plugin_catalog_sha256'),
        'index_sha256': loaded['index_sha256'],
        'index_source': loaded['index_source'],
        'shard_source': shard_source,
        'pricing_source': loaded['pricing_source'],
        'pricing_version': loaded['pricing_version'],
        'verified_at': _utc_now(),
        'platform_hashes': platform_hashes,
        'shards_verified': shards_verified,
        'live_prices': live_prices,
        'endpoints': cached_endpoints,
    }

    live_enabled_models: set[str] | None = None
    if isinstance(loaded.get('pricing_models'), dict) and loaded['pricing_source'] == 'live':
        live_enabled_models = set(loaded['pricing_models'].keys())

    return {
        'snapshot': snapshot,
        'endpoint_spec': endpoint_spec,
        'catalog_source': loaded['index_source'],
        'shard_source': shard_source,
        'endpoint_price': endpoint_price,
        'price_source': price_source,
        'online_enabled': online_enabled,
        'online': loaded['online'],
        'live_enabled_models': live_enabled_models,
        'index_by_path': loaded['index_by_path'],
    }


def resolve_from_task_snapshot(
    canonical_path: str,
    snapshot: dict[str, Any],
    cache_dir: str | Path | None = None,
    api_base_url: str | None = None,
) -> dict[str, Any]:
    """Reuse an existing task's verified catalog snapshot without repeating metadata HTTP calls."""
    endpoints = snapshot.setdefault('endpoints', {})
    live_prices = snapshot.setdefault('live_prices', {})
    shards_verified = snapshot.setdefault('shards_verified', [])
    platform_hashes = snapshot.get('platform_hashes') if isinstance(snapshot.get('platform_hashes'), dict) else {}

    endpoint_spec = endpoints.get(canonical_path) if isinstance(endpoints, dict) else None
    shard_source = 'task_snapshot'

    if endpoint_spec is None:
        platform = _extract_platform(canonical_path)
        if platform and platform in platform_hashes:
            expected_sha = platform_hashes[platform]
            cdir = default_cache_dir(cache_dir)
            shard_doc: dict[str, Any] | None = None

            cached_doc, cached_sha, _etag = _read_cached_shard(cdir, platform)
            if cached_doc is not None and cached_sha == expected_sha:
                shard_doc = cached_doc
            else:
                bundled_doc, bundled_sha = _read_bundled_shard(platform)
                if bundled_doc is not None and bundled_sha == expected_sha:
                    shard_doc = bundled_doc
                elif platform not in shards_verified and should_refresh_online(api_base_url=api_base_url):
                    # Brand-new platform not yet on disk matching task hash: lazy-load once.
                    fake_index = {
                        'online': True,
                        'cache_dir': str(cdir),
                        'platforms_by_id': {platform: {'spec_path': f'platforms/{platform}.json', 'spec_sha256': expected_sha}},
                    }
                    shard_doc, shard_source, _ = load_platform_shard(platform, fake_index, cache_dir=cdir)
                elif bundled_doc is not None:
                    shard_doc = bundled_doc

            if isinstance(shard_doc, dict):
                if platform not in shards_verified:
                    shards_verified.append(platform)
                spec = shard_doc.get('endpoints', {}).get(canonical_path)
                if isinstance(spec, dict):
                    endpoint_spec = spec
                    endpoints[canonical_path] = spec
                    for sib_path in _workflow_sibling_paths(spec):
                        sib_spec = shard_doc.get('endpoints', {}).get(sib_path)
                        if isinstance(sib_spec, dict) and sib_path not in endpoints:
                            endpoints[sib_path] = sib_spec

    endpoint_price: float | None = None
    if isinstance(endpoint_spec, dict):
        ep_id = str(endpoint_spec.get('id') or canonical_path.removeprefix('/api/v1/'))
        if ep_id in live_prices:
            endpoint_price = float(live_prices[ep_id])
        else:
            endpoint_price = float(endpoint_spec.get('price_usd', 0.0))

    return {
        'snapshot': snapshot,
        'endpoint_spec': endpoint_spec,
        'catalog_source': 'task_snapshot',
        'shard_source': shard_source,
        'endpoint_price': endpoint_price,
        'price_source': snapshot.get('pricing_source', 'catalog'),
        'online_enabled': None,
        'online': False,
        'live_enabled_models': None,
        'index_by_path': None,
    }


def _json_type_name(value: Any) -> str:
    if value is None:
        return 'null'
    if isinstance(value, bool):
        return 'boolean'
    if isinstance(value, int):
        return 'integer'
    if isinstance(value, float):
        return 'number'
    if isinstance(value, str):
        return 'string'
    if isinstance(value, list):
        return 'array'
    if isinstance(value, dict):
        return 'object'
    return type(value).__name__


def _split_union_types(type_label: str) -> list[str]:
    parts: list[str] = []
    depth = 0
    buf: list[str] = []
    for ch in type_label:
        if ch == '<':
            depth += 1
            buf.append(ch)
        elif ch == '>':
            depth = max(0, depth - 1)
            buf.append(ch)
        elif ch == '|' and depth == 0:
            part = ''.join(buf).strip()
            if part:
                parts.append(part)
            buf = []
        else:
            buf.append(ch)
    tail = ''.join(buf).strip()
    if tail:
        parts.append(tail)
    return parts or ['any']


def _value_matches_single_type(value: Any, single_type: str, query_coercible: bool) -> bool:
    t = single_type.strip().lower()
    if t == 'any':
        return True
    if t.startswith('array<') and t.endswith('>'):
        if not isinstance(value, list):
            return False
        inner = t[6:-1].strip()
        return all(
            item is None or _value_matches_type(item, inner, query_coercible=query_coercible)
            for item in value
        )
    if t == 'array':
        return isinstance(value, list)
    if t == 'object':
        return isinstance(value, dict)
    if t == 'boolean':
        if isinstance(value, bool):
            return True
        if query_coercible and isinstance(value, str) and value.strip().lower() in ('true', 'false', '0', '1'):
            return True
        return False
    if t == 'integer':
        if isinstance(value, int) and not isinstance(value, bool):
            return True
        if query_coercible and isinstance(value, str) and bool(INT_STRING_RE.fullmatch(value.strip())):
            return True
        return False
    if t == 'number':
        if isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value):
            return True
        if query_coercible and isinstance(value, str) and bool(FLOAT_STRING_RE.fullmatch(value.strip())):
            return True
        return False
    if t == 'string':
        if isinstance(value, str):
            return True
        if query_coercible and isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value):
            return True
        return False
    return True


def _value_matches_type(value: Any, type_label: str, query_coercible: bool) -> bool:
    return any(_value_matches_single_type(value, branch, query_coercible) for branch in _split_union_types(type_label))


def _enum_matches(value: Any, allowed: list[Any], query_coercible: bool) -> bool:
    for candidate in allowed:
        if type(value) is bool or type(candidate) is bool:
            if type(value) is bool and type(candidate) is bool and value == candidate:
                return True
            continue
        if value == candidate:
            return True
        if query_coercible and isinstance(value, str) and isinstance(candidate, (int, float)) and not isinstance(candidate, bool):
            if str(candidate) == value.strip():
                return True
        if query_coercible and isinstance(candidate, str) and isinstance(value, (int, float)) and not isinstance(value, bool):
            if str(value) == candidate:
                return True
    return False


def _safe_val_repr(name: str, value: Any, secrets: list[str]) -> str:
    cleaned = redact(value, secrets, key=name)
    text = repr(cleaned)
    return text if len(text) <= 80 else text[:77] + '...'


def validate_request_parameters(
    endpoint_spec: dict[str, Any],
    spec: Mapping[str, Any],
    wire_body: Any,
    query_dict: Mapping[str, Any],
    secrets: list[str] | None = None,
) -> dict[str, Any] | None:
    """Validate request parameters locally against the endpoint shard before sending any paid request.

    Returns None when valid, or an actionable structured error dict with status='invalid_parameters'.
    """
    all_secrets = list(secrets or []) + secret_values({'query': dict(query_dict), 'body': wire_body})
    path = str(endpoint_spec.get('path') or spec.get('path', ''))
    body_mode = str(endpoint_spec.get('body_mode', 'none'))
    params = endpoint_spec.get('parameters') if isinstance(endpoint_spec.get('parameters'), list) else []
    body_present = 'body' in spec
    errors: list[str] = []
    missing_required: list[str] = []

    url_pairs = parse_qsl(urlsplit(str(spec.get('path', ''))).query, keep_blank_values=True)
    url_query: dict[str, Any] = {}
    for k, v in url_pairs:
        if k in url_query:
            existing = url_query[k]
            url_query[k] = existing + [v] if isinstance(existing, list) else [existing, v]
        else:
            url_query[k] = v

    # 1. Top-level body_mode shape checks
    if body_mode in ('none', 'object', 'query+object'):
        if not isinstance(wire_body, dict):
            errors.append(
                f"Endpoint {path} has body_mode='{body_mode}' and requires a JSON object body {{...}}, "
                f"got {_json_type_name(wire_body)}."
            )
        elif body_mode == 'none':
            for k, v in wire_body.items():
                if isinstance(v, dict):
                    errors.append(f"Parameter '{k}' for body_mode='none' cannot be a nested object; pass a scalar or flat array.")
                elif isinstance(v, list) and any(isinstance(item, (dict, list)) for item in v):
                    errors.append(f"Parameter '{k}' for body_mode='none' cannot contain nested objects or arrays.")
                elif isinstance(v, float) and not math.isfinite(v):
                    errors.append(f"Parameter '{k}' must be a finite number.")
    elif body_mode == 'array':
        if not body_present and query_dict:
            errors.append(
                f"Endpoint {path} has body_mode='array' and requires a top-level JSON array in 'body' (not 'query')."
            )
        elif not isinstance(wire_body, list):
            errors.append(
                f"Endpoint {path} has body_mode='array' and requires a top-level JSON array [...], "
                f"got {_json_type_name(wire_body)}."
            )
        else:
            body_param = next((p for p in params if isinstance(p, dict) and p.get('name') == '$body'), None)
            if body_param and body_param.get('required') and len(wire_body) == 0:
                missing_required.append('$body')
                errors.append(f"Endpoint {path} requires a non-empty JSON array in 'body'.")
            elif body_param and isinstance(body_param.get('type'), str):
                if not _value_matches_type(wire_body, body_param['type'], query_coercible=False):
                    errors.append(
                        f"Body for {path} must match type '{body_param['type']}', got {_json_type_name(wire_body)}."
                    )
    elif body_mode == 'string':
        if not body_present or not isinstance(wire_body, str):
            errors.append(
                f"Endpoint {path} has body_mode='string' and requires a top-level JSON string in 'body', "
                f"got {_json_type_name(wire_body)}."
            )
    elif body_mode == 'string?':
        if isinstance(wire_body, str) or wire_body is None or (isinstance(wire_body, dict) and len(wire_body) == 0):
            pass
        elif isinstance(wire_body, dict):
            keys_preview = sorted(str(k) for k in wire_body.keys())
            errors.append(
                f"Endpoint {path} has body_mode='string?' and expects a raw JSON string in 'body' "
                f"(or {{}} / null when omitted), not a non-empty JSON object with keys {keys_preview}."
            )
        else:
            errors.append(
                f"Endpoint {path} has body_mode='string?' and expects a raw JSON string in 'body' "
                f"(or {{}} / null when omitted), got {_json_type_name(wire_body)}."
            )

    # 2. Field-level required, type, and enum checks for object-shaped modes
    if body_mode in ('none', 'object', 'query+object') and isinstance(wire_body, dict):
        merged_query_and_body = {**url_query, **query_dict, **wire_body}
        for param in params:
            if not isinstance(param, dict):
                continue
            pname = param.get('name')
            if not isinstance(pname, str) or not pname or pname == '$body':
                continue
            location = str(param.get('in', 'body'))
            if body_mode == 'none' or (body_mode == 'query+object' and location == 'query'):
                scope = merged_query_and_body
                query_coercible = True
            else:
                scope = wire_body
                query_coercible = not body_present

            is_present = pname in scope and scope[pname] is not None
            if param.get('required') and not is_present:
                missing_required.append(pname)
                desc = param.get('desc_zh') or param.get('desc_en') or ''
                suffix = f' ({desc})' if desc else ''
                errors.append(f"Missing required parameter '{pname}'{suffix}.")
                continue

            if not is_present:
                continue

            value = scope[pname]
            ptype = str(param.get('type') or 'any')
            if not _value_matches_type(value, ptype, query_coercible=query_coercible):
                errors.append(
                    f"Parameter '{pname}' expects type '{ptype}', got {_json_type_name(value)} "
                    f"({_safe_val_repr(pname, value, all_secrets)})."
                )
                continue

            allowed = param.get('enum')
            if isinstance(allowed, list) and allowed:
                if not param.get('required') and value == '' and param.get('default') == '':
                    continue
                if ptype.startswith('array<') and isinstance(value, list):
                    invalid_items = [item for item in value if item is not None and not _enum_matches(item, allowed, query_coercible)]
                    if invalid_items:
                        errors.append(
                            f"Parameter '{pname}' contains invalid enum value(s); allowed values: {allowed!r}."
                        )
                elif not _enum_matches(value, allowed, query_coercible):
                    errors.append(
                        f"Parameter '{pname}' must be one of {allowed!r}, got {_safe_val_repr(pname, value, all_secrets)}."
                    )

    if not errors:
        return None

    required_parameters = [p['name'] for p in params if isinstance(p, dict) and p.get('required')]
    return {
        'status': 'invalid_parameters',
        'sent': False,
        'path': path,
        'method': 'POST',
        'body_mode': body_mode,
        'price_usd': endpoint_spec.get('price_usd'),
        'missing_required': missing_required,
        'errors': errors,
        'required_parameters': required_parameters,
        'parameters': params,
        'request_example': endpoint_spec.get('request_example', {}),
        'hint': (
            f"Fix the parameter issue(s) above before retrying. "
            f"Run tikin-find-endpoint --describe {path} for the full parameter table and POST JSON example."
        ),
        'user_notice': f"请求参数未通过本地预校验，未向 aihub-tikin 发送付费请求：{errors[0]}",
    }

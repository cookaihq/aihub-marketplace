"""Two-tier dynamic capability catalog client, cache, live pricing overlay, and pre-call validator."""
from __future__ import annotations

from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation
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
from urllib.parse import parse_qsl, urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

from catalog_contract import (
    CREATOR_SEARCH, PRICE_TYPE_NOTICE, RETIRED, SAFE_PLATFORM_RE, endpoint_error,
    shard_matches_index, valid_index, valid_price,
)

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
USER_AGENT = 'tikin-social/5.1.0'

BUNDLED_CATALOG_DIR = Path(__file__).resolve().parents[2] / 'tikin-endpoint-discovery' / 'references' / 'catalog'
INT_STRING_RE = re.compile(r'^-?[0-9]+$')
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


def _read_cached_index(cache_dir: Path, binding: dict[str, str]) -> tuple[dict[str, Any] | None, str | None, str | None]:
    meta = _read_json_file(cache_dir / 'index.meta.json')
    if not isinstance(meta, dict) or any(meta.get(k) != v for k, v in binding.items()):
        return None, None, None
    try:
        raw = (cache_dir / 'index.json').read_bytes()
        if len(raw) <= MAX_CATALOG_BYTES and _sha256_bytes(raw) == meta.get('sha256'):
            doc = json.loads(raw.decode('utf-8'))
            if valid_index(doc):
                return doc, meta['sha256'], _safe_etag(meta.get('etag'))
    except (OSError, ValueError, UnicodeDecodeError):
        pass
    return None, None, None


def _safe_etag(value: Any) -> str | None:
    return value if isinstance(value, str) and re.fullmatch(r'(?:W/)?"[!#-~]*"', value) else None


def _read_bundled_index() -> tuple[dict[str, Any], str]:
    idx_path = BUNDLED_CATALOG_DIR / 'index.json'
    raw = idx_path.read_bytes()
    doc = json.loads(raw.decode('utf-8'))
    if not valid_index(doc):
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
        if not valid_price(price):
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


def _read_cached_pricing(cache_dir: Path, binding: dict[str, str]) -> tuple[dict[str, dict[str, Any]] | None, str | None]:
    doc = _read_json_file(cache_dir / 'pricing.json')
    if (not isinstance(doc, dict) or any(doc.get(k) != v for k, v in binding.items())
            or not isinstance(doc.get('models'), dict)
            or any(not isinstance(model, dict) or not valid_price(model.get('price_usd'))
                   or not isinstance(model.get('enable_groups'), list) for model in doc['models'].values())):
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
    bundled_doc, bundled_sha = _read_bundled_index()
    index_url = f'{resolve_catalog_base_url()}/index.json'
    binding = {'bundle_sha256': bundled_sha, 'source_sha256': _sha256_bytes(index_url.encode())}
    cached_doc, cached_sha, cached_etag = _read_cached_index(cdir, binding)

    index_doc: dict[str, Any] | None = None
    index_sha = ''
    index_source = 'bundled_fallback'

    if online:
        status, resp_headers, raw, _err = fetch_conditional(
            index_url,
            etag=cached_etag if cached_doc is not None else None,
        )
        if status == 304 and cached_etag and cached_doc is not None and cached_sha is not None:
            index_doc = cached_doc
            index_sha = cached_sha
            index_source = 'live_304'
            new_etag = resp_headers.get('etag') or cached_etag
            _write_cache_json_atomic(
                cdir / 'index.meta.json',
                {**binding, 'etag': new_etag, 'sha256': cached_sha, 'fetched_at': _utc_now()},
            )
        elif status == 200 and raw:
            try:
                parsed = json.loads(raw.decode('utf-8'))
                if valid_index(parsed):
                    index_doc = parsed
                    index_sha = _sha256_bytes(raw)
                    index_source = 'live_200'
                    if write_cache_bytes_atomic(cdir / 'index.json', raw):
                        _write_cache_json_atomic(
                            cdir / 'index.meta.json',
                            {**binding, 'etag': resp_headers.get('etag'), 'sha256': index_sha, 'fetched_at': _utc_now()},
                        )
            except (ValueError, UnicodeDecodeError):
                pass

    if index_doc is None:
        if cached_doc is not None and cached_sha is not None:
            index_doc = cached_doc
            index_sha = cached_sha
            index_source = 'cache'
        else:
            index_doc, index_sha = bundled_doc, bundled_sha
            index_source = 'bundled_fallback'

    pricing_models: dict[str, dict[str, Any]] | None = None
    pricing_version: str | None = None
    pricing_source = 'catalog'

    # Only a catalog explicitly opting into live pricing can read or populate a price overlay.
    pricing_mode = index_doc['service']['pricing_mode']
    if fetch_pricing and pricing_mode == 'live':
        pricing_url = resolve_pricing_url(api_base_url=api_base_url, index_doc=index_doc)
        price_binding = {**binding, 'index_sha256': index_sha, 'pricing_url_sha256': _sha256_bytes(pricing_url.encode())}
        if online:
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
                            **price_binding,
                            'fetched_at': _utc_now(),
                            'pricing_version': pricing_version,
                            'group_ratio': group_ratio,
                            'models': pricing_models,
                        },
                    )
        if pricing_models is None:
            cached_pricing, cached_pver = _read_cached_pricing(cdir, price_binding)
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
        **binding,
        'pricing_mode': pricing_mode,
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


def _matching_shard(raw: bytes, platform: str, expected_sha: str, rows: dict[str, dict]) -> dict | None:
    if len(raw) > MAX_CATALOG_BYTES or _sha256_bytes(raw) != expected_sha:
        return None
    try:
        doc = json.loads(raw.decode('utf-8'))
    except (ValueError, UnicodeDecodeError):
        return None
    return doc if shard_matches_index(doc, platform, rows) else None


def load_platform_shard(
    platform: str,
    index_result: dict[str, Any],
    offline: bool = False,
    cache_dir: str | Path | None = None,
) -> tuple[dict[str, Any] | None, str, str | None]:
    """Use the same raw-byte and contract checks for remote, cached and bundled shards."""
    if not isinstance(platform, str) or not SAFE_PLATFORM_RE.fullmatch(platform):
        return None, 'unavailable', None
    plat_meta = index_result['platforms_by_id'].get(platform)
    if not plat_meta:
        return None, 'unavailable', None
    expected_sha = plat_meta['spec_sha256']
    spec_path = plat_meta['spec_path']
    rows = index_result['index_by_path']
    cdir = default_cache_dir(cache_dir if cache_dir is not None else index_result.get('cache_dir'))
    shard_path = cdir / spec_path
    meta_path = shard_path.with_suffix('.meta.json')

    def read_local(path: Path) -> dict | None:
        try:
            return _matching_shard(path.read_bytes(), platform, expected_sha, rows)
        except OSError:
            return None

    cached = read_local(shard_path)
    if index_result['online'] and not offline:
        url = f'{resolve_catalog_base_url()}/{spec_path}'
        binding = {'sha256': expected_sha, 'source_sha256': _sha256_bytes(url.encode())}
        meta = _read_json_file(meta_path)
        etag = None
        if cached and isinstance(meta, dict) and all(meta.get(k) == v for k, v in binding.items()):
            etag = _safe_etag(meta.get('etag'))
        status, headers, raw, _err = fetch_conditional(url, etag=etag)
        if status == 304 and cached and etag:
            return cached, 'live_304', expected_sha
        if status == 200 and raw:
            doc = _matching_shard(raw, platform, expected_sha, rows)
            if doc is not None:
                if write_cache_bytes_atomic(shard_path, raw):
                    _write_cache_json_atomic(meta_path, {**binding, 'etag': headers.get('etag'), 'fetched_at': _utc_now()})
                return doc, 'live_200', expected_sha

    if cached is not None:
        return cached, 'cache', expected_sha
    bundled = read_local(BUNDLED_CATALOG_DIR / spec_path)
    if bundled is not None:
        return bundled, 'bundled_fallback', expected_sha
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
            'pricing_mode': loaded['pricing_mode'],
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

    clean_terms = [t.strip().lower().replace('账号', '账户') for t in terms if t.strip()]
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
            )).lower().replace('账号', '账户')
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
            **({'migration_notice': PRICE_TYPE_NOTICE} if row['e'] == CREATOR_SEARCH else {}),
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
            'pricing_mode': loaded['pricing_mode'],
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


def _complete_http_url(value: Any) -> bool:
    if not isinstance(value, str) or any(ch.isspace() for ch in value):
        return False
    try:
        parts = urlsplit(value)
        # Accessing port checks its numeric form and range without contacting the host.
        return bool(parts.scheme in ('http', 'https') and parts.hostname and parts.port != 0)
    except ValueError:
        return False


def _valid_creator_filters(value: Any) -> bool:
    """Xingtu expects serialized filters, including an already serialized field_value."""
    if not isinstance(value, str):
        return False
    try:
        filters = json.loads(value)
    except (ValueError, RecursionError):
        return False
    return isinstance(filters, list) and all(
        isinstance(item, dict) and all(isinstance(item.get(key), str) and item[key].strip()
                                       for key in ('field_name', 'field_value'))
        for item in filters
    )


def _request_parameters(endpoint_spec: dict[str, Any]) -> list[dict[str, Any]]:
    """Add documented ID separators without changing the signed platform shard."""
    params = endpoint_spec.get('parameters')
    if not isinstance(params, list):
        return []
    path = endpoint_spec.get('path')
    if path == '/api/v1/douyin/web/fetch_multi_video_play_count':
        for i, field in enumerate(params):
            if (isinstance(field, dict) and field.get('name') == 'aweme_ids' and field.get('type') == 'string'
                    and field.get('maxCsvItems') == 20 and 'pattern' not in field
                    and '用英文逗号分隔' in str(field.get('desc_zh', ''))):
                rule = {**field, 'constraints_source': 'catalog_description',
                        'pattern': r'^[^,\s，、;；|｜]+(?:\s*,\s*[^,\s，、;；|｜]+)*$'}
                return [*params[:i], rule, *params[i + 1:]]
        return params
    if path != '/api/v1/tiktok/web/fetch_batch_check_live_alive':
        return params
    for i, field in enumerate(params):
        if (isinstance(field, dict) and field.get('name') == 'room_ids'
                and field.get('type') == 'string' and 'maxCsvItems' not in field
                and field.get('desc_en') == 'Live room ID list separated by commas, up to 50 IDs'
                and field.get('desc_zh') == '直播间ID列表，用英文逗号分隔，最多支持50个'):
            rule = {**field, 'maxCsvItems': 50, 'constraints_source': 'catalog_description'}
            rule.setdefault('pattern', r'^[^\s，、;；|｜]+$')
            return [*params[:i], rule, *params[i + 1:]]
    return params


def _request_constraints(endpoint_spec: dict[str, Any]) -> dict:
    """Honor the two locator rules documented only in the published endpoint notes."""
    rules = endpoint_spec.get('constraints', {})
    locators = {
        CAPTION_CREATE: ['video_id', 'video_url'],
        '/api/v1/weibo/web_v2/fetch_user_info': ['uid', 'custom'],
    }.get(endpoint_spec.get('path'))
    if locators and not rules and set(locators).issubset(p['name'] for p in endpoint_spec.get('parameters', [])):
        return {'any_of': [locators]}
    return rules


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

    if path in RETIRED or path not in loaded['index_by_path']:
        return {
            'error': 'operation_not_in_catalog',
            'path': path,
            'hint': endpoint_error(path, False)[1],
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
            'error': 'catalog_mismatch',
            'path': path,
            'platform': platform,
            'hint': endpoint_error(path, True)[1],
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
    params = _request_parameters(endpoint_spec)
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
            'pricing_mode': loaded['pricing_mode'],
            'pricing_version': loaded['pricing_version'],
        },
    }
    if constraints := _request_constraints(endpoint_spec):
        result['constraints'] = constraints
        if not endpoint_spec.get('constraints'):
            result['constraints_source'] = 'catalog_notes'
    if path == CREATOR_SEARCH:
        result['migration_notice'] = PRICE_TYPE_NOTICE
    example = result['request_file_example']
    invalid = validate_request_parameters(endpoint_spec, example, example['body'], {})
    if invalid:
        result['example_warnings'] = invalid['errors']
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


def is_catalog_only_batch(spec: dict[str, Any]) -> bool:
    """An online list operation may appear before its client-side recovery rules ship."""
    return (spec['path'] not in _offline_index_by_path()
            and any(p.get('maxCsvItems') or p.get('maxItems') for p in spec['parameters']))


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

    if platform and canonical_path in loaded['index_by_path'] and canonical_path not in RETIRED:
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
        'bundle_sha256': loaded['bundle_sha256'],
        'source_sha256': loaded['source_sha256'],
        'pricing_mode': loaded['pricing_mode'],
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

    return {
        'snapshot': snapshot,
        'endpoint_spec': endpoint_spec,
        'catalog_source': loaded['index_source'],
        'shard_source': shard_source,
        'endpoint_price': endpoint_price,
        'price_source': price_source,
        'online_enabled': online_enabled,
        'online': loaded['online'],
        'index_by_path': loaded['index_by_path'],
    }


def resolve_from_task_snapshot(
    canonical_path: str,
    snapshot: dict[str, Any],
    cache_dir: str | Path | None = None,
    api_base_url: str | None = None,
) -> dict[str, Any]:
    """Read the current local contract. A record is evidence, never an endpoint allowlist."""
    current = prepare_task_catalog(canonical_path, api_base_url=api_base_url, offline=True, cache_dir=cache_dir)
    verified = current['snapshot']
    if all(verified[k] == snapshot.get(k) for k in ('bundle_sha256', 'index_sha256', 'source_sha256')):
        if current['endpoint_spec'] is not None:
            # Only reuse a snapshot entry when it agrees with the verified local bytes.
            saved = snapshot.get('endpoints')
            if isinstance(saved, dict) and saved.get(canonical_path) == current['endpoint_spec']:
                current['endpoint_spec'] = saved[canonical_path]
                current['catalog_source'] = 'task_snapshot'
                current['shard_source'] = 'task_snapshot'
            return current
    # An upgrade, evicted shard or change of origin needs fresh validation before resuming.
    if should_refresh_online(api_base_url=api_base_url):
        return prepare_task_catalog(canonical_path, api_base_url=api_base_url, cache_dir=cache_dir)
    return current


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
            _value_matches_type(item, inner, query_coercible=query_coercible)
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
        if query_coercible and isinstance(value, str) and bool(INT_STRING_RE.fullmatch(value)):
            return True
        return False
    if t == 'number':
        if type(value) is int or (type(value) is float and math.isfinite(value)):
            return True
        if query_coercible and isinstance(value, str) and bool(FLOAT_STRING_RE.fullmatch(value.strip())):
            return True
        return False
    if t == 'string':
        if isinstance(value, str):
            return True
        if query_coercible and (type(value) is int or (type(value) is float and math.isfinite(value))):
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


def _supplied(value: Any) -> bool:
    if isinstance(value, str):
        return bool(value.strip())
    if isinstance(value, (list, dict)):
        return bool(value)
    return value is not None


def _validate_value(
    name: str, value: Any, rule: dict[str, Any], coercible: bool, errors: list[str],
) -> None:
    """Check the submitted shape without modifying user data or echoing field values."""
    label = f"Parameter '{name}'"
    ptype = rule.get('type', 'any')
    if not _value_matches_type(value, ptype, coercible):
        errors.append(f"{label} expects type '{ptype}', got {_json_type_name(value)}.")
        return
    allowed = rule.get('enum')
    if allowed and not (value == '' and not rule.get('required') and rule.get('default') == ''):
        values = value if isinstance(value, list) else [value]
        if any(not _enum_matches(item, allowed, coercible) for item in values):
            errors.append(f'{label} must be one of {allowed!r}.')

    if coercible and isinstance(value, str) and ptype in ('integer', 'number'):
        try:
            value = int(value) if ptype == 'integer' else float(value)
        except (ValueError, OverflowError):
            errors.append(f'{label} must be a valid {ptype}.')
            return
    elif coercible and ptype == 'string' and type(value) in (int, float):
        value = str(value)

    if type(value) in (int, float):
        if isinstance(value, float) and not math.isfinite(value):
            errors.append(f'{label} must be finite.')
        for key, op, invalid in (
            ('minimum', '>=', value < rule.get('minimum', value)),
            ('maximum', '<=', value > rule.get('maximum', value)),
            ('exclusiveMinimum', '>', 'exclusiveMinimum' in rule and value <= rule['exclusiveMinimum']),
            ('exclusiveMaximum', '<', 'exclusiveMaximum' in rule and value >= rule['exclusiveMaximum']),
        ):
            if invalid:
                errors.append(f'{label} must be {op} {rule[key]}.')
    if isinstance(value, (list, str)):
        suffix = 'Items' if isinstance(value, list) else 'Length'
        low, high = rule.get('min' + suffix), rule.get('max' + suffix)
        if low is not None and len(value) < low:
            errors.append(f'{label} requires min{suffix}={low}.')
        if high is not None and len(value) > high:
            errors.append(f'{label} exceeds max{suffix}={high}.')
            return
    if isinstance(value, str):
        if 'pattern' in rule:
            # The JSON catalog uses ECMA-262 anchors. A trailing newline
            # cannot be skipped by a final $ as it can with Python re.search.
            pattern = rule['pattern']
            match = re.fullmatch if pattern.startswith('^') and pattern.endswith('$') else re.search
            if not match(pattern, value):
                if rule.get('constraints_source') == 'catalog_description' and name in ('room_ids', 'aweme_ids'):
                    errors.append(f'{label} requires ASCII commas between IDs and no whitespace inside an ID.')
                else:
                    errors.append(f'{label} does not match the required pattern.')
        if 'maxCsvItems' in rule:
            parts = value.split(',')
            if len(parts) > rule['maxCsvItems'] or any(not item.strip() for item in parts):
                errors.append(f"{label} needs 1–{rule['maxCsvItems']} non-empty comma-separated values.")
    if isinstance(value, list) and 'items' in rule:
        note_types = {}
        for i, item in enumerate(value):
            if item is None or (isinstance(item, str) and not item.strip()):
                errors.append(f"{label} item [{i}] cannot be empty.")
            else:
                _validate_value(f'{name}[{i}]', item, rule['items'], coercible, errors)
                if rule.get('consistentNoteTypes') and isinstance(item, dict) and isinstance(item.get('note_id'), str):
                    ident = item['note_id'].strip()
                    default = rule['items']['properties']['type'].get('default', 'normal')
                    kind = item.get('type', default)
                    if note_types.setdefault(ident, kind) != kind:
                        errors.append(f"{label} item [{i}] must use the same type for a repeated note_id.")
    if isinstance(value, dict):
        for key, nested in rule.get('properties', {}).items():
            item = value.get(key)
            if nested.get('required') and not _supplied(item):
                errors.append(f"Missing required parameter '{name}.{key}'.")
            elif key in value:
                _validate_value(f'{name}.{key}', item, nested, False, errors)


def _validate_relations(values: Mapping[str, Any], constraints: dict, errors: list[str]) -> None:
    for lower, upper in constraints.get('ordered_pairs', []):
        if _supplied(values.get(lower)) and _supplied(values.get(upper)):
            try:
                if Decimal(str(values[lower])) > Decimal(str(values[upper])):
                    errors.append(f"Parameter '{upper}' must be >= '{lower}'.")
            except (InvalidOperation, ValueError):
                errors.append(f"Parameters '{lower}' and '{upper}' must be numbers.")
    for rule, qualifier in [('any_of', 'at least one'), ('exactly_one', 'exactly one')]:
        for group in constraints.get(rule, []):
            count = sum(_supplied(values.get(name)) for name in group)
            if count == 0 or (rule == 'exactly_one' and count != 1):
                errors.append(f"Provide {qualifier} non-empty parameter from {', '.join(group)}.")
    for name, required in constraints.get('requires', {}).items():
        if _supplied(values.get(name)):
            for key in required:
                if not _supplied(values.get(key)):
                    errors.append(f"Parameter '{name}' requires '{key}'.")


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
    path = str(endpoint_spec.get('path') or spec.get('path', ''))
    body_mode = str(endpoint_spec.get('body_mode', 'none'))
    params = _request_parameters(endpoint_spec)
    body_present = 'body' in spec
    constraints = _request_constraints(endpoint_spec)
    errors: list[str] = []
    missing_required: list[str] = []

    url_pairs = parse_qsl(urlsplit(str(spec.get('path', ''))).query, keep_blank_values=True)
    # Only an explicit body keeps query on the URL. Match the actual wire encoding,
    # including repeated keys and empty lists omitted by urlencode.
    if body_present and query_dict:
        for value in query_dict.values():
            items = value if isinstance(value, list) else [value]
            if any(v is None or isinstance(v, (dict, list)) or
                   (isinstance(v, float) and not math.isfinite(v)) for v in items):
                errors.append("URL query values must be non-null scalars or flat arrays of non-null scalars.")
                break
        else:
            url_pairs.extend(parse_qsl(urlencode(query_dict, doseq=True), keep_blank_values=True))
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
            elif body_param:
                _validate_value('$body', wire_body, body_param, False, errors)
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

    if body_mode in ('string', 'string?') and isinstance(wire_body, str):
        body_param = next((p for p in params if p.get('name') == '$body'), None)
        if body_param:
            _validate_value('$body', wire_body, body_param, False, errors)

    # Validate the values that reach the service, including query+object endpoints.
    if body_mode in ('none', 'object', 'query+object') and isinstance(wire_body, dict):
        # A null JSON member is skipped by the gateway and must not shadow a URL value.
        sources = (url_query, wire_body)
        merged_query_and_body = {k: v for source in sources for k, v in source.items() if v is not None}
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
                slots = [source[pname] for source in sources if source.get(pname) is not None]
                if str(param.get('type', '')).startswith('array'):
                    if pname in url_query:
                        scope[pname] = [v for slot in slots for v in (slot if isinstance(slot, list) else [slot])]
                elif len(slots) > 1 or isinstance(url_query.get(pname), list):
                    errors.append(f"Supply parameter '{pname}' only once across URL, query and body.")
                    continue
            else:
                scope = wire_body
                # A legacy query becomes a JSON object. Array members retain
                # their JSON types even if the top-level body was implicit.
                query_coercible = not body_present and not isinstance(scope.get(pname), list)

            is_present = pname in scope and scope[pname] is not None
            if param.get('required') and not _supplied(scope.get(pname)):
                missing_required.append(pname)
                desc = param.get('desc_zh') or param.get('desc_en') or ''
                suffix = f' ({desc})' if desc else ''
                errors.append(f"Missing required parameter '{pname}'{suffix}.")
                continue

            if not is_present:
                continue

            # A JSON number passes through a JavaScript Number before it
            # becomes a query value. URL parameters already retain the digits.
            raw = wire_body.get(pname)
            if (body_mode == 'none' and type(raw) in (int, float)
                    and (param.get('type') == 'integer' or re.search(r'(?:^id$|_ids?$|Ids?$)', pname))
                    and (not -(2**53 - 1) <= raw <= 2**53 - 1 or (type(raw) is float and not raw.is_integer()))):
                errors.append(f"Parameter '{pname}' requires a safe integer or an exact decimal string.")
                continue
            if (pname == 'url' and scope[pname] != '' and (path, param.get('desc_en')) in {
                ('/api/v1/linkedin/web_v2/get_user_profile', 'Full profile URL'),
                ('/api/v1/instagram/v1/fetch_media_id_by_url', 'Post URL'),
                ('/api/v1/threads/web/fetch_post_detail_v4', 'Full post URL'),
            }):
                if not _complete_http_url(scope[pname]):
                    errors.append("Parameter 'url' requires a complete URL with http:// or https://.")
                    continue
            if (path == CREATOR_SEARCH and pname == 'extra_filter' and param.get('type') == 'string'
                    and not _valid_creator_filters(scope[pname])):
                errors.append("Parameter 'extra_filter' requires a JSON array string. Each entry must contain "
                              "non-empty field_name and field_value strings.")
                continue
            _validate_value(pname, scope[pname], param, query_coercible, errors)

        values = wire_body if body_mode == 'object' else merged_query_and_body
        _validate_relations(values, constraints, errors)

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
        'constraints': constraints,
        **({'migration_notice': PRICE_TYPE_NOTICE} if path == CREATOR_SEARCH else {}),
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

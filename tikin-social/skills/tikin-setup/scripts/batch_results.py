"""Match a batch to stable identifiers without reissuing requests or exposing private links."""
from __future__ import annotations

from dataclasses import dataclass
import hashlib
import json
from pathlib import Path
from urllib.parse import urlsplit

PLAY_COUNTS = '/api/v1/douyin/web/fetch_multi_video_play_count'
PLAY_SINGLE = '/api/v1/douyin/web/fetch_video_play_count'
POSTS = '/api/v1/reddit/app/fetch_generated_posts'
COMMENTS = '/api/v1/reddit/app/fetch_generated_comments'
INPUTS = {PLAY_COUNTS: 'aweme_ids', POSTS: 'post_ids', COMMENTS: 'comment_ids'}


def _id(value) -> str:
    return str(value).strip() if type(value) in (str, int) else ''


@dataclass
class Batch:
    path: str
    key: str
    positions: dict[str, int]
    duplicates: list[dict]

    def summary(self) -> dict:
        return {'input_count': len(self.positions) + len(self.duplicates),
                'unique_count': len(self.positions), 'duplicates': self.duplicates,
                'unit': 'request', 'auto_replay': False}


def prepare(path: str, values: dict) -> Batch | None:
    """Called only after validation, on the actual non-null parameters being submitted."""
    field = INPUTS.get(path)
    if not field:
        return None
    positions, duplicates = {}, []
    for index, entry in enumerate(str(values[field]).split(',')):
        ident = _id(entry)
        if ident in positions:
            duplicates.append({'index': index, 'first_index': positions[ident]})
        else:
            positions[ident] = index
    # Only these two fields change the content of the Reddit cards. A URL query
    # serializes bools as strings, and omitting a default has the same meaning.
    options = {}
    if path in (POSTS, COMMENTS):
        language = str(values.get('language') or 'en-US').lower()
        if language != 'en-us':
            options['language'] = language
        if str(values.get('need_format', False)).strip().lower() in ('true', '1'):
            options['need_format'] = True
    identity = [path, sorted(positions), options]
    key = hashlib.sha256(json.dumps(identity, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
    return Batch(path, key, positions, duplicates)


def _legacy_batch(path: str, evidence: dict) -> Batch | None:
    """Reconstruct only evidence that still has its original types and values."""
    request = evidence.get('request')
    if not isinstance(request, dict):
        return None
    query, body = request.get('query', {}), request.get('body')
    values = {}
    if not isinstance(query, dict) or (body is not None and not isinstance(body, dict)):
        return None
    field = INPUTS[path]
    for key in (field, 'language', 'need_format'):
        if key not in query:
            continue
        items = query[key]
        if not isinstance(items, list):
            return None
        if len(items) == 1:
            values[key] = items[0]
        else:
            return None
    if body:
        values.update({k: v for k, v in body.items() if v is not None})
    raw = values.get(field)
    if not raw or any(mark in str(values) for mark in ('[REDACTED', '%5BREDACTED', '[OMITTED')):
        return None
    if not isinstance(raw, (str, int)):
        return None
    return prepare(path, values)


def preserve_interrupted_batch(state: dict) -> None:
    """Keep the old operation identity before a subsequent call replaces the snapshot.

    5.0 can record the operation and a fingerprint without the input. If it stopped
    then, there is no ordered input to recover and no safe way to rule out a
    reordered duplicate. Retain the restriction only for that operation.
    """
    if 'batch_requests' in state or 'interrupted_batch_paths' in state:
        return
    if state.get('status') != 'in_flight' and not (state.get('pending_writes') or state.get('pending_write')):
        return
    transmissions = state.get('pending_transmissions') or {}
    if transmissions:
        operations = set(transmissions.values())
    else:
        operations = set((state.get('catalog_snapshot') or {}).get('endpoints') or {})
    if paths := sorted(INPUTS.keys() & operations):
        state['interrupted_batch_paths'] = paths


def already_requested(batch: Batch, state: dict, fingerprint: str) -> bool:
    """5.0 records can already contain these operations through the live catalog."""
    if batch.key in state.get('batch_requests', {}) or batch.path in state.get('interrupted_batch_paths', []):
        return True
    # Also cover an interrupted save from an older client with no indexed batch.
    if fingerprint in state.get('pending_writes', [state.get('pending_write')]):
        return True
    if state.get('status') == 'in_flight' and fingerprint in state.get('retry_attempts', {}):
        return True
    if any(Path(item['path']).name == f'response-{fingerprint[:16]}.json'
           for item in state.get('outputs', []) if isinstance(item, dict) and isinstance(item.get('path'), str)):
        return True
    for item in state.get('exchanges', []):
        if 'batch' in item:
            continue  # The indexed key also covers a crash after reserving a new batch.
        url = item.get('wire_url') or item.get('url') or ''
        if not urlsplit(url).path.endswith(batch.path):
            continue
        basis = (item.get('billing') or {}).get('basis')
        status = (item.get('response') or {}).get('http_status')
        if basis == 'not_sent' or (basis in ('rejected', 'uncharged') and isinstance(status, int) and status >= 400):
            continue
        # 5.0 can record a rejected operation inside an HTTP 200 envelope.
        # A free success or a failed lookup without a charge decision still counts.
        if (basis == 'uncharged' and isinstance(status, int) and 200 <= status < 300
                and item.get('failure_kind') and not item.get('error_type')):
            continue
        previous = _legacy_batch(batch.path, item)
        if previous is None or previous.key == batch.key:
            return True
    return False


def estimate(request: Batch, price, index: dict) -> dict:
    """Compare list prices only for operations with the same data requirement."""
    result = {**request.summary(), 'estimated_usd': price}
    if request.path == PLAY_COUNTS:
        unit = index.get(PLAY_SINGLE, {}).get('c')
        if unit is not None and price is not None:
            amount = round(unit * len(request.positions), 10)
            result['single_requests'] = {'path': PLAY_SINGLE, 'calls': len(request.positions),
                                         'estimated_usd': amount, 'cheaper': amount < price}
    return result


def _payload(path: str, response):
    """Accept the gateway envelope and the direct endpoint payload."""
    names = {PLAY_COUNTS: ('videos',), POSTS: ('posts', 'items'), COMMENTS: ('comments', 'items')}[path]
    for _ in range(4):
        if path in (POSTS, COMMENTS) and isinstance(response, list):
            return {'items': response}
        if not isinstance(response, dict) or _failed(response):
            break
        if any(key in response for key in names):
            return response
        response = response.get('data')
    return {}


def _failed(row: dict) -> bool:
    code = row.get('code')
    return (row.get('success') is False or bool(row.get('error')) or row.get('status') in ('failed', 'error')
            or code is False or (code is not True and code not in (None, 0, '0', 200, '200', 'ok', 'success')))


def _counts_agree(request: Batch, data: dict) -> bool:
    """Never declare success when a service summary contradicts its detailed rows."""
    if request.path != PLAY_COUNTS:
        return True
    rows = data.get('videos', [])
    if not isinstance(rows, list):
        return False
    counts = {name: sum(isinstance(row, dict) and row.get('success') is flag for row in rows)
              for name, flag in [('success_count', True), ('failed_count', False)]}
    if any(name in data and (type(data[name]) is not int or data[name] != n) for name, n in counts.items()):
        return False
    if 'total' in data:
        unique = len(request.positions)
        if type(data['total']) is not int or data['total'] not in (unique, unique + len(request.duplicates)):
            return False
        if sum(data.get(name, 0) for name in counts) > data['total']:
            return False
    return True


def _row_status(path, row):
    if not isinstance(row, dict) or not row:
        return 'unresolved'
    if _failed(row):
        return 'failed'
    if path == PLAY_COUNTS:
        if row.get('success') is not True:
            return 'unresolved'
        if row.get('is_available') is False:
            return 'unavailable'
        if row.get('is_available') is not True or type(row.get('play_count')) is not int or row['play_count'] < 0:
            return 'unresolved'
    return 'success'


def reconcile(request: Batch, response) -> dict:
    """Return zero-based input positions. Unknown rows never imply a positional match."""
    path = request.path
    data = _payload(path, response)
    inconsistent = not _counts_agree(request, data)
    if inconsistent:
        data = {}
    outcomes: dict[str, str] = {}
    observations: dict[str, object] = {}
    unmatched = 0
    name = {PLAY_COUNTS: 'videos', POSTS: 'posts', COMMENTS: 'comments'}[path]
    rows = data.get(name, data.get('items'))
    recognized = isinstance(rows, list)
    if recognized:
        key = 'aweme_id' if path == PLAY_COUNTS else 'id'
        for row in rows:
            ident = _id(row.get(key)) if isinstance(row, dict) else ''
            if not ident or ident not in request.positions:
                unmatched += 1
                continue
            status = _row_status(path, row)
            if status == 'success':
                # A repeated ID may have contradictory data even when both rows say success.
                value = row['play_count'] if path == PLAY_COUNTS else row
                if observations.setdefault(ident, value) != value:
                    status = 'unresolved'
            if ident in outcomes and outcomes[ident] != status:
                status = 'unresolved'
            outcomes[ident] = status

    groups = {f'{state}_indices': [] for state in ('success', 'failed', 'missing', 'unavailable', 'unresolved')}
    for ident, index in request.positions.items():
        absent = 'missing' if recognized else 'unresolved'
        groups[outcomes.get(ident, absent) + '_indices'].append(index)
    success = len(groups['success_indices'])
    if success == len(request.positions) and not unmatched:
        status = 'complete'
    elif success or groups['unavailable_indices']:
        status = 'partial'
    elif len(groups['failed_indices']) == len(request.positions) and not unmatched:
        status = 'failed'
    else:
        status = 'unresolved'
    return {**request.summary(), 'status': status, **groups, 'unmatched_results': unmatched,
            **({'inconsistent_response': True} if inconsistent else {})}

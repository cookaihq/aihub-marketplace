"""Validate public catalog metadata before using it for pricing or request admission."""
from __future__ import annotations

import sys
import re
from typing import Any

SAFE_PLATFORM_RE = re.compile(r'[a-z0-9_]{1,40}')
BODY_MODES = ('none', 'object', 'query+object', 'array', 'string', 'string?')

# Guidance only. Never translate paths, values or pagination tokens automatically.
RETIRED = {
    '/api/v1/douyin/xingtu/search_kol_v1': (
        '高级搜索 /api/v1/douyin/xingtu/search_kol_v2 暂未通过可用性验证。'
        '基础达人搜索可评估 /api/v1/douyin/xingtu_v2/search_creator，请先核对筛选条件和返回字段。'
    ),
    '/api/v1/douyin/xingtu_v2/get_author_daily_link': None,
    '/api/v1/douyin/xingtu_v2/get_author_daily_link_score': None,
    '/api/v1/douyin/xingtu_v2/get_author_touch_distribution': None,
    '/api/v1/douyin/xingtu_v2/get_excellent_case_category_list': None,
    '/api/v1/instagram/v1/fetch_comment_replies': (
        '优先评估 /api/v1/instagram/v2/fetch_comment_replies（code_or_url、comment_id、pagination_token，'
        '$0.002/次）。V3 /api/v1/instagram/v3/get_comment_replies 使用 media_id、comment_id、min_id，$0.008/次。'
    ),
    '/api/v1/instagram/v1/fetch_post_comments_v2': '请核对 /api/v1/instagram/v2/fetch_post_comments 的参数及翻页方式。',
    '/api/v1/instagram/v1/fetch_section_posts': None,
    '/api/v1/instagram/v1/fetch_user_about_info': '请改查 /api/v1/instagram/v2/fetch_user_about_info，username 和 user_id 仅选一项。',
    '/api/v1/tiktok/web/fetch_general_search': '请核对 /api/v1/tiktok/app/v3/fetch_general_search_result 的分页参数。',
    '/api/v1/tiktok/web/fetch_search_user': '请核对 /api/v1/tiktok/app/v3/fetch_user_search_result 的分页参数。',
    '/api/v1/tiktok/web/fetch_search_video': '请核对 /api/v1/tiktok/app/v3/fetch_video_search_result 的分页参数。',
}
CREATOR_SEARCH = '/api/v1/douyin/xingtu_v2/search_creator'
PRICE_TYPE_NOTICE = (
    'price_type 按视频类型筛选。2 表示植入视频，不再表示 21～60 秒，71 表示定制视频。'
    '原时长选项 1、2、3 已取消，请确认新语义后重新构造请求。'
)


def endpoint_error(path: str, indexed: bool) -> tuple[str, str]:
    if path in RETIRED:
        return 'retired_endpoint', '接口已下线，未自动转发。' + (RETIRED[path] or '暂无明确等价接口。')
    if indexed:
        return 'catalog_mismatch', '目录索引与参数分片无法匹配，请联网刷新目录或核对安装包后重试。'
    return 'unknown_endpoint', 'Run tikin-find-endpoint to search supported /api/v1/... endpoints.'


def valid_price(price: Any) -> bool:
    return type(price) in (int, float) and 0 <= price <= sys.float_info.max


def valid_index(doc: Any) -> bool:
    if (not isinstance(doc, dict) or doc.get('schema_version') != '2.0.0'
            or not isinstance(doc.get('service'), dict)
            or doc['service'].get('pricing_mode') not in ('static', 'live')
            or not isinstance(doc.get('platforms'), list) or not doc['platforms']
            or not isinstance(doc.get('endpoints'), list) or not doc['endpoints']):
        return False
    counts = {}
    for platform in doc['platforms']:
        if not isinstance(platform, dict):
            return False
        pid = platform.get('id')
        if (not isinstance(pid, str) or not SAFE_PLATFORM_RE.fullmatch(pid) or pid in counts
                or platform.get('spec_path') != f'platforms/{pid}.json'
                or not isinstance(platform.get('spec_sha256'), str)
                or not re.fullmatch('[0-9a-f]{64}', platform['spec_sha256'])
                or type(platform.get('endpoint_count')) is not int):
            return False
        counts[pid] = platform['endpoint_count']
    seen = set()
    for row in doc['endpoints']:
        if not isinstance(row, dict):
            return False
        path, pid = row.get('e'), row.get('p')
        if (not isinstance(pid, str) or pid not in counts
                or not isinstance(path, str) or not path.startswith(f'/api/v1/{pid}/')
                or not re.fullmatch(r'/api/v1/[\w-]+(?:/[\w.-]+)+', path) or path in seen or path in RETIRED
                or row.get('id') != path.removeprefix('/api/v1/') or row.get('m') != 'POST'
                or row.get('bm') not in BODY_MODES or not valid_price(row.get('c'))
                or type(row.get('se')) is not bool or type(row.get('pc')) is not int
                or not isinstance(row.get('req'), list)):
            return False
        seen.add(path)
        counts[pid] -= 1
    return not any(counts.values())


def _valid_field(field: Any) -> bool:
    if not isinstance(field, dict) or not isinstance(field.get('type'), str):
        return False
    if 'required' in field and type(field['required']) is not bool:
        return False
    for key in ('minLength', 'maxLength', 'minItems', 'maxItems', 'maxCsvItems'):
        if key in field and (type(field[key]) is not int or field[key] < 0):
            return False
    for key in ('minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum'):
        if key in field and (type(field[key]) not in (int, float) or not valid_price(abs(field[key]))):
            return False
    if 'maximumDecimal' in field:
        # The decimal spelling is authoritative for clients with limited JSON
        # precision. Python must see the same exact integer in the raw shard.
        limit = field['maximumDecimal']
        if (field['type'] != 'integer' or not isinstance(limit, str)
                or not re.fullmatch(r'-?(?:0|[1-9][0-9]*)', limit)
                or type(field.get('maximum')) is not int or str(field['maximum']) != limit):
            return False
    if 'enum' in field and not isinstance(field['enum'], list):
        return False
    if 'pattern' in field:
        try:
            re.compile(field['pattern'])
        except (TypeError, re.error, OverflowError):
            return False
    if 'items' in field and not _valid_field(field['items']):
        return False
    if 'consistentNoteTypes' in field:
        if type(field['consistentNoteTypes']) is not bool:
            return False
        if field['consistentNoteTypes']:
            item = field.get('items', {})
            rules = item.get('properties', {})
            if (field['type'] != 'array<object>' or item.get('type') != 'object'
                    or rules.get('note_id', {}).get('type') != 'string'
                    or not rules.get('note_id', {}).get('required')
                    or rules.get('type', {}).get('type') != 'string'):
                return False
    properties = field.get('properties', {})
    return isinstance(properties, dict) and all(_valid_field(value) for value in properties.values())


def _valid_constraints(rules: Any, types: dict[str, str]) -> bool:
    if not isinstance(rules, dict) or rules.keys() - {'any_of', 'exactly_one', 'requires', 'ordered_pairs'}:
        return False

    def group_ok(group):
        return (isinstance(group, list) and bool(group)
                and all(isinstance(key, str) and key in types for key in group)
                and len(set(group)) == len(group))

    for key in ('any_of', 'exactly_one'):
        groups = rules.get(key, [])
        if not isinstance(groups, list) or not all(group_ok(group) for group in groups):
            return False
    pairs = rules.get('ordered_pairs', [])
    if not isinstance(pairs, list) or any(
            not group_ok(pair) or len(pair) != 2 or any(types[k] not in ('integer', 'number') for k in pair)
            for pair in pairs):
        return False
    requires = rules.get('requires', {})
    return isinstance(requires, dict) and all(k in types and group_ok(v) for k, v in requires.items())


def shard_matches_index(shard: Any, platform: str, rows: dict[str, dict]) -> bool:
    if (not isinstance(shard, dict) or shard.get('schema_version') != '2.0.0'
            or not isinstance(shard.get('platform'), dict) or shard['platform'].get('id') != platform
            or not isinstance(shard.get('endpoints'), dict)):
        return False
    specs = shard['endpoints']
    if specs.keys() != {path for path, row in rows.items() if row['p'] == platform}:
        return False
    for path, spec in specs.items():
        row = rows[path]
        if not isinstance(spec, dict) or not isinstance(spec.get('parameters'), list):
            return False
        params = spec['parameters']
        if (any(not _valid_field(p) or not isinstance(p.get('name'), str) or not p['name'] for p in params)
                or len({p['name'] for p in params}) != len(params)
                or not _valid_constraints(spec.get('constraints', {}), {p['name']: p['type'] for p in params})
                or spec.get('path') != path or spec.get('platform') != platform or spec.get('id') != row['id']
                or spec.get('method') != row['m'] or spec.get('body_mode') != row['bm']
                or not valid_price(spec.get('price_usd')) or spec['price_usd'] != row['c']
                or spec.get('side_effects') is not row['se'] or len(params) != row['pc']
                or [p['name'] for p in params if p.get('required')] != row['req']
                or spec.get('query_keys') != row.get('qk') or spec.get('workflow') != row.get('wf')):
            return False
    return True

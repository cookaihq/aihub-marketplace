"""Dynamic two-tier catalog, ETag/304 cache, live pricing overlay, lazy shards,
task snapshot reuse, pre-call parameter validation, and offline fallback tests.

All tests run strictly against controlled local loopback ThreadingHTTPServer peers
and isolated temporary cache directories (zero external network traffic).
"""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import hashlib
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import threading
import unittest

ROOT = Path(__file__).resolve().parents[1]
SETUP_SCRIPT = ROOT / 'skills/tikin-setup/scripts/tikin-config'
DISCOVERY_SCRIPT = ROOT / 'skills/tikin-endpoint-discovery/scripts/tikin-find-endpoint'
BUNDLED_CATALOG = ROOT / 'skills/tikin-endpoint-discovery/references/catalog'
BUNDLED_INDEX_BYTES = (BUNDLED_CATALOG / 'index.json').read_bytes()
BUNDLED_INDEX_DOC = json.loads(BUNDLED_INDEX_BYTES.decode('utf-8'))


def _free_dead_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(('127.0.0.1', 0))
        return sock.getsockname()[1]


class DynamicCatalogPeer:
    """Controllable loopback server hosting /catalog/*, /api/pricing, and /api/v1/*."""

    def __init__(self):
        self.index_bytes: bytes = BUNDLED_INDEX_BYTES
        self.index_etag: str = '"idx-v1"'
        self.index_status: int = 200
        self.shard_etags: dict[str, str] = {}
        self.shard_overrides: dict[str, bytes] = {}
        self.shard_statuses: dict[str, int] = {}

        self.pricing_sequence: list[tuple[int, dict[str, str], dict | bytes]] = []
        self.pricing_overrides: dict[str, float] = {
            'tiktok/app/v3/fetch_one_video': 0.025,
            'tiktok/app/v3/fetch_user_post_videos': 0.015,
        }
        self.pricing_version: str = 'v-test-1'
        self.pricing_default_status: int = 200

        self.api_responses: list[tuple[int, dict[str, str], dict]] = [
            (200, {}, {'code': 200, 'data': {'items': [{'id': '1'}], 'has_more': False}})
        ]
        self.catalog_requests: list[tuple[str, str | None]] = []
        self.pricing_requests: list[str] = []
        self.api_calls: list[tuple[str, str, bytes]] = []

        owner = self

        class Handler(BaseHTTPRequestHandler):
            def _send_json(self, code: int, payload: bytes | dict, headers: dict[str, str] | None = None):
                data = payload if isinstance(payload, bytes) else json.dumps(payload, ensure_ascii=False).encode('utf-8')
                self.send_response(code)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Content-Length', str(len(data)))
                for k, v in (headers or {}).items():
                    self.send_header(k, v)
                self.end_headers()
                if data:
                    self.wfile.write(data)

            def do_GET(self):
                if self.path == '/catalog/index.json':
                    inm = self.headers.get('If-None-Match')
                    owner.catalog_requests.append((self.path, inm))
                    if owner.index_status != 200:
                        self._send_json(owner.index_status, {'error': 'index_unavailable'})
                        return
                    if inm and inm == owner.index_etag:
                        self.send_response(304)
                        self.send_header('ETag', owner.index_etag)
                        self.end_headers()
                        return
                    self._send_json(200, owner.index_bytes, {'ETag': owner.index_etag})
                    return

                if self.path.startswith('/catalog/platforms/') and self.path.endswith('.json'):
                    inm = self.headers.get('If-None-Match')
                    owner.catalog_requests.append((self.path, inm))
                    platform = self.path.removeprefix('/catalog/platforms/').removesuffix('.json')
                    forced = owner.shard_statuses.get(platform, 200)
                    if forced != 200:
                        self._send_json(forced, {'error': 'shard_unavailable'})
                        return
                    etag = owner.shard_etags.get(platform, f'"shard-{platform}-v1"')
                    if inm and inm == etag:
                        self.send_response(304)
                        self.send_header('ETag', etag)
                        self.end_headers()
                        return
                    if platform in owner.shard_overrides:
                        raw = owner.shard_overrides[platform]
                    else:
                        shard_file = BUNDLED_CATALOG / 'platforms' / f'{platform}.json'
                        if not shard_file.is_file():
                            self._send_json(404, {'error': 'not_found'})
                            return
                        raw = shard_file.read_bytes()
                    self._send_json(200, raw, {'ETag': etag})
                    return

                if self.path == '/api/pricing':
                    owner.pricing_requests.append(self.path)
                    if owner.pricing_sequence:
                        code, hdrs, body = owner.pricing_sequence.pop(0)
                        self._send_json(code, body, hdrs)
                        return
                    if owner.pricing_default_status != 200:
                        self._send_json(owner.pricing_default_status, {'success': False, 'message': 'pricing down'})
                        return
                    models = []
                    for ep in BUNDLED_INDEX_DOC['endpoints']:
                        ep_id = ep['id']
                        price = owner.pricing_overrides.get(ep_id, float(ep['c']))
                        models.append({
                            'model_name': ep_id,
                            'model_price': price,
                            'quota_type': 1,
                            'enable_groups': ['default'],
                        })
                    self._send_json(200, {
                        'success': True,
                        'data': models,
                        'group_ratio': {'default': 1},
                        'pricing_version': owner.pricing_version,
                    })
                    return

                self._send_json(404, {'error': 'unknown_get'})

            def do_POST(self):
                length = int(self.headers.get('Content-Length', 0))
                body = self.rfile.read(length)
                owner.api_calls.append((self.command, self.path, body))
                idx = min(len(owner.api_calls) - 1, len(owner.api_responses) - 1)
                code, hdrs, payload = owner.api_responses[idx]
                self._send_json(code, payload, hdrs)

            def log_message(self, *args):
                pass

        self.server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.base_url = f'http://127.0.0.1:{self.server.server_port}'
        self.catalog_url = f'{self.base_url}/catalog'
        self.pricing_url = f'{self.base_url}/api/pricing'

    def add_range_read(self, *, batch=False):
        index = json.loads(BUNDLED_INDEX_BYTES)
        meta = next(item for item in index['platforms'] if item['id'] == 'bilibili')
        shard = json.loads((BUNDLED_CATALOG / meta['spec_path']).read_bytes())
        original = '/api/v1/bilibili/app/fetch_home_feed'
        path = '/api/v1/bilibili/app/example_range'
        ident = path.removeprefix('/api/v1/')
        pair = {'ordered_pairs': [['idx', 'flush']]}
        shard['endpoints'][path] = {**shard['endpoints'][original], 'path': path, 'id': ident, 'constraints': pair}
        row = next(item for item in index['endpoints'] if item['e'] == original)
        index['endpoints'].append({**row, 'id': ident, 'e': path})
        if batch:
            fields = [{'name': 'ids', 'type': 'string', 'required': True, 'maxCsvItems': 5}]
            shard['endpoints'][path].update(parameters=fields, constraints={}, request_example={'ids': 'one,two'})
            index['endpoints'][-1].update(pc=1, req=['ids'])
        meta['endpoint_count'] += 1
        raw = json.dumps(shard).encode()
        meta['spec_sha256'] = hashlib.sha256(raw).hexdigest()
        self.index_bytes = json.dumps(index).encode()
        self.shard_overrides['bilibili'] = raw
        return path, pair

    def close(self):
        self.server.shutdown()
        self.server.server_close()


class DynamicCatalogTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='tikin-dynamic-catalog-')
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        self.cache_dir = self.root / 'catalog-cache'
        self.peer = DynamicCatalogPeer()
        self.addCleanup(self.peer.close)
        self.env = {
            **os.environ,
            'TIKIN_API_KEY': 'synthetic-dynamic-key',
            'TIKIN_BASE_URL': self.peer.base_url,
            'TIKIN_CATALOG_BASE_URL': self.peer.catalog_url,
            'TIKIN_PRICING_URL': self.peer.pricing_url,
            'TIKIN_CATALOG_CACHE_DIR': str(self.cache_dir),
        }
        self.env.pop('TIKIN_CATALOG_OFFLINE', None)

    def find_cli(self, *args: str, env_override: dict[str, str] | None = None, expected_rc: int = 0) -> dict:
        env = {**self.env, **(env_override or {})}
        run = subprocess.run(
            [sys.executable, str(DISCOVERY_SCRIPT), *args],
            env=env, cwd=self.root, capture_output=True, text=True, timeout=30,
        )
        self.assertEqual(run.returncode, expected_rc, run.stderr or run.stdout)
        return json.loads(run.stdout)

    def request_cli(
        self,
        spec: dict,
        record: str | None = None,
        env_override: dict[str, str] | None = None,
        expected_rc: int | None = None,
        dry_run: bool = False,
    ) -> tuple[int, dict]:
        req_file = self.root / 'request.json'
        payload = {'original_request': 'dynamic catalog verification', **spec}
        req_file.write_text(json.dumps(payload, ensure_ascii=False), encoding='utf-8')
        cmd = [
            sys.executable, str(SETUP_SCRIPT),
            '--skill', 'tikin-rest-api', '--no-global-config',
            'request', '--request-file', str(req_file),
        ]
        if dry_run:
            cmd.append('--dry-run')
        if record:
            cmd += ['--record', record]
        else:
            cmd += ['--task-name', 'dynamic-catalog-test']
        env = {**self.env, **(env_override or {})}
        run = subprocess.run(cmd, env=env, cwd=self.root, capture_output=True, text=True, timeout=30)
        if expected_rc is not None:
            self.assertEqual(run.returncode, expected_rc, run.stderr or run.stdout)
        self.assertTrue(run.stdout.strip(), run.stderr)
        return run.returncode, json.loads(run.stdout)

    def serve_index(self, mode='static'):
        doc = json.loads(BUNDLED_INDEX_BYTES)
        doc['service']['pricing_mode'] = mode
        self.peer.index_bytes = json.dumps(doc).encode()
        self.peer.index_etag = f'"index-{mode}"'
        return doc

    def test_new_read_with_ordered_fields_uses_current_shard_without_automatic_replay(self):
        path, pair = self.peer.add_range_read()
        self.assertEqual(self.find_cli('--describe', path)['constraints'], pair)
        for method in ('GET', 'POST'):
            spec = {'method': method, 'path': path, 'side_effects': False}
            _, invalid = self.request_cli({**spec, 'body': {'idx': 11, 'flush': '9'}}, expected_rc=1)
            self.assertFalse(invalid['sent'])
            self.assertEqual(invalid['constraints'], pair)
            self.peer.api_calls.clear()
            spec['body'] = {'idx': 0, 'flush': '1'}
            _, dry = self.request_cli(spec, dry_run=True, expected_rc=0)
            self.assertFalse(dry['side_effects'])
            self.peer.api_responses = [(503, {'Retry-After': '0'}, {}), (200, {}, {'data': []})]
            _, failure = self.request_cli(spec, expected_rc=1)
            self.assertEqual(failure['status'], 'submission_unknown')
            self.assertEqual(len(self.peer.api_calls), 1)
            self.assertIsNone(failure['billing']['estimated_usd'])
            prior = Path(failure['record']).read_bytes()
            for alternate in [
                {**spec, 'method': 'GET' if method == 'POST' else 'POST'},
                {'method': 'GET', 'path': path, 'query': spec['body'], 'side_effects': False},
                {**spec, 'body': {}, 'query': {'flush': 1, 'idx': 0}},
                {**spec, 'path': path + '?idx=0&flush=1', 'body': {}},
            ]:
                for dry_run in (False, True):
                    _, blocked = self.request_cli(alternate, record=failure['record'], expected_rc=1, dry_run=dry_run)
                    self.assertEqual(blocked['status'], 'submission_unknown')
                    self.assertFalse(blocked['sent'])
            self.assertEqual(len(self.peer.api_calls), 1)
            self.assertEqual(prior, Path(failure['record']).read_bytes())
            _, other = self.request_cli({**spec, 'body': {'idx': 1, 'flush': 1}}, record=failure['record'], expected_rc=0)
            self.assertEqual(other['status'], 'ok')
            self.assertEqual(len(self.peer.api_calls), 2)
            _, blocked = self.request_cli(alternate, record=failure['record'], expected_rc=1)
            self.assertFalse(blocked['sent'])
            self.assertEqual(len(self.peer.api_calls), 2)
            old = json.loads(prior)
            old.pop('pending_transmissions')
            Path(failure['record']).write_text(json.dumps(old), encoding='utf-8')
            _, blocked = self.request_cli({'method': 'GET', 'path': path, 'query': spec['body']},
                                          record=failure['record'], expected_rc=1)
            self.assertEqual(blocked['status'], 'submission_unknown')
            self.assertEqual(len(self.peer.api_calls), 2)

    def test_online_only_batch_keeps_uncertain_operation_across_reordering(self):
        path, _ = self.peer.add_range_read(batch=True)
        spec = {'method': 'POST', 'path': path, 'side_effects': False, 'body': {'ids': 'one,two'}}
        self.peer.api_responses = [(503, {}, {}), (200, {}, {'success': False}), (200, {}, {'data': []})]
        for expected_count in [1, 2]:
            _, out = self.request_cli(spec, expected_rc=1)
            self.assertIsNone(out['billing']['estimated_usd'])
            self.assertEqual(out['status'], 'submission_unknown')
            reordered = {**spec, 'body': {'ids': 'two,one,one'}}
            for dry in (False, True):
                _, blocked = self.request_cli(reordered, record=out['record'], expected_rc=1, dry_run=dry)
                self.assertFalse(blocked['sent'])
                self.assertEqual(blocked['status'], 'submission_unknown')
            self.assertEqual(len(self.peer.api_calls), expected_count)
        self.peer.api_responses[2] = (503, {}, {'charged': False})
        self.peer.api_responses.append((200, {}, {'data': []}))
        _, free = self.request_cli(spec, expected_rc=1)
        self.assertEqual(free['billing']['estimated_usd'], 0)
        self.request_cli(spec, record=free['record'], expected_rc=0)
        self.assertEqual(len(self.peer.api_calls), 4)

    def test_profile_error_envelope_is_not_a_billable_success_export(self):
        path = '/api/v1/linkedin/web_v2/get_user_profile'
        url = 'https://www.linkedin.com/in/synthetic-profile/'
        spec = {'method': 'POST', 'path': path, 'side_effects': False, 'body': {'url': url}}
        data = {'error': 'synthetic-profile-error', 'error_code': 'invalid_input', 'input': url}
        self.peer.api_responses = [
            (200, {}, {'code': 200, 'data': data}),
            (200, {}, {'code': '200', 'data': {**data, 'input': {'url': url}}, 'charged': False}),
            (200, {}, {'code': 200, 'data': data, 'charged': True}),
            (200, {}, {'code': 200, 'data': {**data, 'name': 'Synthetic profile'}}),
        ]
        for i, (basis, amount) in enumerate([('accepted_with_error', 0.008), ('uncharged', 0),
                                             ('reported_charged', 0.008)], 1):
            _, out = self.request_cli(spec, expected_rc=1)
            self.assertEqual(len(self.peer.api_calls), i)
            self.assertEqual(out['status'], 'failed')
            self.assertEqual(out['response']['error']['code'], 'profile_unavailable')
            self.assertNotIn('synthetic-profile-error', json.dumps(out))
            self.assertEqual(out['files'], [])
            self.assertEqual(out['billing'], {'estimated_usd': amount, 'basis': basis, 'unit': 'request'})
        _, out = self.request_cli(spec, expected_rc=0)
        self.assertEqual(out['response']['data']['name'], 'Synthetic profile')
        self.assertEqual(len(out['files']), 1)
        self.assertEqual(len(self.peer.api_calls), 4)

    def test_share_link_keeps_its_query_and_masks_token_echoes(self):
        path = '/api/v1/xiaohongshu/web_v3/fetch_note_detail'
        url = 'https://example.org/n?src=链接分享&xsec_token=demo%2Bprotected%3D&xsec_source=share&a=1&a=2'
        media = 'https://media.example/test.jpg?signature=keep-this&expires=9999999999'
        data = {'success': True, 'echo': url, 'decoded': 'demo+protected=', 'image': media}
        self.peer.api_responses = [(200, {}, {'code': 200, 'data': data})]
        spec = {'method': 'POST', 'path': path, 'side_effects': False,
                'body': {'share_text': '分享 ' + url + '，请看'}}
        _, out = self.request_cli(spec, expected_rc=0)
        self.assertEqual(json.loads(self.peer.api_calls[0][2]), {'share_text': url})
        record = Path(out['record'])
        saved = json.loads(record.read_bytes())
        exported = json.loads(Path(saved['outputs'][0]['path']).read_bytes())
        for item in [out, saved, exported]:
            self.assertNotIn('protected', json.dumps(item))
        self.assertEqual(exported['data']['image'], media)
        self.assertEqual(out['response']['data']['image'], media)

    def test_note_token_spellings_stay_private_after_link_extraction(self):
        path = '/api/v1/xiaohongshu/web_v3/fetch_note_detail'
        token = 'demo+protected='
        encoded = 'demo%2Bprotected%3D'
        url = 'https://example.org/n?src=链接分享&xsec_token=' + encoded
        echo = {'success': True, 'raw': encoded, 'decoded': token, 'link': url}
        self.peer.api_responses = [(200, {}, {'code': 200, 'data': echo})]
        for spec in [
            {'path': path, 'body': {'share_text': '分享 ' + url + '！'}},
            {'path': path, 'body': {'share_text': '\u201c' + url + '\u201d请看'}},
            {'path': path, 'body': {'note_id': 'test', 'xsec_token': token}},
            {'path': path + '?xsec_token=' + encoded, 'body': {'note_id': 'test'}},
            {'path': path, 'query': {'share_text': '分享 ' + url + '】'}},
        ]:
            _, out = self.request_cli({'method': 'POST', 'side_effects': False, **spec}, expected_rc=0)
            record = json.loads(Path(out['record']).read_bytes())
            exported = json.loads(Path(record['outputs'][0]['path']).read_bytes())
            for item in [out, record, exported]:
                self.assertNotIn('protected', json.dumps(item))
        self.assertEqual(json.loads(self.peer.api_calls[0][2]), {'share_text': url})

    def test_accepted_but_unavailable_web_note_is_not_exported_or_retried(self):
        path = '/api/v1/xiaohongshu/web_v3/fetch_note_detail'
        failure = {'success': False, 'code': 300031, 'msg': 'example-internal-message'}
        self.peer.api_responses = [(200, {}, {'code': 200, 'data': failure}), (200, {}, {'data': []})]
        spec = {'method': 'POST', 'path': path, 'side_effects': False,
                'body': {'share_text': 'https://xhslink.com/o/example'}}
        _, out = self.request_cli(spec, expected_rc=1)
        self.assertEqual(len(self.peer.api_calls), 1)
        self.assertEqual((out['status'], out['http_status']), ('failed', 200))
        self.assertEqual(out['response']['error']['code'], 'note_unavailable')
        self.assertNotIn('example-internal-message', json.dumps(out))
        self.assertEqual(out['files'], [])
        self.assertEqual(out['billing'], {'estimated_usd': 0.01, 'basis': 'accepted_with_error', 'unit': 'request'})
        record = json.loads(Path(out['record']).read_bytes())
        self.assertEqual(record['exchanges'][0]['response']['body']['data']['code'], 300031)
        self.assertEqual(record['events'][0]['code'], 'note_unavailable')

    def test_play_count_partial_result_keeps_cost_and_blocks_whole_batch_replay(self):
        path = '/api/v1/douyin/web/fetch_multi_video_play_count'
        spec = {'method': 'POST', 'path': path, 'side_effects': False, 'body': {'aweme_ids': '1,2,3,1,4'}}
        self.peer.api_responses = [(200, {}, {'code': 200, 'data': {'videos': [
            {'aweme_id': '3', 'success': True, 'is_available': False, 'play_count': 0},
            {'aweme_id': '2', 'success': False},
            {'aweme_id': '1', 'success': True, 'is_available': True, 'play_count': 0},
        ]}})]
        _, dry = self.request_cli(spec, dry_run=True, expected_rc=0)
        self.assertFalse(dry['sent'])
        self.assertEqual(dry['batch']['estimated_usd'], 0.02)
        self.assertEqual(dry['batch']['single_requests']['estimated_usd'], 0.004)
        _, out = self.request_cli(spec, expected_rc=0)
        self.assertEqual(out['billing']['estimated_usd'], 0.02)
        result = out['batch']
        self.assertEqual(result['status'], 'partial')
        self.assertEqual(result['success_indices'], [0])
        self.assertEqual(result['failed_indices'], [1])
        self.assertEqual(result['unavailable_indices'], [2])
        self.assertEqual(result['missing_indices'], [4])
        self.assertEqual(result['duplicates'], [{'index': 3, 'first_index': 0}])
        self.assertEqual(len(out['files']), 1)
        record = Path(out['record'])
        before = record.read_bytes()
        for ids in ['1,2,3,4', '4,3,2,1,4']:
            _, block = self.request_cli({**spec, 'body': {'aweme_ids': ids}}, record=str(record), expected_rc=1)
            self.assertFalse(block['sent'])
            self.assertEqual(block['status'], 'batch_already_requested')
        self.assertEqual(record.read_bytes(), before)
        self.assertEqual(len(self.peer.api_calls), 1)
    def test_unknown_play_count_batch_outcome_is_never_auto_replayed(self):
        path = '/api/v1/douyin/web/fetch_multi_video_play_count'
        spec = {'method': 'POST', 'path': path, 'body': {'aweme_ids': '1,2,3'}, 'side_effects': False}
        self.peer.api_responses = [(503, {'Retry-After': '0'}, {}), (200, {}, {'data': {}})]
        _, dry = self.request_cli(spec, dry_run=True, expected_rc=0)
        self.assertEqual(dry['batch']['single_requests']['estimated_usd'], 0.003)
        _, out = self.request_cli(spec, expected_rc=1)
        self.assertIsNone(out['billing']['estimated_usd'])
        self.assertEqual(out['status'], 'submission_unknown')
        self.assertEqual(out['batch']['status'], 'unresolved')
        self.assertEqual(len(self.peer.api_calls), 1)
        _, blocked = self.request_cli({'path': path + '?aweme_ids=3%2C2%2C1', 'body': {}},
                                      record=out['record'], expected_rc=1)
        self.assertFalse(blocked['sent'])
        self.assertEqual(len(self.peer.api_calls), 1)

    def test_batch_replay_after_upgrade_from_an_unindexed_5_0_record(self):
        path = '/api/v1/reddit/app/fetch_generated_comments'
        spec = {'method': 'POST', 'path': path, 'body': {'comment_ids': 't1_a,t1_b'}}
        self.peer.api_responses = [(200, {}, {'data': [{'id': 't1_a'}, {'id': 't1_b'}]})]
        _, out = self.request_cli(spec, expected_rc=0)
        record = Path(out['record'])
        previous = json.loads(record.read_bytes())
        previous['plugin_version'] = '5.0.0'
        previous.pop('batch_requests')
        previous['exchanges'][0].pop('batch')
        record.write_text(json.dumps(previous), encoding='utf-8')
        before = record.read_bytes()
        for dry in (False, True):
            for inputs in ['t1_a,t1_b', 't1_b,t1_a,t1_b']:
                _, blocked = self.request_cli({**spec, 'body': {'comment_ids': inputs}},
                                              record=str(record), dry_run=dry, expected_rc=1)
                self.assertFalse(blocked['sent'])
                self.assertEqual(blocked['status'], 'batch_already_requested')
        self.assertEqual(len(self.peer.api_calls), 1)
        self.assertEqual(record.read_bytes(), before)

    def test_batch_interrupted_5_0_before_exchange_survives_reorder_and_snapshot_change(self):
        for path, body, reordered, write in [
            ('/api/v1/reddit/app/fetch_generated_posts', {'post_ids': 't3_a,t3_b'}, {'post_ids': 't3_b,t3_a'}, True),
            ('/api/v1/douyin/web/fetch_multi_video_play_count', {'aweme_ids': '1,2'}, {'aweme_ids': '2,1'}, False),
        ]:
            spec = {'method': 'POST', 'path': path, 'body': body, 'side_effects': write}
            _, out = self.request_cli(spec, expected_rc=0)
            record = Path(out['record'])
            previous = json.loads(record.read_bytes())
            previous.pop('batch_requests')
            previous.pop('outputs')
            fingerprint = out['request_sha256']
            previous.update(plugin_version='5.0.0', status='in_flight', exchanges=[],
                            pending_writes=[fingerprint] if write else [], retry_attempts={fingerprint: 1})
            record.write_text(json.dumps(previous), encoding='utf-8')
            before, count = record.read_bytes(), len(self.peer.api_calls)
            for dry in (True, False):
                _, blocked = self.request_cli({**spec, 'body': reordered}, record=str(record), dry_run=dry, expected_rc=1)
                self.assertFalse(blocked['sent'])
                self.assertEqual(blocked['status'], 'batch_already_requested')
            self.assertEqual(len(self.peer.api_calls), count)
            self.assertEqual(record.read_bytes(), before)
            single = {'method': 'POST', 'path': '/api/v1/douyin/web/fetch_video_play_count', 'body': {'aweme_id': '9'}}
            self.request_cli(single, record=str(record), expected_rc=0)
            self.assertEqual(json.loads(record.read_bytes())['interrupted_batch_paths'], [path])
            _, blocked = self.request_cli({**spec, 'body': reordered}, record=str(record), expected_rc=1)
            self.assertFalse(blocked['sent'])
            self.assertEqual(len(self.peer.api_calls), count + 1)

    def test_batch_reddit_explicit_defaults_and_unknown_options_cannot_duplicate_an_order(self):
        path = '/api/v1/reddit/app/fetch_generated_posts'
        spec = {'method': 'POST', 'path': path, 'body': {'post_ids': 't3_a,t3_b'}, 'side_effects': False}
        self.peer.api_responses = [(200, {}, {'data': [{'id': 't3_b'}, {'id': 't3_a'}]})]
        _, out = self.request_cli(spec, expected_rc=0)
        for retry in [{'body': {'post_ids': 't3_b,t3_a', 'language': 'en-US', 'need_format': False}},
                      {'body': {'post_ids': 't3_b,t3_a', 'ignored': 'one'}},
                      {'path': path + '?post_ids=t3_a%2Ct3_b&need_format=0', 'body': {}}]:
            _, blocked = self.request_cli({**spec, **retry}, record=out['record'], expected_rc=1)
            self.assertEqual(blocked['status'], 'batch_already_requested')
        self.assertEqual(len(self.peer.api_calls), 1)

    def test_batch_unbilled_rejection_allows_explicit_retry_after_cooldown(self):
        path = '/api/v1/douyin/web/fetch_multi_video_play_count'
        spec = {'method': 'POST', 'path': path, 'body': {'aweme_ids': '1,2'}, 'side_effects': False}
        for status, body in [(503, {'error': {'charged': False}}), (429, {'charged': False}), (422, {})]:
            count = len(self.peer.api_calls)
            self.peer.api_responses = [(status, {'Retry-After': '120'}, body)] * (count + 1)
            self.peer.api_responses.append((200, {}, {'data': {'videos': []}}))
            _, out = self.request_cli(spec, expected_rc=1)
            self.assertEqual(out['status'], 'failed', out)
            self.assertEqual(out['billing']['estimated_usd'], 0)
            self.assertEqual(len(self.peer.api_calls), count + 1)
            _, blocked = self.request_cli({**spec, 'time_budget_seconds': 1}, record=out['record'], expected_rc=1)
            self.assertEqual(blocked['status'], 'cooldown')
            self.assertEqual(len(self.peer.api_calls), count + 1)
            record = Path(out['record'])
            state = json.loads(record.read_bytes())
            self.assertFalse(state['batch_requests'])
            self.assertFalse(state['pending_writes'])
            state['not_before'] = 0
            record.write_text(json.dumps(state), encoding='utf-8')
            _, final = self.request_cli(spec, record=out['record'], expected_rc=0)
            self.assertEqual(final['status'], 'ok')
            self.assertEqual(len(self.peer.api_calls), count + 2)

    def test_batch_unknown_charge_is_not_a_free_retry(self):
        spec = {'method': 'POST', 'path': '/api/v1/douyin/web/fetch_multi_video_play_count',
                'body': {'aweme_ids': '1,2'}}
        for status, body, estimate in [(200, {'success': False}, None), (422, {'charged': True}, 0.02)]:
            count = len(self.peer.api_calls)
            self.peer.api_responses = [(status, {}, body)]
            _, out = self.request_cli(spec, expected_rc=1)
            self.assertEqual(out['billing']['estimated_usd'], estimate)
            _, blocked = self.request_cli(spec, record=out['record'], expected_rc=1)
            self.assertEqual(blocked['status'], 'batch_already_requested')
            self.assertEqual(len(self.peer.api_calls), count + 1)

    def test_static_catalog_never_contacts_pricing_or_uses_an_older_price(self):
        path = '/api/v1/tiktok/app/v3/fetch_one_video'
        self.serve_index('live')
        self.assertEqual(self.find_cli('--describe', path)['price_source'], 'live_pricing')
        self.peer.pricing_requests.clear()
        self.serve_index()
        for flags in [(), ('--offline',)]:
            desc = self.find_cli('--describe', path, *flags)
            self.assertEqual(desc['price_usd'], desc['catalog_price_usd'])
            self.assertEqual(desc['price_source'], 'catalog')
            self.assertEqual(desc['catalog']['pricing_mode'], 'static')
        self.assertEqual(self.peer.pricing_requests, [])

    def test_stale_index_and_cross_source_cache_must_not_supply_an_etag(self):
        self.serve_index()
        self.find_cli('--platforms', '--json')
        meta = self.cache_dir / 'index.meta.json'
        for bad in [{}, {'sha256': '0' * 64}, {'bundle_sha256': '1' * 64}, {'source_sha256': '2' * 64}]:
            previous = json.loads(meta.read_bytes())
            meta.write_text(json.dumps({**previous, **bad} if bad else {'etag': previous['etag']}))
            offline = self.find_cli('--platforms', '--json', '--offline')
            self.assertEqual(offline['catalog']['index_source'], 'bundled_fallback')
            self.find_cli('--platforms', '--json')
            self.assertEqual(self.peer.catalog_requests[-1], ('/catalog/index.json', None))
        self.assertEqual(self.find_cli('--platforms', '--json', '--offline', env_override={
            'TIKIN_CATALOG_BASE_URL': 'http://127.0.0.1:1/other'
        })['catalog']['index_source'], 'bundled_fallback')

    def test_bad_shard_hash_or_index_price_never_falls_through_to_an_old_shard(self):
        path = '/api/v1/tiktok/app/v3/fetch_one_video'
        self.find_cli('--describe', path)
        for change in ['hash', 'price']:
            doc = self.serve_index()
            if change == 'hash':
                next(p for p in doc['platforms'] if p['id'] == 'tiktok')['spec_sha256'] = '0' * 64
            else:
                next(e for e in doc['endpoints'] if e['e'] == path)['c'] = 9.99
            self.peer.index_etag = f'"changed-{change}"'
            self.peer.index_bytes = json.dumps(doc).encode()
            _, out = self.request_cli({'path': path, 'body': {'aweme_id': '123'}}, expected_rc=1)
            self.assertEqual(out['error_code'], 'catalog_mismatch')
            self.assertFalse(out['sent'])
            self.assertEqual(self.find_cli('--describe', path, expected_rc=1)['error'], 'catalog_mismatch')
        self.assertEqual(self.peer.api_calls, [])
        self.assertFalse((self.root / 'data').exists())

    def test_unknown_or_retired_endpoint_is_blocked_even_offline_or_in_old_record(self):
        retired = '/api/v1/tiktok/web/fetch_search_user'
        never = '/api/v1/not_active/any'
        offline = {'TIKIN_CATALOG_OFFLINE': '1'}
        for path in [never, retired]:
            for dry in [False, True]:
                _, out = self.request_cli({'path': path, 'body': {'keyword': 'Cat'}},
                                          env_override=offline, expected_rc=1, dry_run=dry)
                self.assertFalse(out['sent'])
                if path == retired:
                    self.assertIn('app/v3/fetch_user_search_result', out['hint'])
        self.assertEqual(self.peer.api_calls, [])
        self.assertFalse((self.root / 'data').exists())
        _, created = self.request_cli({'path': '/api/v1/bilibili/app/fetch_bangumi_tab'},
                                     env_override=offline, expected_rc=0)
        record = Path(created['record'])
        state = json.loads(record.read_bytes())
        state['catalog_snapshot'] = {'endpoints': {retired: {'path': retired, 'parameters': []}}}
        record.write_text(json.dumps(state), encoding='utf-8')
        previous = record.read_bytes()
        _, out = self.request_cli({'path': retired, 'body': {'keyword': 'Cat'}},
                                  record=str(record), env_override=offline, expected_rc=1)
        self.assertFalse(out['sent'])
        self.assertEqual(record.read_bytes(), previous)
        self.assertEqual(len(self.peer.api_calls), 1)

    def test_legacy_record_does_not_reinterpret_a_duration_or_reuse_stale_prices(self):
        path = '/api/v1/douyin/xingtu_v2/search_creator'
        spec = {'method': 'POST', 'path': path, 'body': {'price_type': 2}}
        _, new = self.request_cli(spec, expected_rc=0)
        self.assertIn('21～60', new['catalog']['migration_notice'])
        self.assertEqual(new['billing']['estimated_usd'], 0.002)
        record = Path(new['record'])
        state = json.loads(record.read_bytes())
        state['plugin_version'] = '4.5.3'
        state['catalog_snapshot'].pop('bundle_sha256')
        state['catalog_snapshot']['live_prices'][path.removeprefix('/api/v1/')] = 42
        record.write_text(json.dumps(state), encoding='utf-8')
        _, old = self.request_cli(spec, record=str(record), expected_rc=1)
        self.assertEqual(old['error_code'], 'price_type_changed')
        self.assertFalse(old['sent'])
        self.assertEqual(len(self.peer.api_calls), 1)
        self.request_cli({'path': '/api/v1/bilibili/app/fetch_bangumi_tab'}, record=str(record), expected_rc=0)
        for old_spec in [spec, {'path': path + '?price_type=2', 'body': {}}, {'path': path, 'query': {'price_type': '2'}}]:
            for dry in [True, False]:
                _, out = self.request_cli(old_spec, record=str(record), dry_run=dry, expected_rc=1)
                self.assertEqual(out['error_code'], 'price_type_changed')
        _, legacy = self.request_cli({'path': path, 'query': {'price_type': '2'}}, expected_rc=1)
        self.assertEqual(legacy['error_code'], 'price_type_changed')
        self.assertEqual(len(self.peer.api_calls), 2)
        _, ok = self.request_cli({**spec, 'body': {'price_type': 71}}, record=str(record), expected_rc=0)
        self.assertEqual(ok['catalog']['price_usd'], 0.002)
        self.assertEqual(json.loads(self.peer.api_calls[-1][2]), {'price_type': 71})

    def test_nulls_cannot_mask_url_or_query_values(self):
        creator = '/api/v1/douyin/xingtu_v2/search_creator'
        comments = '/api/v1/bilibili/web/fetch_video_comments'
        for dry in [False, True]:
            for path, name, value, body in [(creator, 'price_type', 2, {}), (comments, 'pn', 0, {'bv_id': 'bv'})]:
                for fields in [{'path': path + f'?{name}={value}'}, {'path': path, 'query': {name: value}}]:
                    spec = {**fields, 'method': 'POST', 'body': {**body, name: None}}
                    _, invalid = self.request_cli(spec, expected_rc=1, dry_run=dry)
                    self.assertFalse(invalid['sent'])
                    if path == creator:
                        self.assertEqual(invalid['error_code'], 'price_type_changed')
                    else:
                        self.assertIn('>= 1', invalid['errors'][0])
        self.assertEqual(self.peer.api_calls, [])

    def test_caption_submission_requires_a_video_before_creation(self):
        path = '/api/v1/youtube/web_v2/get_video_captions'
        for dry in (True, False):
            _, invalid = self.request_cli({'method': 'POST', 'path': path, 'body': {'format': 'srt'}},
                                          expected_rc=1, dry_run=dry)
            self.assertFalse(invalid['sent'])
            self.assertEqual(invalid['constraints']['any_of'], [['video_id', 'video_url']])
        self.assertEqual(self.peer.api_calls, [])
        self.assertFalse((self.root / 'data').exists())

    def test_explicit_query_cannot_encode_null_as_an_identifier(self):
        for key in ('unique_id', 'sec_user_id'):
            path = '/api/v1/douyin/xingtu_v2/get_xingtu_kolid_by_' + key
            for value in (None, [None], {'id': 'x'}, [['x']]):
                _, invalid = self.request_cli({'method': 'POST', 'path': path, 'body': {}, 'query': {key: value}},
                                              expected_rc=1)
                self.assertFalse(invalid['sent'])
                self.assertIn('non-null scalars', invalid['errors'][0])
        self.assertEqual(self.peer.api_calls, [])

    def test_duplicate_scalars_are_not_silently_overwritten(self):
        for spec in [
            {'path': '/api/v1/bilibili/web/fetch_video_comments', 'query': {'pn': 0}, 'body': {'pn': 1, 'bv_id': 'bv'}},
            {'path': '/api/v1/bilibili/web/fetch_video_comments?pn=0', 'query': {'pn': 1, 'bv_id': 'bv'}},
            {'path': '/api/v1/bilibili/web/fetch_video_comments?pn=0', 'query': {'pn': 1}, 'body': {'bv_id': 'bv'}},
            {'path': '/api/v1/douyin/xingtu_v2/search_creator', 'query': {'price_type': 3}, 'body': {'price_type': 2}},
        ]:
            _, invalid = self.request_cli(spec, expected_rc=1)
            self.assertFalse(invalid['sent'])
            self.assertIn('only once', invalid['errors'][0])
        self.assertEqual(self.peer.api_calls, [])

    def test_explicit_charge_stops_retries_and_unconfirmed_attempts_stay_visible(self):
        spec = {'path': '/api/v1/bilibili/app/fetch_bangumi_tab', 'side_effects': False}
        for status, payload in [
            (400, {'charged': True, 'error': {'retryable': True}}),
            (503, {'detail': {'charged': True}}),
            (503, {'error': {'charged': True}}),
        ]:
            self.peer.api_calls.clear()
            self.peer.api_responses = [(status, {'Retry-After': '0'}, payload), (200, {}, {'data': []})]
            _, out = self.request_cli(spec, expected_rc=1)
            self.assertEqual(len(self.peer.api_calls), 1)
            self.assertEqual(out['billing']['basis'], 'reported_charged')
        self.peer.api_calls.clear()
        self.peer.api_responses = [(503, {'Retry-After': '0'}, {}), (200, {}, {'data': []})]
        _, out = self.request_cli(spec, expected_rc=0)
        self.assertEqual(len(self.peer.api_calls), 2)
        self.assertIsNone(out['billing']['estimated_usd'])
        self.assertEqual(out['billing']['known_estimate_usd'], 0.001)
        self.assertEqual(out['billing']['unknown_attempts'], 1)

    def test_conditional_index_refresh_etag_304_and_atomic_update(self):
        first = self.find_cli('--platforms', '--json')
        self.assertEqual(first['catalog']['index_source'], 'live_200')
        self.assertEqual(len(first['platforms']), 23)
        self.assertTrue((self.cache_dir / 'index.json').is_file())
        self.assertEqual(self.peer.catalog_requests, [('/catalog/index.json', None)])

        second = self.find_cli('--platforms', '--json')
        self.assertEqual(second['catalog']['index_source'], 'live_304')
        self.assertEqual(self.peer.catalog_requests[-1], ('/catalog/index.json', '"idx-v1"'))

        updated_doc = json.loads(BUNDLED_INDEX_BYTES.decode('utf-8'))
        updated_doc['spec_version'] = '2.0.1-test'
        updated_bytes = (json.dumps(updated_doc, ensure_ascii=False, separators=(',', ':')) + '\n').encode('utf-8')
        self.peer.index_bytes = updated_bytes
        self.peer.index_etag = '"idx-v2"'

        third = self.find_cli('--platforms', '--json')
        self.assertEqual(third['catalog']['index_source'], 'live_200')
        self.assertEqual(third['catalog']['spec_version'], '2.0.1-test')
        self.assertEqual(self.peer.catalog_requests[-1], ('/catalog/index.json', '"idx-v1"'))
        self.assertEqual((self.cache_dir / 'index.json').read_bytes(), updated_bytes)

    def test_live_pricing_overlay_transient_503_retry_and_silent_degradation(self):
        self.serve_index('live')
        # 503 with Retry-After: 0 followed by 200 succeeds within ADR 0006 retry budget
        self.peer.pricing_sequence = [
            (503, {'Retry-After': '0'}, {'success': False, 'message': 'temporary overload'}),
        ]
        desc = self.find_cli('--describe', '/api/v1/tiktok/app/v3/fetch_one_video')
        self.assertEqual(len(self.peer.pricing_requests), 2)
        self.assertEqual(desc['price_source'], 'live_pricing')
        self.assertAlmostEqual(desc['price_usd'], 0.025, places=6)
        self.assertTrue(desc['online_enabled'])
        self.assertEqual(desc['catalog']['pricing_source'], 'live')
        self.assertEqual(desc['catalog']['pricing_version'], 'v-test-1')

        # Request helper also exposes live price in output['catalog']
        rc, res = self.request_cli({
            'method': 'POST',
            'side_effects': False,
            'path': '/api/v1/tiktok/app/v3/fetch_one_video',
            'body': {'aweme_id': '7372484719365098283'},
        }, expected_rc=0)
        self.assertEqual(rc, 0)
        self.assertEqual(res['status'], 'ok')
        self.assertAlmostEqual(res['catalog']['price_usd'], 0.025, places=6)
        self.assertEqual(res['catalog']['pricing_source'], 'live_pricing')

        # When /api/pricing persistently returns 500, discovery & requests degrade silently without failing
        fresh_cache = self.root / 'fresh-cache-500'
        self.peer.pricing_default_status = 500
        self.peer.pricing_sequence = [
            (500, {'Retry-After': '0'}, {'error': 'down'}),
            (500, {'Retry-After': '0'}, {'error': 'down'}),
            (500, {'Retry-After': '0'}, {'error': 'down'}),
        ]
        degraded = self.find_cli(
            '--describe', '/api/v1/tiktok/app/v3/fetch_one_video',
            env_override={'TIKIN_CATALOG_CACHE_DIR': str(fresh_cache)},
        )
        self.assertEqual(degraded['price_source'], 'catalog')
        self.assertAlmostEqual(degraded['price_usd'], degraded['catalog_price_usd'], places=6)
        self.assertEqual(degraded['catalog']['pricing_source'], 'catalog')

    def test_lazy_single_platform_shard_loading_and_tamper_rejection(self):
        # Keyword search must NEVER fetch any /catalog/platforms/*.json shard
        search = self.find_cli('task status', '--platform', 'linkedin', '--json')
        self.assertTrue(search['results'])
        shard_fetches = [path for path, _ in self.peer.catalog_requests if '/platforms/' in path]
        self.assertEqual(shard_fetches, [])
        self.assertFalse((self.cache_dir / 'platforms').exists())

        # Describing a LinkedIn endpoint fetches ONLY platforms/linkedin.json
        desc1 = self.find_cli('--describe', '/api/v1/linkedin/web_v2/async/get_task_status')
        self.assertEqual(desc1['catalog']['shard_source'], 'live_200')
        shard_fetches = [path for path, _ in self.peer.catalog_requests if '/platforms/' in path]
        self.assertEqual(shard_fetches, ['/catalog/platforms/linkedin.json'])
        cached_shards = sorted(
            p.name for p in (self.cache_dir / 'platforms').glob('*.json')
            if not p.name.endswith('.meta.json')
        )
        self.assertEqual(cached_shards, ['linkedin.json'])
        self.assertTrue((self.cache_dir / 'platforms' / 'linkedin.meta.json').is_file())

        # Repeating --describe sends If-None-Match and receives 304
        desc2 = self.find_cli('--describe', '/api/v1/linkedin/web_v2/async/get_task_status')
        self.assertEqual(desc2['catalog']['shard_source'], 'live_304')
        self.assertEqual(self.peer.catalog_requests[-1], ('/catalog/platforms/linkedin.json', '"shard-linkedin-v1"'))

        # Tampered remote shard body failing spec_sha256 must be rejected without overwriting valid cache
        valid_cached_bytes = (self.cache_dir / 'platforms' / 'linkedin.json').read_bytes()
        tampered_doc = json.loads(valid_cached_bytes.decode('utf-8'))
        tampered_doc['endpoints']['/api/v1/linkedin/web_v2/async/get_task_status']['summary_en'] = 'TAMPERED'
        self.peer.shard_overrides['linkedin'] = json.dumps(tampered_doc).encode('utf-8')
        self.peer.shard_etags['linkedin'] = '"shard-linkedin-tampered"'

        desc3 = self.find_cli('--describe', '/api/v1/linkedin/web_v2/async/get_task_status')
        self.assertNotEqual(desc3['summary_en'], 'TAMPERED')
        self.assertEqual(desc3['catalog']['shard_source'], 'cache')
        self.assertEqual((self.cache_dir / 'platforms' / 'linkedin.json').read_bytes(), valid_cached_bytes)

    def test_record_same_task_pagination_reuses_snapshot_with_zero_metadata_requests(self):
        self.serve_index('live')
        # Page 1 fetches index + pricing + tiktok shard once
        rc1, page1 = self.request_cli({
            'method': 'POST',
            'side_effects': False,
            'path': '/api/v1/tiktok/app/v3/fetch_user_post_videos',
            'body': {'sec_user_id': 'MS4wLjAB_synthetic', 'count': 20, 'max_cursor': 0},
        }, expected_rc=0)
        self.assertEqual(rc1, 0)
        self.assertEqual(page1['status'], 'ok')
        self.assertEqual(page1['catalog']['source'], 'live_200')
        self.assertEqual(page1['catalog']['shard_source'], 'live_200')
        self.assertEqual(len(self.peer.api_calls), 1)

        record_path = Path(page1['record'])
        state = json.loads(record_path.read_text(encoding='utf-8'))
        self.assertIn('catalog_snapshot', state)
        self.assertIn('platform_hashes', state['catalog_snapshot'])
        self.assertIn('tiktok', state['catalog_snapshot']['shards_verified'])

        catalog_count_after_p1 = len(self.peer.catalog_requests)
        pricing_count_after_p1 = len(self.peer.pricing_requests)
        self.assertGreater(catalog_count_after_p1, 0)
        self.assertGreater(pricing_count_after_p1, 0)

        # Page 2 and Page 3 with --record must send ZERO catalog/pricing requests and still validate
        for page_num, cursor in ((2, 1700000000), (3, 1700000100)):
            rc, page_res = self.request_cli({
                'method': 'POST',
                'side_effects': False,
                'path': '/api/v1/tiktok/app/v3/fetch_user_post_videos',
                'body': {'sec_user_id': 'MS4wLjAB_synthetic', 'count': 20, 'max_cursor': cursor},
            }, record=str(record_path), expected_rc=0)
            self.assertEqual(rc, 0)
            self.assertEqual(page_res['status'], 'ok')
            self.assertEqual(page_res['catalog']['source'], 'task_snapshot')
            self.assertEqual(len(self.peer.catalog_requests), catalog_count_after_p1, f'page {page_num}')
            self.assertEqual(len(self.peer.pricing_requests), pricing_count_after_p1, f'page {page_num}')

        self.assertEqual(len(self.peer.api_calls), 3)

        # Invalid parameters on --record are still caught locally with 0 metadata and 0 business calls
        rc_bad, bad = self.request_cli({
            'method': 'POST',
            'side_effects': False,
            'path': '/api/v1/tiktok/app/v3/fetch_user_post_videos',
            'body': {'sec_user_id': 'MS4wLjAB_synthetic', 'count': 'not-an-integer'},
        }, record=str(record_path), expected_rc=1)
        self.assertEqual(rc_bad, 1)
        self.assertEqual(bad['status'], 'invalid_parameters')
        self.assertFalse(bad['sent'])
        self.assertTrue(any('count' in err for err in bad['errors']))
        self.assertEqual(len(self.peer.api_calls), 3)
        self.assertEqual(len(self.peer.catalog_requests), catalog_count_after_p1)

        # Verify diagnostic.json omits bulky platform_hashes when an error report is created
        self.peer.api_responses = [(422, {}, {'error': {'code': 'invalid_input'}})] * 10
        rc_err, err_res = self.request_cli({
            'method': 'POST',
            'side_effects': False,
            'path': '/api/v1/tiktok/app/v3/fetch_user_post_videos',
            'body': {'sec_user_id': 'MS4wLjAB_synthetic', 'count': 20, 'max_cursor': 999},
        }, record=str(record_path))
        self.assertNotEqual(rc_err, 0)
        diag_path = Path(err_res['feedback']['diagnostic'])
        diag_doc = json.loads(diag_path.read_text(encoding='utf-8'))
        self.assertIn('catalog_snapshot', diag_doc)
        self.assertNotIn('platform_hashes', diag_doc['catalog_snapshot'])

    def test_precall_parameter_validation_blocks_invalid_requests_locally(self):
        data_root = self.root / 'data/tikin-social'

        # 1. Missing required parameter (aweme_id)
        rc, res = self.request_cli({
            'method': 'POST',
            'side_effects': False,
            'path': '/api/v1/tiktok/app/v3/fetch_one_video',
            'body': {},
        }, expected_rc=1)
        self.assertEqual(res['status'], 'invalid_parameters')
        self.assertFalse(res['sent'])
        self.assertIn('aweme_id', res['missing_required'])
        self.assertEqual(self.peer.api_calls, [])
        self.assertFalse(data_root.exists())

        # 2. body_mode == 'array' given JSON object instead of array
        rc, res = self.request_cli({
            'method': 'POST',
            'side_effects': False,
            'path': '/api/v1/tiktok/app/v3/fetch_multi_video',
            'body': {'aweme_ids': ['7372484719365098283']},
        }, expected_rc=1)
        self.assertEqual(res['status'], 'invalid_parameters')
        self.assertFalse(res['sent'])
        self.assertEqual(res['body_mode'], 'array')

        # 3. body_mode == 'string?' given object with secret cookie -> blocked AND secret redacted
        secret_cookie = 'super-secret-cookie-value-999'
        rc, res = self.request_cli({
            'method': 'POST',
            'side_effects': False,
            'path': '/api/v1/douyin/web/fetch_query_user',
            'body': {'cookie': secret_cookie},
        }, expected_rc=1)
        self.assertEqual(res['status'], 'invalid_parameters')
        self.assertFalse(res['sent'])
        self.assertEqual(res['body_mode'], 'string?')
        self.assertNotIn(secret_cookie, json.dumps(res, ensure_ascii=False))

        # 4. body_mode == 'none' given array instead of object
        rc, res = self.request_cli({
            'method': 'POST',
            'side_effects': False,
            'path': '/api/v1/tiktok/app/v3/fetch_one_video',
            'body': ['7372484719365098283'],
        }, expected_rc=1)
        self.assertEqual(res['status'], 'invalid_parameters')
        self.assertFalse(res['sent'])

        # 5. Invalid enum value (zhihu/web/fetch_pin_comments order_by: allowed ['score', 'ts'])
        rc, res = self.request_cli({
            'method': 'POST',
            'side_effects': False,
            'path': '/api/v1/zhihu/web/fetch_pin_comments',
            'body': {'pin_id': '123456', 'order_by': 'invalid_sort'},
        }, expected_rc=1)
        self.assertEqual(res['status'], 'invalid_parameters')
        self.assertFalse(res['sent'])
        self.assertTrue(any('order_by' in err and 'score' in err and 'ts' in err for err in res['errors']))

        # 6. Unknown /api/v1/* path while online catalog + live pricing are active
        rc, res = self.request_cli({
            'method': 'POST',
            'side_effects': False,
            'path': '/api/v1/tiktok/app/v3/nonexistent_endpoint',
            'body': {'aweme_id': '123'},
        }, expected_rc=1)
        self.assertEqual(res['status'], 'invalid_parameters')
        self.assertFalse(res['sent'])
        self.assertEqual(res['error_code'], 'unknown_endpoint')

        # Confirm zero business HTTP calls and zero orphan run directories across all 6 interceptions
        self.assertEqual(self.peer.api_calls, [])
        self.assertFalse(data_root.exists())

    def test_legacy_440_get_query_coerces_types_and_sends_unified_post_body(self):
        rc, res = self.request_cli({
            'method': 'GET',
            'side_effects': False,
            'path': '/api/v1/tiktok/app/v3/fetch_user_post_videos',
            'query': {'sec_user_id': 'SEC_LEGACY', 'count': '20', 'max_cursor': '0'},
        }, expected_rc=0)
        self.assertEqual(rc, 0)
        self.assertEqual(res['status'], 'ok')
        self.assertEqual(len(self.peer.api_calls), 1)
        wire_method, wire_path, wire_body = self.peer.api_calls[0]
        self.assertEqual(wire_method, 'POST')
        self.assertEqual(wire_path, '/api/v1/tiktok/app/v3/fetch_user_post_videos')
        self.assertEqual(json.loads(wire_body), {'sec_user_id': 'SEC_LEGACY', 'count': '20', 'max_cursor': '0'})

    def test_offline_fallback_order_cache_then_bundled_fallback(self):
        # Populate cache first from peer
        populated = self.find_cli('--describe', '/api/v1/tiktok/app/v3/fetch_one_video')
        self.assertEqual(populated['catalog']['index_source'], 'live_200')
        self.assertEqual(populated['catalog']['shard_source'], 'live_200')

        dead_port = _free_dead_port()
        dead_env = {
            'TIKIN_CATALOG_BASE_URL': f'http://127.0.0.1:{dead_port}/catalog',
            'TIKIN_PRICING_URL': f'http://127.0.0.1:{dead_port}/api/pricing',
        }

        # Unreachable remote + populated cache -> falls back to cache
        # A fallback cache is scoped to the catalog URL. Simulate an outage of the same source.
        self.peer.index_status = 404
        self.peer.shard_statuses['tiktok'] = 404
        from_cache = self.find_cli('--describe', '/api/v1/tiktok/app/v3/fetch_one_video')
        self.assertEqual(from_cache['catalog']['index_source'], 'cache')
        self.assertEqual(from_cache['catalog']['shard_source'], 'cache')

        # Unreachable remote + empty cache -> falls back to bundled_fallback
        empty_cache = self.root / 'empty-cache'
        from_bundled = self.find_cli(
            '--describe', '/api/v1/tiktok/app/v3/fetch_one_video',
            env_override={**dead_env, 'TIKIN_CATALOG_CACHE_DIR': str(empty_cache)},
        )
        self.assertEqual(from_bundled['catalog']['index_source'], 'bundled_fallback')
        self.assertEqual(from_bundled['catalog']['shard_source'], 'bundled_fallback')

        # Explicit --offline + empty cache -> bundled_fallback with zero network calls
        self.peer.catalog_requests.clear()
        explicit_offline = self.find_cli(
            '--describe', '/api/v1/tiktok/app/v3/fetch_one_video', '--offline',
            env_override={'TIKIN_CATALOG_CACHE_DIR': str(self.root / 'empty-cache-2')},
        )
        self.assertEqual(explicit_offline['catalog']['index_source'], 'bundled_fallback')
        self.assertEqual(explicit_offline['catalog']['shard_source'], 'bundled_fallback')
        self.assertEqual(self.peer.catalog_requests, [])


if __name__ == '__main__':
    unittest.main()

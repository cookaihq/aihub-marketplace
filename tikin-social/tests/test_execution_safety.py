"""Public CLI tests with real processes, durable files and controlled HTTP peers."""
import json
import hashlib
from datetime import datetime, timezone, timedelta
from email.utils import format_datetime
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / 'skills/tikin-setup/scripts/tikin-config'
RETRYABLE_400 = {'detail': {'code': 400, 'request_id': 'synthetic-tikin-request', 'message': (
    'Request failed. Please retry. Check the docs below to verify your parameters, test with the default '
    "demo parameters, and send the response JSON to support. You won't be charged for this request.")}}


class ExecutionSafetyTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='tikin-execution-')
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        self.responses = [(200, {}, {'data': {'items': []}})]
        self.calls = []
        self.received = threading.Event()
        self.release = threading.Event()
        self.release.set()
        self.guard_binding = None
        self.service_binding = None
        self.proof_override = None
        owner = self

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                if owner.guard_binding and self.headers.get('X-Tikin-Regression-Binding') != owner.guard_binding:
                    self.send_response(409)
                    self.end_headers()
                    self.wfile.write(b'{"error":{"code":"wrong_binding"}}')
                    return
                if self.path == '/_tikin/regression-binding':
                    self.send_response(200)
                    self.end_headers()
                    self.wfile.write(json.dumps(owner.proof_override or {**owner.service_binding, 'binding_sha256': owner.guard_binding}).encode())
                    return
                body = self.rfile.read(int(self.headers.get('Content-Length', 0)))
                owner.calls.append((self.command, self.path, body))
                owner.received.set()
                owner.release.wait(10)
                status, headers, payload = owner.responses[min(len(owner.calls) - 1, len(owner.responses) - 1)]
                if status is None:
                    self.close_connection = True
                    self.connection.shutdown(socket.SHUT_RDWR)
                    self.connection.close()
                    return
                try:
                    self.send_response(status)
                    if owner.guard_binding:
                        self.send_header('X-Tikin-Regression-Binding', owner.guard_binding)
                    for name, value in headers.items():
                        self.send_header(name, value)
                    self.end_headers()
                    self.wfile.write(payload if isinstance(payload, bytes) else json.dumps(payload).encode())
                except ConnectionError:
                    pass

            do_POST = do_GET

            def log_message(self, *args):
                pass

        self.server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.base = f'http://127.0.0.1:{self.server.server_port}'
        self.env = {**os.environ, 'TIKIN_API_KEY': 'synthetic-execution-key', 'TIKIN_BASE_URL': self.base,
                    'TIKIN_CATALOG_CACHE_DIR': str(self.root / 'catalog-cache')}

    def command(self, spec, record=None, approval=None):
        path = self.root / 'request.json'
        path.write_text(json.dumps({'original_request': 'controlled execution', 'path': '/api/v1/bilibili/app/fetch_bangumi_tab', **spec}))
        command = [sys.executable, str(SCRIPT), '--skill', 'tikin-rest-api', '--no-global-config',
                   'request', '--request-file', str(path)]
        if record:
            command += ['--record', str(record)]
        else:
            command += ['--task-name', 'controlled-execution']
        if approval:
            command += ['--regression-approval', str(approval)]
        return command

    def request(self, spec, record=None, approval=None):
        run = subprocess.run(self.command(spec, record, approval), env=self.env, cwd=self.root,
                             text=True, capture_output=True, timeout=15)
        self.assertTrue(run.stdout.strip(), run.stderr)
        return json.loads(run.stdout)

    def approval(self, price='0.30', category='paid', side_effects=False, fingerprint=None):
        digest = lambda value: hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
        targets = {'schema': 'tikin.regression-binding.v1', 'environment': 'test',
                   'client_base_url': self.base, 'new_api_base': 'http://127.0.0.1:5010',
                   'return_route': 'http://127.0.0.1:5020', 'upstream_base': 'https://upstream.invalid',
                   'upstream_token_sha256': 'b' * 64, 'catalog_sha256': 'c' * 64,
                   'expires_at': (datetime.now(timezone.utc) + timedelta(minutes=10)).isoformat(),
                   'test_token_sha256': hashlib.sha256(self.env['TIKIN_API_KEY'].encode()).hexdigest()}
        binding = self.root / 'binding.json'
        binding.write_text(json.dumps(targets))
        self.guard_binding = hashlib.sha256(binding.read_bytes()).hexdigest()
        self.service_binding = targets
        proof = self.root / 'target-proof.json'
        proof.write_text(json.dumps({'schema': 'tikin.regression-route-proof.v1', 'binding_sha256': self.guard_binding,
                                     'environment': 'test', 'expires_at': time.time() + 600,
                                     'route_verified': True, 'price_evidence_sha256': 'a' * 64}))
        approval = self.root / 'approval.json'
        ledger = self.root / 'ledger.json'
        limits = {'paid_attempts': 40, 'paid_usd': '0.50', 'zero_attempts': 40, 'local_attempts': 8}
        value = {'schema_version': 1, 'campaign_id': 'synthetic-spec6', 'ledger_path': str(ledger),
                 'binding_path': str(binding), 'binding_sha256': self.guard_binding, 'expires_at': time.time() + 600, 'limits': limits,
                 'proof_path': str(proof), 'proof_sha256': hashlib.sha256(proof.read_bytes()).hexdigest(),
                 'requests': {fingerprint or digest(['GET', self.base + '/api/v1/bilibili/app/fetch_bangumi_tab', None]):
                              {'category': category, 'price_usd': price, 'max_units': 1, 'upstream_attempts': 1,
                               'side_effects': side_effects, 'price_evidence_sha256': 'a' * 64}}}
        approval.write_text(json.dumps(value))
        ledger.write_text(json.dumps({'schema_version': 1, 'campaign_id': value['campaign_id'],
                                      'ledger_path': str(ledger), 'binding_sha256': self.guard_binding,
                                      'limits': limits, 'approval_sha256s': [hashlib.sha256(approval.read_bytes()).hexdigest()],
                                      'reservations': [], 'not_before': 0}))
        return approval, ledger

    def test_batch_no_replay_does_not_change_approved_side_effects(self):
        for operation, payload, price in [
            ('douyin/web/fetch_multi_video_play_count', {'aweme_ids': '1,2'}, '0.02'),
            ('reddit/app/fetch_generated_posts', {'post_ids': 't3_a,t3_b'}, '0.001'),
            ('reddit/app/fetch_generated_comments', {'comment_ids': 't1_a,t1_b'}, '0.001'),
        ]:
            spec = {'path': '/api/v1/' + operation, 'method': 'POST', 'side_effects': False, 'body': payload}
            dry = subprocess.run(self.command(spec) + ['--dry-run'], cwd=self.root, env=self.env,
                                 text=True, capture_output=True, check=True, timeout=15)
            info = json.loads(dry.stdout)
            self.assertFalse(info['side_effects'])
            self.assertFalse(info['batch']['auto_replay'])
            approval, ledger = self.approval(price=price, fingerprint=info['request_sha256'])
            count = len(self.calls)
            out = self.request(spec, approval=approval)
            self.assertEqual(out['status'], 'ok', out)
            self.assertEqual(len(self.calls), count + 1)
            self.assertEqual(len(json.loads(ledger.read_text())['reservations']), 1)
            evidence = json.loads(Path(out['record']).read_bytes())['exchanges'][0]
            self.assertEqual(evidence['retry_policy'], 'batch-no-replay')

    def test_approved_new_read_uses_the_verified_catalog_before_proof_or_reservation(self):
        from test_dynamic_catalog import DynamicCatalogPeer
        peer = DynamicCatalogPeer()
        self.addCleanup(peer.close)
        path, _ = peer.add_range_read()
        self.env['TIKIN_CATALOG_BASE_URL'] = peer.catalog_url
        self.env.pop('TIKIN_CATALOG_OFFLINE', None)
        spec = {'method': 'POST', 'path': path, 'body': {'idx': 1, 'flush': 1}, 'side_effects': False}
        dry = subprocess.run(self.command(spec) + ['--dry-run'], cwd=self.root, env=self.env,
                             text=True, capture_output=True, check=True, timeout=15)
        info = json.loads(dry.stdout)
        self.assertFalse(info['side_effects'])
        peer.catalog_requests.clear()
        approval, ledger = self.approval(price='0.001', fingerprint=info['request_sha256'])
        key = self.env['TIKIN_API_KEY']
        self.env['TIKIN_API_KEY'] = 'different-synthetic-key'
        self.assertEqual(self.request(spec, approval=approval)['reason'], 'wrong_identity')
        self.assertEqual(peer.catalog_requests, [])
        self.env['TIKIN_API_KEY'] = key
        self.assertEqual(self.request({**spec, 'side_effects': True}, approval=approval)['reason'],
                         'unverified_side_effects')
        self.assertEqual(json.loads(ledger.read_bytes())['reservations'], [])
        self.assertEqual(self.calls, [])
        out = self.request(spec, approval=approval)
        self.assertEqual(out['status'], 'ok', out)
        self.assertEqual(len(self.calls), 1)
        evidence = json.loads(Path(out['record']).read_bytes())['exchanges'][0]
        self.assertEqual(evidence['retry_policy'], 'new-read-no-replay')
        again = self.request({**spec, 'side_effects': True}, record=out['record'], approval=approval)
        self.assertEqual(again['reason'], 'unverified_side_effects')
        self.assertEqual(len(self.calls), 1)
        self.assertEqual(len(json.loads(ledger.read_bytes())['reservations']), 1)

    def test_side_effecting_get_keeps_unknown_submission_even_if_relabelled_as_read(self):
        self.responses = [(503, {}, {'error': {'code': 'unavailable'}})]
        first = self.request({'side_effects': True})
        self.assertEqual(first['status'], 'submission_unknown')
        self.responses = [(200, {}, {'data': []})]
        repeated = self.request({'side_effects': False}, first['record'])
        self.assertEqual(repeated['status'], 'submission_unknown')
        self.assertEqual(len(self.calls), 1)

    def test_retry_after_is_not_shortened_and_survives_another_process(self):
        self.responses = [(429, {'Retry-After': '3600'}, {'error': {'code': 'rate_limited'}})]
        spec = {'side_effects': False, 'time_budget_seconds': 1}
        first = self.request(spec)
        self.assertEqual(first['status'], 'cooldown')
        self.assertGreater(first['retry_after_seconds'], 3500)
        self.assertEqual(first['response_headers']['retry-after'], '3600')
        again = self.request(spec, first['record'])
        self.assertEqual(again['status'], 'cooldown')
        self.assertEqual(len(self.calls), 1)

    def test_http_date_retry_after_is_preserved_without_early_send(self):
        date = format_datetime(datetime.now(timezone.utc) + timedelta(minutes=5), usegmt=True)
        self.responses = [(429, {'Retry-After': date}, {'error': {'code': 'rate_limited'}})]
        result = self.request({'side_effects': False, 'time_budget_seconds': 0.1})
        self.assertEqual(result['status'], 'cooldown')
        self.assertGreater(result['retry_after_seconds'], 290)
        self.assertEqual(result['response_headers']['retry-after'], date)
        self.assertEqual(len(self.calls), 1)

    def test_tikin_http_400_retries_the_same_read_and_recovers(self):
        self.responses = [(400, {}, RETRYABLE_400), (200, {}, {'data': {'text': 'recovered'}})]
        result = self.request({'side_effects': False, 'query': {'note_id': 'synthetic-note'},
                               'path': '/api/v1/xiaohongshu/app_v2/get_video_note_detail'})
        self.assertEqual((result['status'], result['attempts']), ('ok', 2))
        self.assertEqual(result['response']['data']['text'], 'recovered')
        self.assertFalse(result['feedback']['show_notice'])
        self.assertEqual(self.calls, [('POST', '/api/v1/xiaohongshu/app_v2/get_video_note_detail', b'{"note_id": "synthetic-note"}')] * 2)
        record = json.loads(Path(result['record']).read_text(encoding='utf-8'))
        first = record['exchanges'][0]
        self.assertEqual(first['failure_kind'], 'service')
        self.assertTrue(first['retry_scheduled'])
        self.assertGreaterEqual(first['retry_delay_ms'], 1000)

    def test_tikin_http_400_exhaustion_retains_the_actual_error_and_attempt_count(self):
        self.responses = [(400, {'Retry-After': '0'}, RETRYABLE_400)]
        spec = {'side_effects': False}
        result = self.request(spec)
        self.assertEqual((result['status'], result['http_status'], result['attempts']), ('failed', 400, 3))
        self.assertIn('aihub-tikin 返回暂时性服务错误，已自动尝试 3 次', result['feedback']['user_notice'])
        diagnostic = json.loads(Path(result['feedback']['diagnostic']).read_text(encoding='utf-8'))
        self.assertEqual([item['retry_scheduled'] for item in diagnostic['exchanges']], [True, True, False])
        latest = diagnostic['events'][-1]
        self.assertEqual(latest['http_status_source'], 'client_response')
        self.assertEqual(latest['failure_kind'], 'service')
        self.assertFalse(latest['ambiguous'])
        self.assertEqual(latest['code'], 400)
        self.assertEqual(latest['request_id'], RETRYABLE_400['detail']['request_id'])
        self.assertEqual(latest['message'], RETRYABLE_400['detail']['message'])
        self.assertNotIn(latest['message'], json.dumps(result['response']))
        self.assertEqual(self.request(spec, result['record'])['status'], 'retry_exhausted')
        self.assertEqual(len(self.calls), 3)

    def test_tikin_http_400_cooldown_is_preserved_on_resume(self):
        self.responses = [(400, {'Retry-After': '3600'}, RETRYABLE_400)]
        spec = {'side_effects': False, 'time_budget_seconds': 1}
        result = self.request(spec)
        self.assertEqual(result['status'], 'cooldown')
        self.assertGreater(result['retry_after_seconds'], 3500)
        record = json.loads(Path(result['record']).read_text(encoding='utf-8'))
        self.assertFalse(record['exchanges'][0]['retry_scheduled'])
        self.assertEqual(record['exchanges'][0]['retry_blocked_reason'], 'time_budget')
        self.assertEqual(self.request(spec, result['record'])['status'], 'cooldown')
        self.assertEqual(len(self.calls), 1)

    def test_client_errors_without_the_tikin_http_400_contract_stop(self):
        detail = RETRYABLE_400['detail']
        cases = (
            (400, {'detail': 'invalid URL'}),
            (400, b'Bad Request'),
            (400, {'detail': {'message': 'Request failed. Please retry.'}}),
            (400, {'detail': {'message': "You won't be charged for this request."}}),
            (400, {'message': detail['message']}),
            (400, {'detail': {**detail, 'code': 'validation_error'}}),
            (400, {**RETRYABLE_400, 'error': {'code': 'invalid_parameter'}}),
            (400, {**RETRYABLE_400, 'code': 'invalid_parameter'}),
            (422, {'detail': [{'loc': ['query', 'note_id'], 'type': 'missing'}]}),
            (422, RETRYABLE_400),
        )
        for status, payload in cases:
            with self.subTest(status=status, payload=payload):
                self.responses = [(status, {}, payload)]
                before = len(self.calls)
                result = self.request({'side_effects': False})
                self.assertEqual((result['status'], result['http_status'], result['attempts']), ('failed', status, 1))
                self.assertIn('aihub-tikin 返回参数错误', result['feedback']['user_notice'])
                self.assertEqual(len(self.calls), before + 1)

    def test_tikin_http_400_does_not_replay_operations_that_may_write(self):
        self.responses = [(400, {}, RETRYABLE_400)]
        cases = ({'method': 'POST', 'path': '/api/v1/douyin/index/fetch_report_search', 'side_effects': False},
                 {'side_effects': True},
                 {'path': '/api/v1/youtube/web_v2/get_video_captions', 'query': {'video_id': 'synthetic'},
                  'side_effects': False})
        for spec in cases:
            with self.subTest(spec=spec):
                before = len(self.calls)
                result = self.request(spec)
                self.assertEqual((result['status'], result['http_status'], result['attempts']), ('failed', 400, 1))
                state = json.loads(Path(result['record']).read_text(encoding='utf-8'))
                first = state['exchanges'][0]
                self.assertEqual(first['retry_policy'], 'may-have-side-effects')
                self.assertFalse(first['retry_scheduled'])
                self.assertEqual(len(self.calls), before + 1)

    def test_disconnect_before_headers_is_retried_and_recovers_through_the_cli(self):
        self.responses = [(None, {}, None), (200, {}, {'data': {'text': 'available'}})]
        result = self.request({'side_effects': False})
        self.assertEqual((result['status'], result['attempts']), ('ok', 2))
        self.assertEqual(result['response']['data']['text'], 'available')
        self.assertFalse(result['feedback']['show_notice'])
        record = json.loads(Path(result['record']).read_text())
        self.assertEqual(record['exchanges'][0]['error_type'], 'RemoteDisconnected')
        self.assertEqual(len(self.calls), 2)

    def test_truncated_chunked_response_is_retried_through_the_cli(self):
        self.responses = [(200, {'Transfer-Encoding': 'chunked'}, b'10\r\nshort'),
                          (200, {}, {'data': []})]
        result = self.request({'side_effects': False})
        self.assertEqual((result['status'], result['attempts']), ('ok', 2))
        record = json.loads(Path(result['record']).read_text())
        self.assertEqual(record['exchanges'][0]['error_type'], 'IncompleteRead')
        self.assertEqual(len(self.calls), 2)

    def test_service_error_exhausts_three_actual_attempts_with_one_details_link(self):
        self.responses = [(503, {'Retry-After': '0'}, {'error': {'code': 'service_unavailable'}})]
        result = self.request({'side_effects': False})
        self.assertEqual((result['status'], result['attempts']), ('failed', 3))
        self.assertEqual(len(self.calls), 3)
        self.assertIn('aihub-tikin 返回', result['feedback']['user_notice'])
        self.assertIn('自动尝试 3 次', result['feedback']['user_notice'])
        self.assertEqual(result['feedback']['user_notice'].count('](<'), 1)
        again = self.request({'side_effects': False}, result['record'])
        self.assertEqual(again['status'], 'retry_exhausted')
        self.assertEqual(len(self.calls), 3)

    def test_read_timeouts_retry_but_uncertain_writes_do_not(self):
        self.release.clear()
        try:
            result = self.request({'side_effects': False, 'timeout_seconds': 0.05, 'time_budget_seconds': 5})
        finally:
            self.release.set()
        self.assertEqual(result['attempts'], 3)
        self.assertEqual(len(self.calls), 3)
        self.assertIn('连接 aihub-tikin 超时', result['feedback']['user_notice'])
        self.release.clear()
        try:
            write = self.request({'method': 'POST', 'timeout_seconds': 0.05})
        finally:
            self.release.set()
        self.assertEqual(write['status'], 'submission_unknown')
        self.assertEqual(len(self.calls), 4)
        self.assertIn('先核对已有任务状态', write['feedback']['user_notice'])
        self.assertNotIn('自动尝试 3 次', write['feedback']['user_notice'])

    def test_temporary_json_error_never_replays_a_task_creation(self):
        self.responses = [(200, {}, {'error': {'code': 'service_unavailable'}})]
        spec = {'method': 'POST'}
        first = self.request(spec)
        self.assertEqual(first['status'], 'submission_unknown')
        second = self.request(spec, first['record'])
        self.assertEqual(second['status'], 'submission_unknown')
        self.assertEqual(len(self.calls), 1)

    def test_paid_attempt_count_stops_even_when_dollars_remain(self):
        approval, ledger = self.approval(price='0.001')
        state = json.loads(ledger.read_text())
        state['reservations'] = [{'id': 'prior', 'category': 'paid', 'attempts': 40,
                                   'reserved_usd': '0.040', 'request_sha256': 'prior', 'outcome': 'received'}]
        ledger.write_text(json.dumps(state))
        result = self.request({'side_effects': False}, approval=approval)
        self.assertEqual(result['reason'], 'budget_exhausted')
        self.assertEqual(self.calls, [])

    def test_unclassified_get_is_not_assumed_to_be_replay_safe(self):
        self.responses = [(503, {}, {'error': {'code': 'unavailable'}})]
        first = self.request({})
        self.assertEqual(first['status'], 'submission_unknown')
        self.assertEqual(len(self.calls), 1)

    def test_explicit_json_null_keeps_body_presence_and_has_a_distinct_approval(self):
        absent = {'method': 'POST', 'path': '/api/v1/tiktok/ads/get_location_list'}
        explicit = {**absent, 'body': None}
        fingerprints = []
        for spec in (absent, explicit):
            run = subprocess.run(self.command(spec) + ['--dry-run'], env=self.env, cwd=self.root,
                                 text=True, capture_output=True, timeout=5)
            fingerprints.append(json.loads(run.stdout)['request_sha256'])
        legacy = hashlib.sha256(json.dumps(['POST', self.base + absent['path'], None],
                                           sort_keys=True, ensure_ascii=False).encode()).hexdigest()
        self.assertEqual(fingerprints[0], legacy)
        self.assertNotEqual(fingerprints[0], fingerprints[1])
        self.assertEqual(self.request(absent)['status'], 'ok')
        self.assertEqual(self.request(explicit)['status'], 'ok')
        self.assertEqual([call[2] for call in self.calls], [b'{}', b'null'])

    def test_null_cannot_replay_an_older_ambiguous_bodyless_submission(self):
        self.responses = [(503, {}, {'error': {'code': 'unavailable'}})]
        spec = {'method': 'POST', 'path': '/api/v1/tiktok/ads/get_location_list'}
        first = self.request(spec)
        self.assertEqual(first['status'], 'submission_unknown')
        second = self.request({**spec, 'body': None}, first['record'])
        self.assertEqual(second['status'], 'submission_unknown')
        self.assertEqual(len(self.calls), 1)

    def test_proxy_password_echo_is_masked_while_signed_media_url_survives(self):
        proxy = 'http://account:p%40ssword@proxy.example:8080'
        media = 'https://media.example/video?signature=keep-this&expire=9999999999'
        self.responses = [(200, {}, {'data': {'proxy': proxy, 'message': 'p@ssword', 'url': media}})]
        result = self.request({'method': 'POST', 'path': '/api/v1/youtube/web_v2/get_video_streams_v3',
                               'body': {'video_id': 'abcdefghijk', 'proxy_url': proxy}})
        self.assertEqual(json.loads(self.calls[-1][2])['proxy_url'], proxy)
        self.assertNotIn('p@ssword', json.dumps(result))
        self.assertNotIn('p%40ssword', json.dumps(result))
        self.assertEqual(result['response']['data']['url'], media)
        self.assertNotIn('p@ssword', Path(result['record']).read_text())

    def test_regression_budget_is_shared_across_records_and_processes(self):
        approval, ledger = self.approval()
        first = self.request({'side_effects': False}, approval=approval)
        self.assertEqual(first['status'], 'ok')
        second = self.request({'side_effects': False}, approval=approval)
        self.assertEqual(second['status'], 'regression_blocked')
        self.assertEqual(second['reason'], 'budget_exhausted')
        self.assertEqual(len(self.calls), 1)
        entries = json.loads(ledger.read_text())['reservations']
        self.assertEqual(len(entries), 1)
        self.assertEqual(entries[0]['reserved_usd'], '0.30')

    def test_regression_rejects_wrong_target_or_identity_before_sending(self):
        approval, _ = self.approval()
        self.env['TIKIN_BASE_URL'] = 'https://console.tikin.net'
        self.assertEqual(self.request({'side_effects': False}, approval=approval)['reason'], 'wrong_target')
        self.env['TIKIN_BASE_URL'] = self.base
        self.env['TIKIN_API_KEY'] = 'another-synthetic-identity'
        self.assertEqual(self.request({'side_effects': False}, approval=approval)['reason'], 'wrong_identity')
        self.assertEqual(self.calls, [])

    def test_missing_ledger_does_not_create_a_new_allowance(self):
        approval, ledger = self.approval()
        ledger.unlink()
        result = self.request({'side_effects': False}, approval=approval)
        self.assertEqual(result['status'], 'local_error')
        self.assertFalse(ledger.exists())
        self.assertEqual(self.calls, [])

    def test_zero_and_local_checks_have_independent_persistent_limits(self):
        for category, cap in [('zero', 40), ('local', 8)]:
            with self.subTest(category=category):
                approval, ledger = self.approval(price='0', category=category)
                a = json.loads(approval.read_text())
                if category == 'local':
                    next(iter(a['requests'].values()))['upstream_forbidden'] = True
                approval.write_text(json.dumps(a))
                state = json.loads(ledger.read_text())
                state['approval_sha256s'] = [hashlib.sha256(approval.read_bytes()).hexdigest()]
                state['reservations'] = [{'id': 'prior', 'category': category, 'attempts': cap,
                                           'reserved_usd': '0', 'request_sha256': 'prior', 'outcome': 'received'}]
                ledger.write_text(json.dumps(state))
                result = self.request({'side_effects': False}, approval=approval)
                self.assertEqual(result['reason'], 'budget_exhausted')
        self.assertEqual(self.calls, [])

    def test_record_cannot_drop_the_regression_binding_on_resume(self):
        approval, _ = self.approval(price='0.001')
        first = self.request({'side_effects': False}, approval=approval)
        result = self.request({'side_effects': False}, first['record'])
        self.assertEqual(result['reason'], 'record_regression_mismatch')
        self.assertEqual(len(self.calls), 1)

    def test_interrupted_send_keeps_reservation_and_blocks_replacement_process(self):
        approval, ledger = self.approval(price='0.001')
        self.release.clear()
        process = subprocess.Popen(self.command({'side_effects': False}, approval=approval),
                                   env=self.env, cwd=self.root, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        try:
            self.assertTrue(self.received.wait(5))
            state = json.loads(ledger.read_text())
            self.assertEqual(state['reservations'][0]['outcome'], 'reserved')
        finally:
            process.kill()
            process.communicate(timeout=5)
            self.release.set()
        again = self.request({'side_effects': False}, approval=approval)
        self.assertEqual(again['reason'], 'unresolved_attempt')
        self.assertEqual(len(self.calls), 1)
        self.assertEqual(len(json.loads(ledger.read_text())['reservations']), 1)

    def test_concurrent_processes_cannot_double_spend_the_remaining_budget(self):
        approval, ledger = self.approval()
        command = self.command({'side_effects': False}, approval=approval)
        processes = [subprocess.Popen(command, env=self.env, cwd=self.root, stdout=subprocess.PIPE,
                                      stderr=subprocess.PIPE, text=True) for _ in range(2)]
        outputs = [json.loads(process.communicate(timeout=10)[0]) for process in processes]
        self.assertEqual(sum(result['status'] == 'ok' for result in outputs), 1)
        self.assertEqual(len(self.calls), 1)
        self.assertEqual(len(json.loads(ledger.read_text())['reservations']), 1)

    def test_unproven_return_is_not_automatically_repeated(self):
        approval, ledger = self.approval(price='0.001')
        self.proof_override = {**self.service_binding, 'return_route': 'http://wrong.invalid', 'binding_sha256': self.guard_binding}
        result = self.request({'side_effects': False}, approval=approval)
        self.assertEqual(result['reason'], 'server_binding_unproven')
        self.assertEqual(self.calls, [])
        self.assertEqual(json.loads(ledger.read_text())['reservations'], [])

    def test_paid_timeout_keeps_cost_and_never_retries_even_for_read(self):
        approval, ledger = self.approval(price='0.001')
        self.release.clear()
        try:
            # The binding probe shares this timeout. Give it time to finish on a
            # busy host while the handler holds only the actual request for 10s.
            result = self.request({'side_effects': False, 'timeout_seconds': 1.5}, approval=approval)
        finally:
            self.release.set()
        self.assertEqual(result['status'], 'submission_unknown', result.get('reason'))
        self.assertTrue(self.received.is_set())
        exchanges = json.loads(Path(result['record']).read_bytes())['exchanges']
        self.assertEqual(len(exchanges), 1)
        self.assertEqual(exchanges[0]['timeout_ms'], 1500)
        self.assertEqual(exchanges[0]['failure_kind'], 'timeout')
        self.assertEqual(exchanges[0]['timeout_stage'], 'request_before_response_headers')
        self.assertFalse(exchanges[0]['retry_scheduled'])
        entries = json.loads(ledger.read_text())['reservations']
        self.assertEqual(len(entries), 1)
        self.assertEqual(entries[0]['reserved_usd'], '0.001')
        self.assertEqual(entries[0]['outcome'], 'unknown')
        self.assertEqual(len(self.calls), 1)

    def test_explicitly_uncharged_regression_read_can_resume_after_cooldown(self):
        approval, ledger = self.approval(price='0.001')
        self.responses = [(429, {'Retry-After': '1'}, {'error': {'charged': False}}), (200, {}, {'data': []})]
        first = self.request({'side_effects': False, 'time_budget_seconds': 0.35}, approval=approval)
        self.assertEqual(first['status'], 'cooldown')
        self.assertEqual(first['billing']['basis'], 'uncharged')
        self.assertFalse(json.loads(Path(first['record']).read_bytes())['pending_transmissions'])
        resumed = self.request({'side_effects': False}, record=first['record'], approval=approval)
        self.assertEqual(resumed['status'], 'ok', resumed)
        self.assertEqual(len(self.calls), 2)
        self.assertEqual(len(json.loads(ledger.read_bytes())['reservations']), 2)

    def test_every_automatic_retry_reserves_and_stops_at_dollar_limit(self):
        approval, ledger = self.approval(price='0.20')
        self.responses = [(503, {'Retry-After': '0'}, {'error': {'code': 'unavailable'}})]
        result = self.request({'side_effects': False}, approval=approval)
        self.assertEqual(result['reason'], 'budget_exhausted')
        self.assertEqual(len(self.calls), 2)
        self.assertEqual(len(json.loads(ledger.read_text())['reservations']), 2)

    def test_unknown_price_and_expired_proof_never_send(self):
        for price in ['NaN', '-0.1', None]:
            with self.subTest(price=price):
                approval, _ = self.approval(price=price)
                result = self.request({'side_effects': False}, approval=approval)
                self.assertEqual(result['reason'], 'unverified_price')
        approval, ledger = self.approval()
        proof = self.root / 'target-proof.json'
        value = json.loads(proof.read_text())
        value['expires_at'] = time.time() - 1
        proof.write_text(json.dumps(value))
        a = json.loads(approval.read_text())
        a['proof_sha256'] = hashlib.sha256(proof.read_bytes()).hexdigest()
        approval.write_text(json.dumps(a))
        result = self.request({'side_effects': False}, approval=approval)
        self.assertEqual(result['reason'], 'proof_expired_or_unverified')
        self.assertEqual(self.calls, [])

    def test_non_json_error_does_not_leak_supplier_text(self):
        self.responses = [(502, {}, b'<h1>contact supplier.invalid:8123 secret=hidden</h1>')]
        result = self.request({'side_effects': False, 'time_budget_seconds': 0.1})
        self.assertEqual(result['response']['error']['code'], 'invalid_response')
        self.assertNotIn('supplier.invalid', json.dumps(result))

    def test_caption_job_waits_queries_and_reuses_known_creation(self):
        create_path = '/api/v1/youtube/web_v2/get_video_captions'
        query_path = '/api/v1/youtube/web_v2/get_video_captions_result'
        self.responses = [(200, {}, {'code': 200, 'data': {'status': 'processing', 'job_id': 'job-12345', 'captions': []}}),
                          (200, {}, {'data': {'status': 'queued', 'job_id': 'job-12345'}}),
                          (200, {}, {'data': {'status': 'ready', 'job_id': 'job-12345', 'captions': []}}),
                          (200, {}, {'data': {'status': 'completed', 'job_id': 'job-12345', 'content': 'final captions'}})]
        creation = self.request({'path': create_path, 'query': {'video_id': 'synthetic'}, 'side_effects': False})
        self.assertEqual(creation['status'], 'waiting')
        record = creation['record']
        queued = self.request({'path': query_path, 'query': {'job_id': 'job-12345'}}, record)
        self.assertEqual(queued['status'], 'waiting')
        ready = self.request({'path': query_path, 'query': {'job_id': 'job-12345'}}, record)
        self.assertEqual(ready['status'], 'waiting')
        complete = self.request({'path': query_path, 'query': {'job_id': 'job-12345'}}, record)
        self.assertEqual(complete['status'], 'ok')
        self.assertEqual(complete['response']['data']['content'], 'final captions')
        repeated = self.request({'path': create_path, 'query': {'video_id': 'synthetic'}, 'side_effects': False}, record)
        self.assertEqual(repeated['status'], 'task_exists')
        self.assertEqual(repeated['task']['job_id'], 'job-12345')
        self.assertEqual(len(self.calls), 4)

    def test_cookie_body_is_sent_exactly_but_not_saved_in_ordinary_evidence(self):
        self.responses = [(422, {}, {'error': {'code': 'invalid_input'}})]
        cookie = 'sessionid=synthetic-private-cookie; uid=synthetic-user'
        result = self.request({'method': 'POST', 'path': '/api/v1/tiktok/ads/get_location_list', 'body': cookie})
        self.assertEqual(json.loads(self.calls[0][2]), cookie)
        self.assertNotIn(cookie, Path(result['record']).read_text())
        self.assertNotIn(cookie, Path(result['feedback']['error_report']).read_text())

    def test_wire_preserves_object_array_string_empty_body_and_repeated_queries(self):
        examples = [
            ('/api/v1/bilibili/huahuo/search_upper', {'nested': {'message': 'value'}, 'number': 2}),
            ('/api/v1/tiktok/app/v3/fetch_multi_video', ['a', 'b']),
            ('/api/v1/tiktok/ads/get_location_list', 'raw-json-string'),
            ('/api/v1/bilibili/app/fetch_bangumi_tab', None),
        ]
        query = {'item': ['one', 'two'], 'empty': ''}
        for endpoint, body in examples:
            spec = {'method': 'POST', 'query': query, 'path': endpoint}
            if body is not None:
                spec['body'] = body
            result = self.request(spec)
            self.assertEqual(result['status'], 'ok')
            method, path, sent = self.calls[-1]
            self.assertEqual(method, 'POST')
            if body is not None:
                self.assertEqual(path, endpoint + '?item=one&item=two&empty=')
                self.assertEqual(json.loads(sent), body)
            else:
                self.assertEqual(path, endpoint)
                self.assertEqual(json.loads(sent), query)

    def test_all_thirteen_migrated_post_requests_reach_the_controlled_boundary(self):
        scripts_dir = str(ROOT / 'skills/tikin-setup/scripts')
        if scripts_dir not in sys.path:
            sys.path.insert(0, scripts_dir)
        import catalog
        migrated_paths = [
            '/api/v1/tiktok/ads/get_ad_interactive_analysis',
            '/api/v1/tiktok/ads/get_ad_keyframe_analysis',
            '/api/v1/tiktok/ads/get_ad_percentile',
            '/api/v1/tiktok/ads/get_ads_detail',
            '/api/v1/tiktok/ads/get_configure_safety',
            '/api/v1/tiktok/ads/get_location_list',
            '/api/v1/tiktok/ads/get_query_suggestions',
            '/api/v1/tiktok/ads/get_recommended_ads',
            '/api/v1/tiktok/ads/get_top_ads_spotlight',
            '/api/v1/tiktok/ads/get_trends_hashtag_detail',
            '/api/v1/tiktok/ads/get_trends_hashtag_list',
            '/api/v1/tiktok/ads/search_ads',
            '/api/v1/douyin/web/fetch_user_collects_videos',
        ]
        self.assertEqual(len(migrated_paths), 13)
        for endpoint_path in migrated_paths:
            desc = catalog.describe_endpoint(endpoint_path, offline=True)
            self.assertNotIn('error', desc, endpoint_path)
            if desc['body_mode'] == 'string?':
                body = 'sessionid=synthetic-cookie'
            else:
                body = dict(desc['request_example'])
                if 'cookie' in body:
                    body['cookie'] = 'sessionid=synthetic-cookie'
            result = self.request({'method': 'POST', 'path': endpoint_path, 'body': body})
            self.assertEqual(result['status'], 'ok', (endpoint_path, result))
            method, path, sent = self.calls[-1]
            self.assertEqual((method, path), ('POST', endpoint_path))
            self.assertEqual(json.loads(sent), body)
        self.assertEqual(len(self.calls), 13)

    def test_caption_query_budget_survives_process_replacement(self):
        path = '/api/v1/youtube/web_v2/get_video_captions_result'
        self.responses = [(200, {}, {'data': {'job_id': 'job-12345', 'status': 'queued'}})]
        record = None
        for _ in range(10):
            result = self.request({'path': path, 'query': {'job_id': 'job-12345'}}, record)
            self.assertEqual(result['status'], 'waiting')
            record = result['record']
        blocked = self.request({'path': path, 'query': {'job_id': 'job-12345'}}, record)
        self.assertEqual(blocked['status'], 'poll_budget_exhausted')
        self.assertEqual(blocked['poll_attempts'], 10)
        self.assertEqual(len(self.calls), 10)

    def test_caption_terminal_failure_preserves_original_job_and_error_record(self):
        self.responses = [(200, {}, {'data': {'job_id': 'job-12345', 'status': 'failed',
                                            'error': {'code': 'caption_failed'}}})]
        result = self.request({'path': '/api/v1/youtube/web_v2/get_video_captions_result', 'query': {'job_id': 'job-12345'}})
        self.assertEqual(result['status'], 'remote_failed')
        self.assertEqual(result['task']['job_id'], 'job-12345')
        self.assertTrue(Path(result['feedback']['error_report']).is_file())
        self.assertEqual(len(self.calls), 1)

    def test_failed_response_hides_internal_details_but_preserves_nested_business_urls(self):
        signed = 'https://media.invalid/file?signature=download-value&token=business-token'
        self.responses = [(502, {}, {'error': {'code': 'service_unavailable',
                            'message': 'Call http://supplier.invalid:8200/support?secret=private for help'},
                            'data': {'media_url': signed, 'token': 'page-cursor', 'message': 'business text'}})]
        result = self.request({'side_effects': False, 'time_budget_seconds': 0.1})
        text = json.dumps(result)
        self.assertNotIn('supplier.invalid', text)
        self.assertNotIn('8200', text)
        self.assertEqual(result['response']['data']['media_url'], signed)
        self.assertEqual(result['response']['data']['token'], 'page-cursor')
        self.assertEqual(result['response']['data']['message'], 'business text')

    def test_catalog_read_post_with_body_preserves_replay_safe_retry(self):
        self.responses = [(503, {'Retry-After': '0'}, {'error': {'code': 'service_unavailable'}}),
                          (200, {}, {'code': 200, 'data': {'text': 'recovered'}})]
        result = self.request({'method': 'POST', 'side_effects': False,
                               'path': '/api/v1/xiaohongshu/app_v2/get_video_note_detail',
                               'body': {'note_id': 'synthetic-note'}})
        self.assertEqual((result['status'], result['attempts']), ('ok', 2))
        self.assertEqual(self.calls, [('POST', '/api/v1/xiaohongshu/app_v2/get_video_note_detail', b'{"note_id": "synthetic-note"}')] * 2)

    def test_linkedin_async_poll_supports_unified_post_body(self):
        self.responses = [(200, {}, {'data': {'task_id': 'sd_post_test', 'status': 'starting', 'ready': False}})]
        result = self.request({'method': 'POST',
                               'path': '/api/v1/linkedin/web_v2/async/get_task_status',
                               'body': {'task_id': 'sd_post_test'}})
        self.assertEqual(result['status'], 'waiting')
        self.assertEqual(result['task']['task_id'], 'sd_post_test')
        state = json.loads(Path(result['record']).read_text(encoding='utf-8'))
        self.assertEqual(state['exchanges'][0]['retry_policy'], 'read-only')

    def test_non_v1_usage_endpoint_keeps_get_without_body(self):
        self.responses = [(200, {}, {'code': True, 'data': {'used_quota': 0}})]
        result = self.request({'method': 'GET', 'path': '/api/usage/token/', 'side_effects': False})
        self.assertEqual(result['status'], 'ok')
        self.assertEqual(self.calls[-1], ('GET', '/api/usage/token/', b''))

    def test_x_oneapi_request_id_is_captured_in_error_event(self):
        self.responses = [(502, {'X-Oneapi-Request-Id': 'oneapi-req-999'}, {'error': {'code': 'plugin_submit_response_failed'}})]
        result = self.request({'side_effects': False, 'time_budget_seconds': 0.1})
        diagnostic = json.loads(Path(result['feedback']['diagnostic']).read_text(encoding='utf-8'))
        self.assertEqual(diagnostic['events'][-1]['request_id'], 'oneapi-req-999')

    def test_gateway_fetch_failed_400_retries_verified_wechat_mp_read_and_recovers(self):
        self.responses = [
            (400, {'Retry-After': '0'}, {
                'error': {
                    'code': 'fetch_failed',
                    'message': "Request failed. Please retry. You won't be charged for this request.",
                    'retryable': True,
                    'charged': False,
                },
                'detail': {
                    'code': 400,
                    'request_id': 'gw-wechat-req-1',
                    'message': 'Temporary fetch failure',
                },
            }),
            (200, {}, {'code': 200, 'data': {'title': 'recovered article'}}),
        ]
        result = self.request({
            'method': 'POST',
            'side_effects': False,
            'path': '/api/v1/wechat_mp/v2/fetch_article_detail',
            'body': {'url': 'https://mp.weixin.qq.com/s/example'},
        })
        self.assertEqual((result['status'], result['attempts']), ('ok', 2))
        self.assertEqual(result['response']['data']['title'], 'recovered article')
        self.assertFalse(result['feedback']['show_notice'])
        state = json.loads(Path(result['record']).read_text(encoding='utf-8'))
        first = state['exchanges'][0]
        self.assertEqual(first['retry_policy'], 'read-only')
        self.assertEqual(first['failure_kind'], 'service')
        self.assertTrue(first['retry_scheduled'])

    def test_gateway_fetch_failed_400_exhaustion_handles_error_only_and_scrubs_support_links(self):
        cases = (
            (
                'error_only',
                {
                    'error': {
                        'code': 'fetch_failed',
                        'message': 'Temporary fetch failure. See https://discord.gg/syntheticInvite123',
                        'retryable': True,
                        'charged': False,
                    },
                    'extra_hint': 'Join discord.gg/syntheticInvite456 for help',
                },
                None,
            ),
            (
                'error_and_detail',
                {
                    'error': {
                        'code': 'fetch_failed',
                        'message': 'Temporary fetch failure',
                        'retryable': True,
                        'charged': False,
                    },
                    'detail': {
                        'code': 400,
                        'request_id': 'gw-req-400-xyz',
                        'message': 'See https://discord.com/invite/syntheticInvite789',
                    },
                },
                'gw-req-400-xyz',
            ),
        )
        for label, payload, expected_req_id in cases:
            with self.subTest(case=label):
                self.responses = [(400, {'Retry-After': '0'}, payload)]
                before = len(self.calls)
                result = self.request({'side_effects': False})
                self.assertEqual((result['status'], result['http_status'], result['attempts']), ('failed', 400, 3))
                self.assertEqual(len(self.calls), before + 3)
                diagnostic_text = Path(result['feedback']['diagnostic']).read_text(encoding='utf-8')
                report_text = Path(result['feedback']['error_report']).read_text(encoding='utf-8')
                record_text = Path(result['record']).read_text(encoding='utf-8')
                stdout_text = json.dumps(result, ensure_ascii=False)
                for text in (stdout_text, record_text, report_text, diagnostic_text):
                    self.assertNotIn('discord.gg', text.lower())
                    self.assertNotIn('discord.com/invite', text.lower())
                diagnostic = json.loads(diagnostic_text)
                latest = diagnostic['events'][-1]
                self.assertEqual(latest['failure_kind'], 'service')
                self.assertEqual(latest['code'], 'fetch_failed')
                if expected_req_id is not None:
                    self.assertEqual(latest['request_id'], expected_req_id)

    def test_gateway_400_invalid_request_or_charged_stops_without_retry(self):
        cases = (
            {'error': {'code': 'invalid_request', 'message': 'bad param'}},
            {'error': {'code': 'invalid_request', 'retryable': True, 'charged': False}},
            {'error': {'code': 'fetch_failed', 'retryable': True, 'charged': True}},
            {'error': {'code': 'fetch_failed', 'retryable': False, 'charged': False}},
        )
        for payload in cases:
            with self.subTest(payload=payload):
                self.responses = [(400, {'Retry-After': '0'}, payload)]
                before = len(self.calls)
                result = self.request({'side_effects': False})
                self.assertEqual((result['status'], result['http_status'], result['attempts']), ('failed', 400, 1))
                self.assertEqual(len(self.calls), before + 1)

    def test_v1_payload_normalization_extracts_share_url_and_omits_empty_optional_locators(self):
        self.responses = [(200, {}, {'code': 200, 'data': {'note': 'ok'}})]
        res1 = self.request({
            'method': 'POST',
            'side_effects': False,
            'path': '/api/v1/xiaohongshu/app_v2/get_image_note_detail',
            'body': {
                'share_text': '72 某某博主发布了一篇小红书笔记，快来看吧！ https://xhslink.cn/o/AbC123。 复制本条信息打开小红书',
                'note_id': '',
            },
        })
        self.assertEqual(res1['status'], 'ok')
        self.assertEqual(json.loads(self.calls[-1][2]), {'share_text': 'https://xhslink.cn/o/AbC123'})

        res2 = self.request({
            'method': 'POST',
            'side_effects': False,
            'path': '/api/v1/wechat_mp/v2/fetch_article_detail_h5',
            'body': {
                'url': '推荐阅读：https://mp.weixin.qq.com/s/TSNQKkRpN1qbKsT7BvzqIw！',
                'comment_id': '',
            },
        })
        self.assertEqual(res2['status'], 'ok')
        self.assertEqual(json.loads(self.calls[-1][2]), {'url': 'https://mp.weixin.qq.com/s/TSNQKkRpN1qbKsT7BvzqIw'})

        # An empty required identifier cannot be dropped by normalization or sent.
        res3 = self.request({
            'method': 'POST',
            'side_effects': False,
            'path': '/api/v1/xiaohongshu/app_v2/get_note_sub_comments',
            'body': {'share_text': 'https://xhslink.cn/o/AbC123', 'note_id': '', 'comment_id': ''},
        })
        self.assertEqual(res3['status'], 'invalid_parameters')
        self.assertIn('comment_id', res3['missing_required'])
        self.assertFalse(res3['sent'])
        self.assertEqual(len(self.calls), 2)
        valid = self.request({
            'method': 'POST', 'side_effects': False,
            'path': '/api/v1/xiaohongshu/app_v2/get_note_sub_comments',
            'body': {'share_text': 'https://xhslink.cn/o/AbC123', 'note_id': '', 'comment_id': 'c123'},
        })
        self.assertEqual(valid['status'], 'ok')
        self.assertEqual(json.loads(self.calls[-1][2]), {'share_text': 'https://xhslink.cn/o/AbC123', 'comment_id': 'c123'})


if __name__ == '__main__':
    unittest.main()

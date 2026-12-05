"""Frozen new-operation discovery and controlled request-shape demonstrations."""
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import unittest
from urllib.parse import parse_qs, urlsplit

spec = importlib.util.spec_from_file_location('execution_fixture', Path(__file__).with_name('test_execution_safety.py'))
fixture = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fixture)
ROOT = Path(__file__).resolve().parents[1]
DISCOVERY = ROOT / 'skills/tikin-endpoint-discovery/scripts/tikin-find-endpoint'


class SecondBatchTests(unittest.TestCase):
    setUp = fixture.ExecutionSafetyTests.setUp
    command = fixture.ExecutionSafetyTests.command
    request = fixture.ExecutionSafetyTests.request

    def test_representative_platform_operations_are_discoverable_offline(self):
        cache_dir = str(self.root / 'catalog-cache')
        search = subprocess.run(
            [sys.executable, str(DISCOVERY), 'huahuo', '--platform', 'bilibili', '--limit', '100',
             '--offline', '--json', '--cache-dir', cache_dir],
            text=True, capture_output=True, timeout=15,
        )
        self.assertEqual(search.returncode, 0, search.stderr)
        huahuo = json.loads(search.stdout)['results']
        self.assertEqual(sum('/bilibili/huahuo/' in row['path'] for row in huahuo), 45)

        checks = [
            ('/api/v1/bilibili/huahuo/upper_detail', 'none', False, 0.006),
            ('/api/v1/xiaohongshu/pgy/get_note_components', 'object', True, 0.0),
            ('/api/v1/linkedin/web_v2/async/create_company_profile_task', 'none', True, 0.008),
            ('/api/v1/linkedin/web_v2/async/get_task_status', 'none', False, 0.0),
            ('/api/v1/linkedin/web_v2/async/get_task_result', 'none', False, 0.0),
            ('/api/v1/youtube/web_v2/get_video_streams_v3', 'object', True, 0.003),
            ('/api/v1/threads/web/search_posts', 'none', False, None),
        ]
        for path, body_mode, side_effects, expected_price in checks:
            with self.subTest(path=path):
                run = subprocess.run(
                    [sys.executable, str(DISCOVERY), '--describe', path, '--offline', '--cache-dir', cache_dir],
                    text=True, capture_output=True, timeout=15,
                )
                self.assertEqual(run.returncode, 0, run.stderr)
                output = json.loads(run.stdout)
                self.assertEqual(output['path'], path)
                self.assertEqual(output['method'], 'POST')
                self.assertEqual(output['body_mode'], body_mode)
                self.assertEqual(output['side_effects'], side_effects)
                self.assertEqual(output['catalog']['index_source'], 'bundled_fallback')
                self.assertEqual(output['catalog']['shard_source'], 'bundled_fallback')
                if expected_price is not None:
                    self.assertAlmostEqual(output['price_usd'], expected_price, places=6)
                if path.startswith('/api/v1/linkedin/web_v2/async/'):
                    self.assertEqual(output.get('workflow', {}).get('family'), 'linkedin-async')

    def test_controlled_examples_preserve_each_platforms_request_shape(self):
        examples = [
            ('GET', '/api/v1/bilibili/huahuo/upper_detail', {'upper_mid': 123456}, None),
            ('POST', '/api/v1/bilibili/huahuo/search_upper', {}, {'main_search': '智能手机', 'page': 1, 'region_id': [4, 5], 'price_info': [{'cooperation_type': 1, 'creative_skill': [], 'include_content': [], 'price_min': 100000, 'price_max': '', 'price_right': []}]}),
            ('GET', '/api/v1/bilibili/web/fetch_dynamic_comments', {'oid': '12345', 'pagination_str': '{"offset":"next"}'}, None),
            ('POST', '/api/v1/douyin/search/fetch_video_search_v5', {}, {'keyword': '猫咪', 'offset': 0, 'page': 1, 'search_id': '', 'backtrace': ''}),
            ('POST', '/api/v1/douyin/xingtu_v2/multi_get_item_stats', {}, {'item_ids': ['12345', '67890']}),
            ('GET', '/api/v1/twitter/web/fetch_user_live_status', {'rest_id': '12345'}, None),
            ('POST', '/api/v1/wechat_mp/v2/fetch_article_stats_h5', {}, {'url': 'https://mp.weixin.qq.com/s/example', 'raw': False, 'comment_id': '1234'}),
            ('GET', '/api/v1/weibo/app/fetch_user_following', {'uid': '12345', 'since_id': '1787913903|40'}, None),
            ('POST', '/api/v1/xiaohongshu/pgy/get_content_square', {}, {'biz_type': 1, 'category': '内容类目#美妆', 'date_range': 7, 'page_num': 1}),
            ('POST', '/api/v1/xiaohongshu/pgy/get_live_blogger_list', {}, {'page_num': 2, 'seed': 7654321}),
            ('POST', '/api/v1/xiaohongshu/pgy/get_note_components', {}, {'note_id': 'synthetic-note'}),
            ('POST', '/api/v1/tiktok/ads/get_top_contents_list', {}, {'period_end_timestamp': 1793404800, 'period_dimension': 3, 'country_code': 'US'}),
            ('GET', '/api/v1/threads/web/search_profiles_v2', {'query': 'example'}, None),
            ('GET', '/api/v1/instagram/v3/get_hashtag_posts', {'tag': 'example', 'max_id': 'cursor'}, None),
            ('GET', '/api/v1/linkedin/web_v2/get_post_comments', {'urn': '12345', 'pagination_token': 'cursor'}, None),
        ]
        for method, path, query, body in examples:
            with self.subTest(path=path):
                request = {'method': method, 'path': path, 'query': query}
                if body is not None:
                    request['body'] = body
                result = self.request(request)
                self.assertEqual(result['status'], 'ok')
                actual_method, actual_path, actual_body = self.calls[-1]
                self.assertEqual(actual_method, 'POST')
                self.assertEqual(urlsplit(actual_path).path, path)
                self.assertEqual(urlsplit(actual_path).query, '')
                self.assertEqual(json.loads(actual_body), body if body is not None else query)

    def test_new_ads_optional_cookie_string_never_leaks_into_public_or_local_evidence(self):
        cookie = 'session=synthetic-private-cookie'
        self.responses = [(200, {}, {'data': {'echo': cookie}})]
        result = self.request({'method': 'POST', 'path': '/api/v1/tiktok/ads/get_top_ads_filters', 'body': cookie})
        self.assertEqual(self.calls[-1][2], json.dumps(cookie).encode())
        self.assertNotIn(cookie, json.dumps(result))
        self.assertNotIn(cookie, Path(result['record']).read_text())


if __name__ == '__main__':
    unittest.main()

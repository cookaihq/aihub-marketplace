"""Verify the bundled two-tier fallback catalog and offline discovery CLI contracts."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
DISCOVERY = ROOT / 'skills/tikin-endpoint-discovery/scripts/tikin-find-endpoint'
CATALOG_DIR = ROOT / 'skills/tikin-endpoint-discovery/references/catalog'
INDEX_PATH = CATALOG_DIR / 'index.json'
PLATFORMS_DIR = CATALOG_DIR / 'platforms'
EXPECTED_INDEX_SHA256 = '2f7acfe484c53f53868a9cced66b353f30e5255bf1f612b977f57df3f9494a8e'


class CatalogContractTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='tikin-catalog-contract-')
        self.addCleanup(self.temp.cleanup)
        self.cache_dir = Path(self.temp.name) / 'catalog-cache'

    def run_cli(self, *args: str, expected_rc: int = 0) -> subprocess.CompletedProcess:
        cmd = [sys.executable, str(DISCOVERY), *args, '--offline', '--cache-dir', str(self.cache_dir)]
        result = subprocess.run(cmd, capture_output=True, text=True, timeout=30)
        self.assertEqual(result.returncode, expected_rc, result.stderr or result.stdout)
        return result

    def describe(self, path: str) -> dict:
        result = self.run_cli('--describe', path)
        return json.loads(result.stdout)

    def test_bundled_fallback_catalog_integrity_and_shard_hashes(self):
        raw_index = INDEX_PATH.read_bytes()
        self.assertEqual(hashlib.sha256(raw_index).hexdigest(), EXPECTED_INDEX_SHA256)
        index_doc = json.loads(raw_index.decode('utf-8'))
        self.assertEqual(index_doc['schema_version'], '2.0.0')
        self.assertEqual(len(index_doc['platforms']), 23)
        self.assertEqual(len(index_doc['endpoints']), 1018)

        free_endpoints = [ep for ep in index_doc['endpoints'] if float(ep.get('c', 0.0)) == 0.0]
        self.assertEqual(len(free_endpoints), 6)

        body_modes = {ep.get('bm') for ep in index_doc['endpoints']}
        self.assertTrue({'none', 'object', 'query+object', 'array', 'string?'}.issubset(body_modes))

        shard_files = sorted(PLATFORMS_DIR.glob('*.json'))
        self.assertEqual(len(shard_files), 23)

        total_shard_endpoints = 0
        for pmeta in index_doc['platforms']:
            pid = pmeta['id']
            shard_path = CATALOG_DIR / pmeta['spec_path']
            self.assertTrue(shard_path.is_file(), f'missing shard {shard_path}')
            raw_shard = shard_path.read_bytes()
            self.assertEqual(hashlib.sha256(raw_shard).hexdigest(), pmeta['spec_sha256'], pid)
            self.assertNotIn(b'tikhub', raw_shard.lower(), f'vendor leak in {shard_path}')
            shard_doc = json.loads(raw_shard.decode('utf-8'))
            self.assertEqual(shard_doc['schema_version'], '2.0.0')
            self.assertEqual(shard_doc['platform']['id'], pid)
            self.assertEqual(len(shard_doc['endpoints']), pmeta['endpoint_count'])
            total_shard_endpoints += len(shard_doc['endpoints'])

        self.assertEqual(total_shard_endpoints, 1018)
        self.assertNotIn(b'tikhub', raw_index.lower())

    def test_discovery_preserves_operational_notes_and_live_room_limit(self):
        for name in ['douyin/xingtu/search_kol_v2', 'douyin/xingtu/author_homepage_videos_v1',
                     'linkedin/web_v2/get_user_profile', 'xiaohongshu/web_v3/fetch_note_detail',
                     'tiktok/web/fetch_batch_check_live_alive']:
            with self.subTest(name=name):
                path = '/api/v1/' + name
                platform = name.split('/')[0]
                spec = json.loads((PLATFORMS_DIR / (platform + '.json')).read_bytes())['endpoints'][path]
                desc = self.describe(path)
                for field in ('notes_zh', 'notes_en'):
                    self.assertEqual(desc.get(field), spec.get(field))
                if platform == 'tiktok':
                    self.assertEqual(desc['parameters'][0]['maxCsvItems'], 50)
                    if 'maxCsvItems' not in spec['parameters'][0]:
                        self.assertEqual(desc['parameters'][0]['constraints_source'], 'catalog_description')

    def test_linkedin_guide_matches_operation_specific_offsets(self):
        guide = (CATALOG_DIR.parent / 'catalog-guide.md').read_text(encoding='utf-8')
        for operation, second in [('get_company_posts', 10), ('search_jobs', 25)]:
            desc = self.describe('linkedin/web_v2/' + operation)
            start = next(p for p in desc['parameters'] if p['name'] == 'start')
            self.assertIn(f'第 2 页 {second}', start['desc_zh'])
            guidance = guide.split(f'`{operation}`', 1)[1].split('.', 1)[0]
            self.assertIn('`start=0`', guidance)
            self.assertIn(f'`start={second}`', guidance)
        self.assertIn('Neither `start` nor `pagination_token` pages through `get_user_posts`.', guide)
        user = self.describe('linkedin/web_v2/get_user_posts')
        for name in ('start', 'pagination_token'):
            field = next(p for p in user['parameters'] if p['name'] == name)
            self.assertIn('不支持翻页', field['desc_zh'])

    def test_all_five_body_modes_and_optional_string_discovered_offline(self):
        cases = [
            ('/api/v1/tiktok/app/v3/fetch_one_video', 'none', ['aweme_id']),
            ('/api/v1/youtube/web_v2/get_video_streams_v3', 'object', ['proxy_url', 'video_id']),
            ('/api/v1/zhihu/web/fetch_scholar_search_v3', 'query+object', []),
            ('/api/v1/tiktok/app/v3/fetch_multi_video', 'array', ['$body']),
            ('/api/v1/tiktok/ads/get_configure_safety', 'string?', []),
            ('/api/v1/tiktok/ads/get_location_list', 'string?', []),
            ('/api/v1/tiktok/ads/get_top_ads_filters', 'string?', []),
            ('/api/v1/douyin/web/fetch_query_user', 'string?', []),
        ]
        for path, expected_mode, expected_req in cases:
            with self.subTest(path=path):
                out = self.describe(path)
                self.assertEqual(out['path'], path)
                self.assertEqual(out['method'], 'POST')
                self.assertEqual(out['body_mode'], expected_mode)
                self.assertEqual(out['catalog']['index_source'], 'bundled_fallback')
                self.assertEqual(out['catalog']['shard_source'], 'bundled_fallback')
                for req_name in expected_req:
                    self.assertIn(req_name, out['required_parameters'])

    def test_async_workflow_metadata_and_free_status_queries(self):
        cap_create = self.describe('/api/v1/youtube/web_v2/get_video_captions')
        cap_result = self.describe('/api/v1/youtube/web_v2/get_video_captions_result')
        self.assertTrue(cap_create['side_effects'])
        self.assertFalse(cap_result['side_effects'])
        self.assertEqual(cap_result['price_usd'], 0.0)
        self.assertIn('job_id', cap_result['required_parameters'])
        self.assertEqual(cap_create.get('workflow', {}).get('family'), 'youtube-captions')
        self.assertEqual(cap_create.get('workflow', {}).get('role'), 'create')
        self.assertEqual(cap_result.get('workflow', {}).get('family'), 'youtube-captions')
        self.assertEqual(cap_result.get('workflow', {}).get('role'), 'result')

        li_create = self.describe('/api/v1/linkedin/web_v2/async/create_company_profile_task')
        li_status = self.describe('/api/v1/linkedin/web_v2/async/get_task_status')
        li_result = self.describe('/api/v1/linkedin/web_v2/async/get_task_result')
        self.assertTrue(li_create['side_effects'])
        self.assertFalse(li_status['side_effects'])
        self.assertFalse(li_result['side_effects'])
        self.assertEqual(li_status['price_usd'], 0.0)
        self.assertEqual(li_result['price_usd'], 0.0)
        self.assertEqual(li_status.get('workflow', {}).get('family'), 'linkedin-async')
        self.assertEqual(li_result.get('workflow', {}).get('family'), 'linkedin-async')

    def test_cli_platforms_search_compat_filter_and_unknown_error(self):
        platforms = json.loads(self.run_cli('--platforms', '--json').stdout)
        self.assertEqual(len(platforms['platforms']), 23)
        self.assertEqual(platforms['catalog']['index_source'], 'bundled_fallback')

        all_eps = self.run_cli('--limit', '2000')
        lines = [line for line in all_eps.stdout.splitlines() if line.strip()]
        self.assertEqual(len(lines), 1018)
        self.assertTrue(all(line.startswith('POST /api/v1/') for line in lines))

        legacy_get_filter = json.loads(self.run_cli('one video', '--platform', 'tiktok', '--method', 'GET', '--json').stdout)
        self.assertTrue(legacy_get_filter['results'])
        self.assertTrue(all(row['body_mode'] == 'none' for row in legacy_get_filter['results']))

        missing = self.run_cli('--describe', '/api/v1/tiktok/app/v3/does_not_exist_999', expected_rc=1)
        payload = json.loads(missing.stdout)
        self.assertEqual(payload['error'], 'operation_not_in_catalog')
        self.assertEqual(payload['path'], '/api/v1/tiktok/app/v3/does_not_exist_999')

    def test_bundled_index_has_no_retired_paths_and_sanitized_examples(self):
        index_doc = json.loads(INDEX_PATH.read_text(encoding='utf-8'))
        paths = {ep['e'] for ep in index_doc['endpoints']}
        self.assertIn('/api/v1/threads/web/search_posts', paths)
        self.assertIn('/api/v1/tiktok/shop/web/fetch_product_detail_v3', paths)
        self.assertIn('/api/v1/linkedin/web_v2/async/create_company_profile_task', paths)
        self.assertEqual(sum('/bilibili/huahuo/' in p for p in paths), 45)
        self.assertNotIn('/api/v1/threads/web/fetch_post_comments', paths)

        export_desc = self.describe('/api/v1/douyin/creator_v2/fetch_item_list_download')
        self.assertNotIn('https://your-api.com/', json.dumps(export_desc))
        self.assertEqual(export_desc['body_mode'], 'object')

    def test_verified_read_endpoints_allowlist_covers_exact_eleven_wechat_mp_endpoints(self):
        scripts_dir = str(ROOT / 'skills/tikin-setup/scripts')
        if scripts_dir not in sys.path:
            sys.path.insert(0, scripts_dir)
        import catalog

        expected = frozenset((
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
        self.assertEqual(catalog.VERIFIED_READ_ENDPOINTS, expected)

        wechat_search = json.loads(self.run_cli('--platform', 'wechat_mp', '--limit', '50', '--json').stdout)
        self.assertEqual(len(wechat_search['results']), 11)
        self.assertTrue(all(row['side_effects'] is False for row in wechat_search['results']))

        for ep_id in sorted(expected):
            path = f'/api/v1/{ep_id}'
            with self.subTest(path=path):
                self.assertTrue(catalog.is_read_operation(path))
                self.assertIsNone(catalog.side_effects(path, 'POST'))
                desc = self.describe(path)
                self.assertFalse(desc['side_effects'])
                self.assertFalse(desc['request_file_example']['side_effects'])

        for write_like in (
            '/api/v1/xiaohongshu/pgy/get_note_components',
            '/api/v1/youtube/web_v2/get_video_streams_v3',
        ):
            with self.subTest(write_like=write_like):
                self.assertFalse(catalog.is_read_operation(write_like))
                self.assertTrue(catalog.side_effects(write_like, 'POST'))
                self.assertTrue(self.describe(write_like)['side_effects'])


if __name__ == '__main__':
    unittest.main()

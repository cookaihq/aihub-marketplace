"""Catalog preflight tests use only the shipped contracts and synthetic input."""
import json
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'skills/tikin-setup/scripts'))
import catalog
import tikin_request
from catalog_contract import RETIRED, _valid_constraints, _valid_field, shard_matches_index, valid_index

BUNDLE = ROOT / 'skills/tikin-endpoint-discovery/references/catalog'
INDEX = json.loads((BUNDLE / 'index.json').read_bytes())
SPECS = {path: spec for f in (BUNDLE / 'platforms').glob('*.json')
         for path, spec in json.loads(f.read_bytes())['endpoints'].items()}


def check(path, body, *, legacy=False):
    spec = SPECS['/api/v1/' + path] if isinstance(path, str) else path
    request = {'path': spec.get('path', '')}
    request['query' if legacy else 'body'] = body
    return catalog.validate_request_parameters(spec, request, body, request.get('query', {}))


class CatalogParameters(unittest.TestCase):
    def test_live_room_ids_follow_the_documented_csv_limit(self):
        name = 'tiktok/web/fetch_batch_check_live_alive'
        endpoint = SPECS['/api/v1/' + name]
        before = json.dumps(endpoint)
        ids = ','.join(str(7530611486784277278 + i) for i in range(50))
        for legacy in [True, False]:
            self.assertIsNone(check(name, {'room_ids': ids}, legacy=legacy))
            for invalid in [ids + ',99', '12,,13', '12, ', ',13', 7530611486784277278]:
                with self.subTest(legacy=legacy, invalid=invalid):
                    failure = check(name, {'room_ids': invalid}, legacy=legacy)
                    self.assertIsNotNone(failure)
                    self.assertFalse(failure['sent'])
            for separator in ['，', '、', ';', '；', '|', '｜', ' ', '\t', '\n', '\r\n']:
                with self.subTest(legacy=legacy, separator=separator):
                    invalid = (ids + ',99').replace(',', separator)
                    failure = check(name, {'room_ids': invalid}, legacy=legacy)
                    self.assertIsNotNone(failure)
                    self.assertFalse(failure['sent'])
                    self.assertIn('ASCII comma', ' '.join(failure['errors']))
                    self.assertNotIn(invalid[:19], ' '.join(failure['errors']))
        self.assertEqual(tikin_request.normalize_v1_payload({'room_ids': ids})['room_ids'], ids)
        self.assertEqual(json.dumps(endpoint), before)
        # An explicit limit in a newer catalog wins over an older field description.
        future = {**endpoint, 'parameters': [{**endpoint['parameters'][0], 'maxCsvItems': 60}]}
        self.assertIsNone(check(future, {'room_ids': ids + ',99'}))
        other = {**endpoint, 'path': '/api/v1/tiktok/web/other'}
        self.assertIsNone(check(other, {'room_ids': ids + ',99'}))
        changed = {**endpoint, 'parameters': [{**endpoint['parameters'][0], 'desc_en': 'New room ID format'}]}
        self.assertIsNone(check(changed, {'room_ids': ids + ',99'}))
        request = {'body': {}, 'path': endpoint['path'] + '?room_ids=12%0A13'}
        self.assertFalse(catalog.validate_request_parameters(endpoint, request, {}, {})['sent'])

    def test_profile_url_must_be_complete_before_a_paid_lookup(self):
        path = 'linkedin/web_v2/get_user_profile'
        for legacy in (True, False):
            for value in ['alice', '/in/alice', 'https:///in/alice', 'ftp://example.org/u', 'https://[',
                          'https://example.org:no/abc', 'https://example.org:65536/abc']:
                result = check(path, {'url': value}, legacy=legacy)
                self.assertIsNotNone(result, value)
                self.assertFalse(result['sent'])
                self.assertIn('URL', ' '.join(result['errors']))
            for value in ['https://www.linkedin.com/in/alice/', 'http://example.org/in/alice?ref=test']:
                self.assertIsNone(check(path, {'url': value}, legacy=legacy))

    def test_profile_lookup_error_is_scoped_to_the_documented_envelope(self):
        path = '/api/v1/linkedin/web_v2/get_user_profile'
        data = {'error': 'failed', 'error_code': 'missing', 'input': {'url': 'https://example.org'}}
        for code in [200, '200']:
            payload = {'code': code, 'data': data}
            self.assertEqual(tikin_request.business_error(payload, path)[0]['code'], 'profile_unavailable')
            self.assertIsNone(tikin_request.business_error(payload, '/api/v1/linkedin/web_v2/get_user_posts')[0])
        for other in [{**data, 'name': 'Test'}, {**data, 'error': None, 'error_code': 0},
                      {'error_code': 0}, [data], None]:
            self.assertIsNone(tikin_request.business_error({'code': 200, 'data': other}, path)[0])

    def test_note_share_link_keeps_query_parameters(self):
        url = 'https://example.org/n?xsec_token=test%2B%3D&xsec_source=share&a=1&a=2'
        for text in [url, '分享 ' + url + '，请看', '\u201c' + url + '\u201d请看', '\u2018' + url + '\u2019']:
            self.assertEqual(tikin_request.normalize_v1_payload({'share_text': text}), {'share_text': url})

    def test_offline_search_finds_both_account_spellings(self):
        for term in ['账号信息', '账户信息']:
            rows = catalog.search_endpoints([term], platform='instagram', offline=True)['results']
            self.assertIn('instagram/v2/fetch_user_about_info', {r['id'] for r in rows})

    def test_explicit_query_wire_shape_and_null_body(self):
        spec = {'body_mode': 'none', 'parameters': [
            {'name': 'id', 'type': 'array<string>', 'required': True, 'maxItems': 2},
            {'name': 'n', 'type': 'integer', 'minimum': 1},
        ]}
        for path, query, body, valid in [
            ('/test', {'id': ['one']}, {'id': None}, True),
            ('/test?id=one', {'id': 'two'}, {}, True),
            ('/test?id=one', {'id': 'two'}, {'id': ['three']}, False),
            ('/test', {'id': []}, {}, False),
            ('/test?id=one&n=0', {'n': 1}, {}, False),
            ('/test?id=one&n=1', {}, {'n': None}, True),
        ]:
            with self.subTest(path=path, query=query, body=body):
                req = {'path': path, 'query': query, 'body': body}
                self.assertEqual(catalog.validate_request_parameters(spec, req, body, query) is None, valid)

    def test_query_integer_arrays_round_trip_but_body_objects_keep_strict_types(self):
        path = '/api/v1/linkedin/web_v2/search_jobs'
        spec = SPECS[path]
        body = {'keywords': 'data analyst', 'geo_code': 92000000}
        for ids, valid in [([101, 102], True), ([101], True), (['oops'], False)]:
            query = {'company_ids': ids, 'title_ids': ids}
            req = {'path': path, 'body': body, 'query': query}
            self.assertEqual(catalog.validate_request_parameters(spec, req, body, query) is None, valid)
        strict = {'body_mode': 'object', 'parameters': [
            {'name': 'ids', 'type': 'array', 'items': {'type': 'integer'}},
        ]}
        self.assertFalse(check(strict, {'ids': ['101']})['sent'])
        self.assertFalse(check(strict, {'ids': ['101']}, legacy=True)['sent'])

    def test_ordered_pairs_and_exact_integer_limits(self):
        maximum = (1 << 63) - 1
        field = {'name': 'hi', 'type': 'integer', 'maximum': maximum, 'maximumDecimal': str(maximum)}
        self.assertTrue(_valid_field(field))
        for bad in [maximum, '0' + str(maximum), str(maximum + 1), '1e9', None]:
            self.assertFalse(_valid_field({**field, 'maximumDecimal': bad}))
        self.assertFalse(_valid_field({**field, 'maximum': float(maximum)}))
        spec = {'body_mode': 'none', 'parameters': [{'name': 'lo', 'type': 'integer'}, field],
                'constraints': {'ordered_pairs': [['lo', 'hi']]}}
        for body in [{}, {'lo': 1}, {'hi': 0}, {'lo': '0', 'hi': 0}, {'lo': '9', 'hi': '10'},
                     {'lo': str(maximum), 'hi': str(maximum)}]:
            self.assertIsNone(check(spec, body))
        for body in [{'lo': 1, 'hi': '0'}, {'lo': '11', 'hi': '9'}, {'lo': str(maximum), 'hi': str(maximum - 1)},
                     {'lo': 'bad', 'hi': 1}, {'lo': True, 'hi': 1}, {'hi': str(maximum + 1)}]:
            self.assertFalse(check(spec, body)['sent'])
        kinds = {'lo': 'integer', 'hi': 'number', 'id': 'string'}
        self.assertTrue(_valid_constraints(spec['constraints'], kinds))
        for pairs in [True, ['lo', 'hi'], [[]], [['lo']], [['lo', 'lo']], [['lo', 'id']],
                      [['lo', 'hi', 'hi']], [['lo', 'unknown']], [[{}, 'hi']]]:
            self.assertFalse(_valid_constraints({'ordered_pairs': pairs}, kinds))
        self.assertFalse(_valid_constraints({'unknown': []}, kinds))

    def test_unsafe_numeric_identifiers_require_exact_text_only_on_the_json_wire(self):
        params = [{'name': name, 'type': kind} for name, kind in (
            ('page', 'integer'), ('id', 'string'), ('entry_ids', 'string'), ('userId', 'string'))]
        spec = {'body_mode': 'none', 'parameters': params}
        for param in params:
            key = param['name']
            for legacy in (False, True):
                for n in (1 << 53, (1 << 63) - 1, -(1 << 53), 1.5):
                    out = check(spec, {key: n}, legacy=legacy)
                    self.assertFalse(out['sent'])
                    self.assertIn('decimal string', out['errors'][0])
                for n in ((1 << 53) - 1, str((1 << 63) - 1)):
                    self.assertIsNone(check(spec, {key: n}, legacy=legacy))
            query = {key: (1 << 63) - 1}
            req = {'path': '/test', 'query': query, 'body': {}}
            self.assertIsNone(catalog.validate_request_parameters(spec, req, {}, query))

    def test_typed_note_arrays_are_not_coerced_or_reordered(self):
        field = {'name': 'notes', 'type': 'array<object>', 'consistentNoteTypes': True,
                 'items': {'type': 'object', 'properties': {
                     'note_id': {'type': 'string', 'required': True},
                     'type': {'type': 'string', 'default': 'normal', 'enum': ['normal', 'video']}}}}
        self.assertTrue(_valid_field(field))
        for bad in [{'type': 'string'}, {'consistentNoteTypes': 1}, {'items': {'type': 'object'}},
                    {'items': {'type': 'object', 'properties': {'note_id': []}}}]:
            self.assertFalse(_valid_field({**field, **bad}))
        spec = {'body_mode': 'object', 'parameters': [field]}
        a = {'note_id': 'a'}
        for legacy in (False, True):
            notes = [a, {'note_id': 'b', 'type': 'video'}, {**a, 'type': 'normal'}]
            before = json.dumps(notes)
            self.assertIsNone(check(spec, {'notes': notes}, legacy=legacy))
            self.assertEqual(json.dumps(notes), before)
            for entry in [{'note_id': 1}, {'note_id': ' a ', 'type': 'video'}, {**a, 'type': 'other'}]:
                self.assertFalse(check(spec, {'notes': [a, entry]}, legacy=legacy)['sent'])

    def test_numeric_and_pattern_limits_do_not_truncate_inputs(self):
        spec = {'body_mode': 'none', 'parameters': [
            {'name': 'price', 'type': 'number', 'maximum': 10},
            {'name': 'id', 'type': 'string', 'pattern': '^[0-9]+$', 'maxLength': 10},
            {'name': 'prefix', 'type': 'string', 'pattern': '^prefix:'}]}
        self.assertIsNone(check(spec, {'id': '123', 'prefix': 'prefix:text'}))
        for key, value in [('price', 10**500), ('price', float('inf')), ('id', 10**500), ('id', '12\n')]:
            self.assertFalse(check(spec, {key: value})['sent'])

    def test_note_error_is_scoped_to_a_recognized_single_note_envelope(self):
        path = '/api/v1/xiaohongshu/web_v3/fetch_note_detail'
        error = {'success': False, 'code': 300031, 'msg': 'internal'}
        for payload in [error, {'data': error}, {'code': '300031'}, {'error': 'internal'}]:
            body = {'code': 200, 'data': payload}
            self.assertEqual(tikin_request.business_error(body, path)[0]['code'], 'note_unavailable')
            self.assertIsNone(tikin_request.business_error(body, '/api/v1/other')[0])
            self.assertNotIn('internal', str(tikin_request.public_result(body, [], True, path)))
            for flags, expected in [({}, (0.01, 'accepted_with_error')), ({'charged': False}, (0, 'uncharged')),
                                    ({'charged': True}, (0.01, 'reported_charged'))]:
                fee = tikin_request.billing_estimate(0.01, 200, {**body, **flags}, True, path=path)
                self.assertEqual((fee['estimated_usd'], fee['basis']), expected)
        for payload in [{'success': True, 'error': None}, {'items': [error]}, {'data': {'data': error}}]:
            self.assertIsNone(tikin_request.business_error({'data': payload}, path)[0])
        rejected = {'success': False, 'data': error}
        self.assertIsNone(tikin_request.billing_estimate(0.01, 200, rejected, True, path=path)['estimated_usd'])
        self.assertNotIn('/api/v1/xiaohongshu/app_v2/get_note_detail', SPECS)

    def test_offline_examples_restore_every_wire_body(self):
        for path, spec in SPECS.items():
            with self.subTest(path=path):
                example = catalog._build_request_file_example(spec)
                self.assertEqual((example['method'], example['path']), ('POST', path))
                self.assertEqual(example['body'], spec['request_example'])
                required = {p['name'] for p in spec['parameters'] if p['required']}
                wire = tikin_request.normalize_v1_payload(example['body'], required)
                self.assertIsNone(catalog.validate_request_parameters(spec, example, wire, {}))

    def test_estimate_is_per_success_and_unconfirmed_charges_stay_unknown(self):
        estimate = tikin_request.billing_estimate
        self.assertEqual(estimate(0.01, 200, {'data': [1, 2, 3]}, False)['estimated_usd'], 0.01)
        for status, body in [(200, {'success': False}), (400, {}), (422, {}), (429, {}),
                             (503, {'error': {'charged': False}})]:
            self.assertEqual(estimate(0.01, status, body, True)['estimated_usd'], 0)
        for status in [None, 503]:
            self.assertIsNone(estimate(0.01, status, None, True)['estimated_usd'])
        self.assertEqual(estimate(0.01, 400, {'error': {'charged': True}}, True)['estimated_usd'], 0.01)

    def test_expansion_exact_paths_and_prices(self):
        operations = {
            ('bilibili/web/', 0.001): 'fetch_bangumi_comments fetch_bangumi_detail fetch_game_comment_replies '
                'fetch_game_comments fetch_game_content fetch_game_detail fetch_game_ranking fetch_game_ranking_types '
                'fetch_game_test_schedule fetch_related_games search_game_guides search_games',
            ('douyin/web/', 0.001): 'fetch_video_play_count',
            ('douyin/web/', 0.02): 'fetch_multi_video_play_count',
            ('instagram/v1/', 0.001): 'fetch_media_id_by_url',
            ('reddit/app/', 0.001): 'fetch_explore_feed fetch_generated_comments fetch_generated_posts fetch_topic_feed',
            ('threads/web/', 0.002): 'fetch_post_detail_v4',
            ('threads/web/', 0.004): 'search_posts_v2 search_recent_v2 search_top_v2',
            ('weibo/web_v2/', 0.001): 'fetch_video_comments fetch_video_detail',
        }
        added = {'/api/v1/' + prefix + name: price for (prefix, price), names in operations.items()
                 for name in names.split()}
        self.assertEqual(len(added), 25)
        self.assertEqual(sum(len(SPECS[k]['parameters']) for k in added), 66)
        self.assertAlmostEqual(sum(added.values()), 0.054)
        for path, price in added.items():
            self.assertEqual(SPECS[path]['price_usd'], price, path)
        excluded = {
            'threads/web/': 'search_recent search_top',
            'twitter/web_v2/': 'fetch_post_comments fetch_search_timeline fetch_tweet_detail fetch_user_media',
            'xiaohongshu/app_v2/': 'get_multi_note_detail get_note_detail get_notes_detail_batch',
            'douyin/xingtu/': 'author_commerce_seed_base_info_v1 author_contract_base_info_v1 '
                'author_display_status_v1 author_live_statistics_v1 author_live_watch_distribution_v1 '
                'author_order_experience_v1 author_platform_channel_info_v1 author_side_base_info_v1 author_tags_v1',
        }
        for prefix, names in excluded.items():
            for name in names.split():
                self.assertNotIn('/api/v1/' + prefix + name, SPECS)
    def test_bangumi_offset_is_opaque_and_encoded_exactly_once(self):
        name = 'bilibili/web/fetch_bangumi_comments'
        example = {'ep_id': 123, 'mode': 2}
        for offset in ['', '{"offset":""}', json.dumps({'offset': '{"next":"002"}'}),
                       '{"offset":"' + 'x' * 16371 + '"}']:
            self.assertIsNone(check(name, {**example, 'pagination_str': offset}))
        for offset in ['123', 'not-json', '[]', '{}', '{"offset":0}', '{"offset":true}',
                       '{"offset":null}', '{"offset":"x","offset":"y"}', '{"offset":"x","other":0}',
                       json.dumps({'offset': 'x' * 16384}), {'offset': 'x'}]:
            self.assertFalse(check(name, {**example, 'pagination_str': offset})['sent'])
        desc = catalog.describe_endpoint(name, offline=True)
        self.assertIn('next_offset', desc['notes_en'])
        self.assertIn('offset', next(p for p in desc['parameters'] if p['name'] == 'pagination_str')['pattern'])

    def test_exact_game_id_upper_bound_does_not_rewrite_signed_shard(self):
        maximum = (1 << 63) - 1
        for op in ('fetch_game_comments', 'fetch_game_comment_replies', 'fetch_game_content',
                   'fetch_game_detail', 'fetch_related_games'):
            path = '/api/v1/bilibili/web/' + op
            example = SPECS[path]['request_example']
            raw = json.dumps(SPECS[path], sort_keys=True)
            desc = catalog.describe_endpoint(path, offline=True)
            field = next(p for p in desc['parameters'] if p['name'] == 'game_base_id')
            self.assertEqual((field['maximum'], field['maximumDecimal']), (maximum, str(maximum)))
            for value in [(1 << 53) - 1, str(1 << 53), str(maximum)]:
                self.assertIsNone(check(SPECS[path], {**example, 'game_base_id': value}))
            for value in [1 << 53, maximum, maximum + 1, str(maximum + 1), maximum + 193, 0]:
                self.assertFalse(check(SPECS[path], {**example, 'game_base_id': value})['sent'])
            self.assertEqual(json.dumps(SPECS[path], sort_keys=True), raw)

    def test_weibo_complete_oid_and_page_limits(self):
        valid = {'oid': '1034:123'}
        for suffix in ('detail', 'comments'):
            name = 'weibo/web_v2/fetch_video_' + suffix
            self.assertIsNone(check(name, valid))
            for oid in ['123', '1034:', '1034: ', '1000:123', '1034:foo bar', '1034:123\n']:
                self.assertFalse(check(name, {'oid': oid})['sent'])
        for count in [1, 20, '20']:
            self.assertIsNone(check(name, {**valid, 'count': count}))
        for count in [0, '21', 1.5, False]:
            self.assertFalse(check(name, {**valid, 'count': count})['sent'])
        path = '/api/v1/' + name
        query = {'count': 21}
        req = {'path': path + '?oid=1034%3A123', 'query': query, 'body': {'count': None}}
        self.assertFalse(catalog.validate_request_parameters(SPECS[path], req, req['body'], query)['sent'])

    def test_threads_time_range_is_valid_across_wire_fields(self):
        for suffix in ('posts', 'recent', 'top'):
            name = 'threads/web/search_' + suffix + '_v2'
            path = '/api/v1/' + name
            self.assertEqual(catalog.describe_endpoint(name, offline=True)['constraints']['ordered_pairs'],
                             [['start_time', 'end_time']])
            for valid in [{'start_time': 0, 'end_time': '0'}, {'start_time': 1}, {'end_time': 0}]:
                self.assertIsNone(check(name, {'query': 'q', **valid}))
            for legacy in (False, True):
                out = check(name, {'query': 'q', 'start_time': '11', 'end_time': '9'}, legacy=legacy)
                self.assertFalse(out['sent'])
                self.assertIn('end_time', out['errors'][0])
            req = {'path': path + '?query=q&start_time=10', 'body': {'end_time': '9'}}
            self.assertFalse(catalog.validate_request_parameters(SPECS[path], req, req['body'], {})['sent'])

    def test_douyin_batch_csv_uses_ascii_commas_and_exact_ids(self):
        path = 'douyin/web/fetch_multi_video_play_count'
        ids = ['75306114867842772' + str(i).zfill(2) for i in range(21)]
        for legacy in (False, True):
            for sep in [',', ', ']:
                body = {'aweme_ids': sep.join(ids[:20])}
                self.assertIsNone(check(path, body, legacy=legacy))
                self.assertEqual(tikin_request.normalize_v1_payload(body), body)
            for sep in [',', '，', ';', '；', '、', ' ', '|', '\n', '\t']:
                failure = check(path, {'aweme_ids': sep.join(ids)}, legacy=legacy)
                self.assertIsNotNone(failure, sep)
                self.assertFalse(failure['sent'])
                self.assertNotIn(ids[0], str(failure['errors']))

    def test_new_post_url_fields_do_not_accept_a_number_or_relative_path(self):
        thread = 'threads/web/fetch_post_detail_v4'
        for path in [thread, 'instagram/v1/fetch_media_id_by_url']:
            for legacy in (True, False):
                for value in [123456, '123456', '/p/test/', 'https://', 'about:blank', 'https://[',
                              'https://example.org:bad/post', 'https://example.org:65536/post']:
                    result = check(path, {'url': value}, legacy=legacy)
                    self.assertIsNotNone(result, (path, value))
                    self.assertFalse(result['sent'])
                for value in ['https://example.org/p/test/', 'http://example.org/post/abc?ref=demo']:
                    self.assertIsNone(check(path, {'url': value}, legacy=legacy))
        self.assertFalse(check(thread, {'post_id': 'abc', 'url': ' '})['sent'])
        for body in [{'post_id': 'Abc_2'}, {'post_id': '3734981665899734318', 'url': ''}]:
            self.assertIsNone(check(thread, body))

    def test_new_operation_bounds_and_choices(self):
        ids = [str(n) for n in range(20)]
        multi = 'douyin/web/fetch_multi_video_play_count'
        game = 'bilibili/web/fetch_game_comments'
        season = 'bilibili/web/fetch_bangumi_detail'
        posts = 'reddit/app/fetch_generated_posts'
        thread = 'threads/web/fetch_post_detail_v4'
        replies = 'reddit/app/fetch_generated_comments'
        for operation, valid, invalid in [
            (multi, [{'aweme_ids': ','.join(ids)}],
             [{'aweme_ids': value} for value in ['1,,2', '1, ', ','.join(ids + ['x']), ids]]),
            (game, [{'game_base_id': 1, 'page_num': 1, 'page_size': 20}],
             [{'game_base_id': 1, 'page_size': 21}, {'game_base_id': 1, 'page_num': 0}]),
            (season, [{'ep_id': 1}, {'season_id': 2}], [{}, {'ep_id': 1, 'season_id': 2}]),
            (posts, [{'post_ids': ','.join('t3_' + str(i) for i in range(30))}],
             [{'post_ids': 't1_abc'}, {'post_ids': ','.join('t3_' + str(i) for i in range(31))}]),
            (thread, [{'post_id': '123'}, {'url': 'https://www.threads.com/@a/post/abc'}], [{}, {'post_id': ' '}]),
            (replies, [{'comment_ids': 't1_1,t1_2', 'language': 'zh-CN', 'need_format': True}],
             [{'comment_ids': 't3_1'}, {'comment_ids': 't1_a', 'language': 'invalid--tag'}]),
        ]:
            for body in valid:
                self.assertIsNone(check(operation, body), operation)
            for body in invalid:
                self.assertFalse(check(operation, body)['sent'], operation)
        for name in ['search_posts_v2', 'search_top_v2', 'search_recent_v2']:
            path = 'threads/web/' + name
            self.assertIsNone(check(path, {'query': 'x', 'end_cursor': 'next', 'exact_match': True,
                                           'start_time': 0, 'end_time': 9999999999}))
            for value in [{'query': ' '}, {'query': 'x', 'end_time': 10000000000}]:
                self.assertFalse(check(path, value)['sent'])

    def test_creator_filters_require_a_json_array_of_string_pairs(self):
        name = 'douyin/xingtu_v2/search_creator'
        pair = {'field_name': 'audience', 'field_value': '["sample"]'}
        for legacy in (False, True):
            for value in ['[]', json.dumps([pair]), json.dumps([pair, {**pair, 'field_value': '0'}])]:
                self.assertIsNone(check(name, {'extra_filter': value}, legacy=legacy))
            for value in ['not-json', '{}', 'null', '["sample"]', [pair], '[{}]',
                          json.dumps([{**pair, 'field_name': ' '}]),
                          json.dumps([{**pair, 'field_value': 1}]),
                          json.dumps([{**pair, 'field_value': []}])]:
                invalid = check(name, {'extra_filter': value}, legacy=legacy)
                self.assertIsNotNone(invalid)
                self.assertFalse(invalid['sent'])
                self.assertNotIn('sample', str(invalid['errors']))

    def test_confirmed_list_prices(self):
        for price, names in {
            0.05: ['linkedin/web_v2/get_company_posts', 'linkedin/web_v2/get_job_detail',
                   'linkedin/web_v2/get_user_posts', 'linkedin/web_v2/search_jobs', 'tiktok/web/fetch_batch_check_live_alive'],
            0.01: ['douyin/xingtu_v2/get_author_business_card_info'],
            0.008: ['linkedin/web_v2/get_company_profile', 'linkedin/web_v2/get_post_detail',
                    'linkedin/web_v2/get_user_profile', 'youtube/web_v2/get_video_captions'],
            0.004: ['douyin/xingtu_v2/get_author_cp_info', 'douyin/xingtu_v2/get_author_link_info',
                    'threads/web/search_profiles_v2', 'youtube/web_v2/get_video_streams_v2'],
            0.0035: ['douyin/xingtu_v2/get_author_show_items'],
            0.003: ['twitter/web/fetch_search_timeline'],
            0.002: ['douyin/xingtu_v2/get_author_base_info', 'douyin/xingtu_v2/get_author_spread_info',
                    'douyin/xingtu_v2/search_creator', 'tiktok/web/fetch_check_live_alive'],
        }.items():
            for name in names:
                self.assertEqual(SPECS['/api/v1/' + name]['price_usd'], price, name)

    def test_index_prices_and_all_contracts_match(self):
        self.assertTrue(valid_index(INDEX))
        self.assertEqual(INDEX['service']['pricing_mode'], 'static')
        rows = {r['e']: r for r in INDEX['endpoints']}
        self.assertEqual(rows.keys(), SPECS.keys())
        self.assertEqual(set(RETIRED) & rows.keys(), set())
        self.assertEqual(len(RETIRED), 12)
        for p in INDEX['platforms']:
            self.assertTrue(shard_matches_index(json.loads((BUNDLE / p['spec_path']).read_bytes()),
                                                p['id'], rows), p['id'])
        self.assertEqual({k for k, row in rows.items() if row['c'] == 0}, {
            '/api/v1/ios_shortcut/shortcut',
            '/api/v1/linkedin/web_v2/async/get_task_result',
            '/api/v1/linkedin/web_v2/async/get_task_status',
            '/api/v1/tiktok/web/tiktok_live_room',
            '/api/v1/xiaohongshu/pgy/get_note_components',
            '/api/v1/youtube/web_v2/get_video_captions_result',
        })

    def test_relations_and_changed_parameters(self):
        ig = 'instagram/v2/fetch_user_about_info'
        for body in [{}, {'username': '  '}, {'username': 'n', 'user_id': '42'}]:
            self.assertFalse(check(ig, body)['sent'])
        for body in [{'username': 'n'}, {'user_id': '42'}]:
            self.assertIsNone(check(ig, body))
        note = 'xiaohongshu/web_v3/fetch_note_detail'
        for body in [{}, {'note_id': ' ', 'xsec_token': 'secret_X'}]:
            out = check(note, body)
            self.assertFalse(out['sent'])
            self.assertNotIn('secret_X', json.dumps(out))
        for body in [{'note_id': 'n'}, {'share_text': 'https://example.org/n'}, {'share_text': 'x', 'note_id': 'n'}]:
            self.assertIsNone(check(note, body))

        creator = 'douyin/xingtu_v2/search_creator'
        for body in [{'price_min': 0}, {'price_max': 12}, {'price_type': 1}, {'price_type': 3}]:
            self.assertFalse(check(creator, body)['sent'])
        for value in [2, 71]:
            self.assertIsNone(check(creator, {'price_min': 0, 'price_type': value}))
        for key in ['sec_user_id', 'unique_id']:
            path = 'douyin/xingtu_v2/get_xingtu_kolid_by_' + key
            for invalid in ['', '   ', None]:
                self.assertFalse(check(path, {key: invalid})['sent'])
        for query in ['', '\t', 'a' * 513]:
            self.assertFalse(check('threads/web/search_profiles_v2', {'query': query})['sent'])
        self.assertIsNone(check('threads/web/search_profiles_v2', {'query': '美食', 'end_cursor': 'next'}))
        for value in [0, '0', -1, False]:
            self.assertFalse(check('bilibili/web/fetch_video_comments', {'bv_id': 'bv', 'pn': value})['sent'])
        self.assertIsNone(check('bilibili/web/fetch_video_comments', {'bv_id': 'bv', 'pn': '1'}, legacy=True))

    def test_documented_locators_in_caption_and_weibo_notes(self):
        for name, keys in [('youtube/web_v2/get_video_captions', ['video_id', 'video_url']),
                           ('weibo/web_v2/fetch_user_info', ['uid', 'custom'])]:
            path = '/api/v1/' + name
            described = catalog.describe_endpoint(path, offline=True)
            self.assertEqual(described['constraints']['any_of'], [keys])
            for body in [{}, {keys[0]: ' ', keys[1]: None}]:
                out = check(name, body)
                self.assertFalse(out['sent'])
                self.assertEqual(out['constraints'], described['constraints'])
            for body in [{keys[0]: 'id'}, {keys[1]: 'link'}, {keys[0]: 'id', keys[1]: 'link'}]:
                self.assertIsNone(check(name, body))
                self.assertIsNone(check(name, body, legacy=True))

    def test_bounds_nested_objects_array_items_and_csv(self):
        spec = {'body_mode': 'object', 'parameters': [
            {'name': 'n', 'type': 'integer', 'exclusiveMinimum': 0, 'maximum': 3},
            {'name': 'ids', 'type': 'string', 'maxCsvItems': 2},
            {'name': 'items', 'type': 'array<object>', 'minItems': 1, 'maxItems': 2, 'items': {
                'type': 'object', 'properties': {
                    'id': {'type': 'string', 'required': True, 'pattern': '^[0-9]+$'},
                    'kind': {'type': 'string', 'enum': ['a', 'b']},
                }}},
        ]}
        ok = {'id': '123', 'kind': 'a'}
        self.assertIsNone(check(spec, {'n': 3, 'items': [ok, ok], 'ids': '1,2'}))
        for body in [{'n': 0}, {'n': 4}, {'n': True}, {'ids': '1,2,3'}, {'ids': '1,,2'}, {'ids': '1,'},
                     {'items': []}, {'items': [None]}, {'items': [{}]}, {'items': [ok] * 3},
                     {'items': [{'id': 'private-test-input'}]}, {'items': [{'id': '1', 'kind': 'x'}]}]:
            with self.subTest(body=body):
                out = check(spec, body)
                self.assertFalse(out['sent'])
                self.assertNotIn('private-test-input', str(out))

    def test_constraint_presence_counts_false_and_zero(self):
        spec = {'body_mode': 'object', 'constraints': {'exactly_one': [['a', 'b']], 'requires': {'a': ['c']}}}
        self.assertIsNone(check(spec, {'a': False, 'c': 0}))
        self.assertFalse(check(spec, {'a': False})['sent'])
        self.assertFalse(check(spec, {'a': False, 'b': 0, 'c': 0})['sent'])

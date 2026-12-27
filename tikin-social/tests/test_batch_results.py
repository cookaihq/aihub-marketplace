"""Synthetic response contracts. No credentials, servers or external content."""
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'skills/tikin-setup/scripts'))
import batch_results as batch


class BatchResults(unittest.TestCase):
    def test_play_counts_distinguish_unavailable_and_true_zero(self):
        request = batch.prepare(batch.PLAY_COUNTS, {'aweme_ids': '1, 2,3,4,5,1'})
        result = batch.reconcile(request, {'data': {'videos': [
            {'aweme_id': '2', 'success': True, 'is_available': False, 'play_count': 0},
            {'aweme_id': 1, 'success': True, 'is_available': True, 'play_count': 0},
            {'aweme_id': '4', 'success': True, 'is_available': True, 'play_count': None},
            {'aweme_id': '3', 'success': False, 'error': 'private'},
        ]}})
        self.assertEqual(result['success_indices'], [0])
        self.assertEqual(result['unavailable_indices'], [1])
        self.assertEqual(result['failed_indices'], [2])
        self.assertEqual(result['unresolved_indices'], [3])
        self.assertEqual(result['missing_indices'], [4])
        self.assertEqual(result['unique_count'], 5)
        self.assertEqual(result['status'], 'partial')

    def test_conflicting_and_unreadable_responses_are_never_positional(self):
        request = batch.prepare(batch.PLAY_COUNTS, {'aweme_ids': '123,456'})
        for response in [None, {}, {'data': []}, {'videos': 'bad'}]:
            result = batch.reconcile(request, response)
            self.assertEqual(result['status'], 'unresolved')
            self.assertEqual(result['unresolved_indices'], [0, 1])
        result = batch.reconcile(request, {'videos': [
            {'aweme_id': '123', 'success': True, 'is_available': True, 'play_count': 3},
            {'aweme_id': '123', 'success': False}, {'aweme_id': '456', 'success': False}, {},
        ]})
        self.assertEqual(result['unmatched_results'], 1)
        self.assertEqual(result['unresolved_indices'], [0])
        self.assertEqual(result['failed_indices'], [1])
        self.assertEqual(result['success_indices'], [])

    def test_nested_failures_and_conflicting_totals_need_review(self):
        request = batch.prepare(batch.PLAY_COUNTS, {'aweme_ids': '1,1'})
        rows = {'videos': [{'aweme_id': '1', 'success': True, 'is_available': True, 'play_count': 3}]}
        for error in [{'success': False}, {'code': 500}, {'error': 'failure'}]:
            response = {'code': 200, 'data': {**error, 'data': rows}}
            self.assertEqual(batch.reconcile(request, response)['unresolved_indices'], [0])
        for total in [1, 2]:
            good = {**rows, 'total': total, 'success_count': 1, 'failed_count': 0}
            self.assertEqual(batch.reconcile(request, good)['status'], 'complete')
        for counts in [{'total': 5}, {'success_count': 0}, {'failed_count': 1}, {'videos': 'missing'}]:
            result = batch.reconcile(request, {**rows, **counts})
            self.assertTrue(result['inconsistent_response'])
            self.assertEqual(result['status'], 'unresolved')
            self.assertFalse(result['success_indices'])
        play = batch.prepare(batch.PLAY_COUNTS, {'aweme_ids': '1'})
        row = {'aweme_id': '1', 'is_available': False, 'success': True, 'play_count': 0}
        self.assertTrue(batch.reconcile(play, {'videos': [row], 'failed_count': 1})['inconsistent_response'])
        self.assertEqual(batch.reconcile(play, {'videos': [row], 'success_count': 1})['unavailable_indices'], [0])

    def test_same_id_conflicts_never_override_a_valid_result_by_position(self):
        for path, field, ids, key, metric in [
            (batch.PLAY_COUNTS, 'aweme_ids', ['1', '2'], 'aweme_id', 'play_count'),
            (batch.POSTS, 'post_ids', ['t3_a', 't3_b'], 'id', 'score'),
            (batch.COMMENTS, 'comment_ids', ['t1_a', 't1_b'], 'id', 'score'),
        ]:
            requested = batch.prepare(path, {field: ','.join(ids)})
            a = {key: ids[0], 'success': True, 'is_available': True, metric: 0}
            b = {**a, key: ids[1]}
            other = {**a, metric: 800}
            def check(rows):
                payload = {'videos': rows} if path == batch.PLAY_COUNTS else {'items': rows}
                return batch.reconcile(requested, payload)
            for rows in [[a, other, b], [other, b, a], [a, other, a, b]]:
                result = check(rows)
                self.assertEqual(result['status'], 'partial')
                self.assertEqual(result['success_indices'], [1])
                self.assertEqual(result['unresolved_indices'], [0])
            self.assertEqual(check([b, a, dict(a)])['status'], 'complete')

    def test_overstated_play_count_summary_makes_results_inconclusive(self):
        request = batch.prepare(batch.PLAY_COUNTS, {'aweme_ids': '1'})
        a = {'aweme_id': '1', 'success': True, 'is_available': True, 'play_count': 0}
        b = {**a, 'play_count': 800}
        for payload in [{'total': 1, 'success_count': 2, 'failed_count': 0, 'videos': [a, b]},
                        {'total': 1, 'success_count': 1, 'failed_count': 1,
                         'videos': [a, {'aweme_id': '1', 'success': False}]}]:
            out = batch.reconcile(request, payload)
            self.assertTrue(out.get('inconsistent_response'))
            self.assertEqual(out['unresolved_indices'], [0])
            self.assertEqual(out['status'], 'unresolved')
        self.assertEqual(batch.reconcile(request, {'videos': [a, b]})['status'], 'unresolved')

    def test_reddit_results_match_prefixed_ids(self):
        for path, name, prefix in [(batch.POSTS, 'post_ids', 't3_'), (batch.COMMENTS, 'comment_ids', 't1_')]:
            request = batch.prepare(path, {name: prefix+'a,'+prefix+'b'})
            data = [{'id': prefix+'b', 'score': 2}, {'id': prefix+'a', 'score': 0}]
            result = batch.reconcile(request, {'data': {'data': data}})
            self.assertEqual(result['status'], 'complete')
            self.assertEqual(result['success_indices'], [0, 1])

    def test_reddit_semantic_defaults_are_idempotent(self):
        for path, name, prefix in [(batch.POSTS, 'post_ids', 't3_'), (batch.COMMENTS, 'comment_ids', 't1_')]:
            original = batch.prepare(path, {name: prefix+'a,'+prefix+'b'})
            ids = {name: prefix+'b, '+prefix+'a', 'unused': 'ignored'}
            for flag in (False, 'False', 'false', '0'):
                self.assertEqual(batch.prepare(path, {**ids, 'language': 'en-US', 'need_format': flag}).key,
                                 original.key)
            for options in [{'language': 'zh-CN'}, {'need_format': '1'}, {'need_format': True}]:
                self.assertNotEqual(batch.prepare(path, {**ids, **options}).key, original.key)

    def test_missing_or_wrong_reddit_identity_is_never_filled_by_position(self):
        request = batch.prepare(batch.POSTS, {'post_ids': 't3_a,t3_b'})
        for bad in [{'id': 't1_b'}, {'id': 'b'}, None, {'name': 't3_b'}]:
            out = batch.reconcile(request, {'data': [bad, {'id': 't3_a'}]})
            self.assertEqual(out['success_indices'], [0])
            self.assertEqual(out['missing_indices'], [1])
            self.assertEqual(out['unmatched_results'], 1)
            self.assertEqual(out['status'], 'partial')
    def test_legacy_records_keep_reordered_and_obscured_inputs_from_replaying(self):
        path = batch.PLAY_COUNTS
        request = batch.prepare(path, {'aweme_ids': '1,2'})
        exchange = {'wire_url': 'https://example.invalid' + path, 'response': {'http_status': 200},
                    'billing': {'basis': 'success'}}
        for ids in ('2,1', '1,2,2', '[REDACTED]', '%5BREDACTED%5D', None):
            state = {'exchanges': [{**exchange, 'request': {'body': {'aweme_ids': ids}}}]}
            self.assertTrue(batch.already_requested(request, state, 'other'))
        state = {'exchanges': [{**exchange, 'request': {'body': {'aweme_ids': '1'}}}]}
        self.assertFalse(batch.already_requested(request, state, 'other'))
        self.assertTrue(batch.already_requested(request, {'outputs': [{'path': 'files/response-ab.json'}]}, 'ab'))
        self.assertTrue(batch.already_requested(request, {'pending_writes': ['ab']}, 'ab'))
        self.assertTrue(batch.already_requested(request, {'status': 'in_flight', 'retry_attempts': {'ab': 1}}, 'ab'))

    def test_upgrade_only_releases_a_2xx_failure_with_an_explicit_non_charge(self):
        request = batch.prepare(batch.PLAY_COUNTS, {'aweme_ids': '1,2'})
        for basis, failure, blocked in [('uncharged', 'remote', False), ('uncharged', None, True),
                                        ('rejected', 'remote', True), ('unknown', 'remote', True),
                                        ('reported_charged', 'remote', True), ('success', None, True)]:
            entry = {'wire_url': 'https://example.invalid' + request.path, 'response': {'http_status': 200},
                     'billing': {'basis': basis}, 'failure_kind': failure,
                     'request': {'body': {'aweme_ids': '2,1'}}}
            self.assertEqual(batch.already_requested(request, {'exchanges': [entry]}, 'other'), blocked)
            if not blocked:
                self.assertTrue(batch.already_requested(request, {'exchanges': [
                    {**entry, 'billing': {'basis': 'unknown'}}, entry]}, 'other'))

    def test_interruption_respects_the_recorded_path_before_the_cached_endpoint_list(self):
        state = {'status': 'in_flight', 'pending_writes': ['old'],
                 'pending_transmissions': {'normalized': batch.PLAY_COUNTS},
                 'catalog_snapshot': {'endpoints': {batch.POSTS: {}, batch.PLAY_COUNTS: {}}}}
        batch.preserve_interrupted_batch(state)
        self.assertEqual(state['interrupted_batch_paths'], [batch.PLAY_COUNTS])
        self.assertFalse(batch.already_requested(batch.prepare(batch.POSTS, {'post_ids': 't3_a'}),
                                                 state, 'other'))

    def test_replay_key_drops_order_and_repetition_but_preserves_exact_ids(self):
        def key(ids):
            return batch.prepare(batch.PLAY_COUNTS, {'aweme_ids': ids}).key
        self.assertEqual(key('1,2'), key('2, 1,2'))
        self.assertNotEqual(key('1,2'), key('1,3'))
        self.assertNotEqual(key('9007199254740992'), key('9007199254740993'))
        self.assertIsNone(batch.prepare('/api/v1/tiktok/app/v3/fetch_one_video', {'aweme_ids': '1,2'}))
    def test_cost_comparison_uses_current_catalog_and_counts_distinct_inputs(self):
        prices = {batch.PLAY_SINGLE: {'c': 0.001}}
        for count in (1, 9, 10, 11, 20):
            ids = [str(i) for i in range(count)]
            videos = batch.prepare(batch.PLAY_COUNTS, {'aweme_ids': ','.join(ids)})
            self.assertEqual(batch.estimate(videos, 0.02, prices)['single_requests']['cheaper'], count < 20)
        self.assertNotIn('single_requests', batch.estimate(videos, 0.02, {}))
        repeated = batch.prepare(batch.PLAY_COUNTS, {'aweme_ids': '1,1'})
        self.assertEqual(batch.estimate(repeated, 0.02, {batch.PLAY_SINGLE: {'c': 0.003}})[
            'single_requests']['estimated_usd'], 0.003)

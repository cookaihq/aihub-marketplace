"""Shipped configuration HTTP API -> original resolver and transaction, synthetic roots only."""
from http.cookiejar import CookieJar
import json
import os
from pathlib import Path
import sys
import subprocess
import tempfile
import threading
import unittest
from unittest.mock import patch
from urllib.request import Request, ProxyHandler, HTTPCookieProcessor, build_opener
from urllib.error import HTTPError

MARKET = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(MARKET / 'aihub-studio/shared'), str(MARKET / 'aihub-studio/ui')]
from adapter import build
from skill_ui import server


class FieldScopes(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(dir=os.environ['TEMP'], prefix='studio-scopes-')
        self.addCleanup(temporary.cleanup)
        self.project = Path(temporary.name).resolve()
        self.user = self.project / 'user'
        self.user.mkdir()
        options = dict(plugin='aihub-studio', skill='aihub-audio', agent='codex',
                       global_enabled=True, save_scope='global', config_dir=str(self.user / 'agent'))
        environment = dict(os.environ, HOME=str(self.user), USERPROFILE=str(self.user),
                           AIHUB_UI_OPTIONS=json.dumps(options))
        for key in list(environment):
            if key.startswith(('AIHUB_', 'TIKIN_')) and key != 'AIHUB_UI_OPTIONS':
                environment.pop(key)
        isolated = patch.dict(os.environ, environment, clear=True)
        isolated.start()
        self.addCleanup(isolated.stop)
        self.adapter = build(self.project)
        (self.project / 'runtime').mkdir()
        self.app = server.Server(self.adapter, self.project, 'configuration', self.project / 'runtime')
        thread = threading.Thread(target=self.app.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(lambda: (self.app.shutdown(), self.app.server_close(), thread.join(timeout=5)))
        self.client = build_opener(ProxyHandler({}), HTTPCookieProcessor(CookieJar()))
        self.csrf = self.request('/api/session', {'token': self.app.token})['csrf']

    def request(self, route, body=None):
        headers = {'Origin': self.app.origin, 'Content-Type': 'application/json'}
        if getattr(self, 'csrf', None):
            headers['X-CSRF-Token'] = self.csrf
        with self.client.open(Request(self.app.origin + route,
                data=None if body is None else json.dumps(body).encode(), headers=headers), timeout=30) as response:
            self.assertIn('no-store', response.headers['Cache-Control'])
            return json.load(response)

    def snapshot(self):
        return self.request('/api/state')['config']

    def target(self, snapshot, path):
        return next(layer['id'] for layer in snapshot['layers'] if layer['path'] == str(path))

    def field(self, snapshot, key):
        return next(field for field in snapshot['fields'] if field['id'] == key)

    def approve(self, changes, initial):
        preview = self.request('/api/preview', {'changes': changes, 'revision': initial['revision']})['config']
        for key, intent in changes.get('switches', {}).items():
            plan = preview['scope_plans'][key]
            if plan.get('cleanup'):
                intent['cleanup_token'] = plan['cleanup_token']
        changes['field_revisions'] = {f['id']: f['edit_revision'] for f in initial['fields']}
        changes['preview_tokens'] = preview.get('preview_tokens', {})
        return preview

    def test_switch_uses_real_loader_and_cleans_all_higher_sources_atomically(self):
        key = 'AIHUB_ELEVENLABS_DEFAULT_VOICE_ID'
        project = self.project / '.env.local.aihub-studio'
        shared = self.project / '.env.local'
        global_file = self.user / '.config/aihub-studio/.env'
        global_file.parent.mkdir(parents=True)
        project.write_text(key + '=project-voice\nUNRELATED=keep\n')
        shared.write_text(key + '=shared-voice\n')
        global_file.write_text(key + '=global-voice\n')
        initial = self.snapshot()
        self.assertEqual(initial.get('configuration_protocol'), 'field-scopes-v1')
        target = self.target(initial, global_file)
        changes = {'files': {}, 'switches': {key: {'target': target, 'mode': 'existing'}}}
        preview = self.request('/api/preview', {'changes': changes, 'revision': initial['revision']})['config']
        self.assertEqual(preview['scope_plans'][key]['state'], 'ready')
        self.assertIn('project-voice', project.read_text())
        self.approve(changes, initial)
        preview = self.request('/api/preview', {'changes': changes, 'revision': initial['revision']})['config']
        saved = self.request('/api/save', {'changes': changes, 'revision': initial['revision']})['config']
        self.assertEqual(self.field(saved, key)['effective']['value'], 'global-voice')
        self.assertEqual(self.field(saved, key)['effective']['source'], target)
        self.assertEqual(project.read_text(), 'UNRELATED=keep\n')
        self.assertEqual(shared.read_text(), '')
        reread = self.snapshot()
        self.assertEqual(self.field(reread, key)['effective']['source'], target)
        # A client recovering a lost save response can recognize this exact
        # completed projection without resubmitting the destructive switch.
        self.assertEqual(self.field(preview, key)['edit_revision'], self.field(reread, key)['edit_revision'])
        self.assertFalse(self.adapter.configuration.transaction.journal.exists())

    def test_voice_cache_survives_reload_and_failed_refresh_and_isolates_credentials(self):
        # Replace only the external transport, keeping the shipped pipe, resolver,
        # catalogue normalization and on-disk cache in the exercised path.
        fixture = self.project / 'network.mjs'
        calls, failure = self.project / 'calls.jsonl', self.project / 'fail'
        fixture.write_text("import {appendFileSync,existsSync,readFileSync} from 'node:fs';\n"
            "globalThis.fetch=async (url,init)=>{const body=JSON.parse(String(init?.body||'{}'));"
            "const offset=Number(body?.input?.offset??0);appendFileSync(" + json.dumps(str(calls)) + ",String(url)+'?offset='+offset+'\\n');"
            "const mode=existsSync(" + json.dumps(str(failure)) + ")?readFileSync(" + json.dumps(str(failure)) + ",'utf8'):'';"
            "if(offset&&mode==='auth')return new Response('{}',{status:401});"
            "if(offset&&mode==='json')return new Response('{');"
            "const total=mode==='empty'?0:offset&&mode==='changed'?1002:1001,limit=500;"
            "const count=Math.min(limit,Math.max(0,total-offset));"
            "const nextOffset=offset+count<total?offset+count:null;"
            "if(offset&&mode==='headers')return new Response(JSON.stringify({task_id:'bad',status:'SUCCESS',data:{voices:'invalid'}}));"
            "const rows=Array.from({length:count},(_,i)=>({voice_id:'fixture-voice-'+(offset+i),name:mode==='updated'?'Updated':'Fixture',languages:['zh','en'],category:['narration'],metadata:{index:offset+i,keep:false}}));"
            "return new Response(JSON.stringify({task_id:'v-'+offset,model:'elevenlabs/public-voices',status:'SUCCESS',data:{voices:rows,total,limit,offset,has_more:nextOffset!==null,next_offset:nextOffset}}),{headers:{'Content-Type':'application/json'}});};\n")
        with patch.dict(os.environ, {'NODE_OPTIONS': '--import=' + fixture.as_uri()}):
            credential = self.project / '.env.local.aihub-studio'
            credential.write_text('AIHUB_API_KEY=synthetic-account-A\n')
            first = self.request('/api/elevenlabs-voices')
            self.assertIsInstance(first.get('saved_at'), (int, float))
            self.assertEqual(len(first['voices']), 1001)
            self.assertEqual(first['voices'][0]['voice_id'], 'fixture-voice-0')
            self.assertEqual(first['voices'][-1]['voice_id'], 'fixture-voice-1000')
            self.assertEqual(first['voices'][-1]['metadata'], {'index': 1000, 'keep': False})
            self.assertEqual([int(url.split('offset=')[1]) for url in calls.read_text().splitlines()], [0, 500, 1000])
            cache = self.user / '.config/aihub-studio/cache/voice-library'
            path, = cache.glob('*.json')
            previous = path.read_bytes()
            second = self.request('/api/elevenlabs-voices')
            self.assertEqual(second['saved_at'], first['saved_at'])
            self.assertEqual(len(calls.read_text().splitlines()), 3)
            for mode in ('auth', 'json', 'headers', 'changed'):
                failure.write_text(mode)
                with self.assertRaises(HTTPError) as error:
                    self.request('/api/elevenlabs-voices/refresh', {})
                self.assertEqual(error.exception.code, 502)
                self.assertEqual(path.read_bytes(), previous)
                self.assertEqual(self.request('/api/elevenlabs-voices')['saved_at'], first['saved_at'])
            failure.write_text('updated')
            updated = self.request('/api/elevenlabs-voices/refresh', {})
            self.assertEqual(updated['voices'][0]['voice_name'], 'Updated')
            self.assertGreater(updated['saved_at'], first['saved_at'])
            self.assertEqual(json.loads(path.read_bytes())['voices'], updated['voices'])
            failure.write_text('empty')
            empty = self.request('/api/elevenlabs-voices/refresh', {})
            self.assertEqual(empty['voices'], [])
            self.assertEqual(json.loads(path.read_bytes())['voices'], [])
            failure.unlink()
            credential.write_text('AIHUB_API_KEY=synthetic-account-B\n')
            other = self.request('/api/elevenlabs-voices')
            self.assertGreater(other['saved_at'], first['saved_at'])
            self.assertEqual(credential.read_text(), 'AIHUB_API_KEY=synthetic-account-B\n')

    def test_directory_rejects_an_account_change_between_identity_and_download(self):
        fixture = self.project / 'network.mjs'
        credential = self.project / '.env.local.aihub-studio'
        credential.write_text('AIHUB_API_KEY=synthetic-account-A\n')
        # The transport response changes the configured account during download.
        # A successful response still belongs only to the key actually requested.
        fixture.write_text("import {writeFileSync} from 'node:fs';\n"
            "globalThis.fetch=async()=>{writeFileSync(" + json.dumps(str(credential)) +
            ",'AIHUB_API_KEY=synthetic-account-B\\n');return new Response(JSON.stringify("
            "{task_id:'v-0',model:'elevenlabs/public-voices',status:'SUCCESS',data:{voices:[{voice_id:'account-A-voice',name:'Account A'}],total:1,limit:500,offset:0,has_more:false,next_offset:null}}),"
            "{headers:{'Content-Type':'application/json'}});};\n")
        with patch.dict(os.environ, {'NODE_OPTIONS': '--import=' + fixture.as_uri()}):
            with self.assertRaises(HTTPError) as error:
                self.request('/api/elevenlabs-voices')
            self.assertEqual(error.exception.code, 409)
        cache = self.user / '.config/aihub-studio/cache/voice-library'
        self.assertFalse(list(cache.glob('*.json')))

    def test_choice_is_bound_to_input_and_revision_and_public_values_stay_masked(self):
        key = 'AIHUB_API_KEY'
        project = self.project / '.env.local.aihub-studio'
        global_file = self.user / '.config/aihub-studio/.env'
        global_file.parent.mkdir(parents=True)
        project.write_text(key + '=synthetic-project-A\n')
        global_file.write_text(key + '=synthetic-global-B\n')
        initial = self.snapshot()
        source, target = self.target(initial, project), self.target(initial, global_file)
        changes = {'files': {source: {key: {'op': 'set', 'value': 'synthetic-entered-C'}}},
            'switches': {key: {'target': target, 'mode': 'input'}}}
        preview = self.request('/api/preview', {'changes': changes, 'revision': initial['revision']})['config']
        plan = preview['scope_plans'][key]
        self.assertEqual(plan['state'], 'choice')
        for value in ('synthetic-project-A', 'synthetic-global-B', 'synthetic-entered-C'):
            self.assertNotIn(value, json.dumps(preview))
        changes['switches'][key].update(choice='input', choice_token=plan['choice_token'])
        changes['files'][source][key]['value'] = 'synthetic-entered-D'
        failed = self.request('/api/save', {'changes': changes, 'revision': initial['revision']})
        self.assertEqual(failed['config']['field_results'][key]['status'], 'failed')
        self.assertIn('synthetic-project-A', project.read_text())
        preview = self.request('/api/preview', {'changes': changes, 'revision': initial['revision']})['config']
        changes['switches'][key]['choice_token'] = preview['scope_plans'][key]['choice_token']
        checked = self.request('/api/preview', {'changes': changes, 'revision': initial['revision']})['config']
        self.assertEqual(checked['scope_plans'][key]['state'], 'ready')
        self.approve(changes, initial)
        checked = self.request('/api/preview', {'changes': changes, 'revision': initial['revision']})['config']
        saved = self.request('/api/save', {'changes': changes, 'revision': initial['revision']})['config']
        self.assertEqual(self.field(saved, key)['effective']['source'], target)
        self.assertEqual(project.read_text(), '')
        self.assertIn('synthetic-entered-D', global_file.read_text())
        self.assertEqual(self.field(checked, key)['edit_revision'], self.field(saved, key)['edit_revision'])
        failed = self.request('/api/save', {'changes': changes, 'revision': initial['revision']})
        self.assertEqual(failed['config']['field_results'][key]['code'], 'conflict')

    def test_subset_dependencies_missing_key_and_required_deletion(self):
        project = self.project / '.env.local.aihub-studio'
        project.write_text('AIHUB_MODEL_FALLBACK_POLICY=off\n')
        initial = self.snapshot()
        target = self.target(initial, project)
        def save(edits, snapshot):
            return self.request('/api/save', {'revision': snapshot['revision'],
                'changes': {'files': {target: edits}, 'switches': {}}})['config']
        saved = save({'AIHUB_MODEL_FALLBACK_POLICY': {'op': 'set', 'value': 'confirm'}}, initial)
        self.assertEqual(self.field(saved, 'AIHUB_MODEL_FALLBACK_POLICY')['effective']['value'], 'confirm')
        self.assertFalse(self.field(saved, 'AIHUB_API_KEY')['effective']['configured'])
        saved = save({'AIHUB_API_KEY': {'op': 'set', 'value': 'synthetic-only-key'}}, saved)
        self.assertEqual(save({'AIHUB_API_KEY': {'op': 'unset'}}, saved)['field_results']['AIHUB_API_KEY']['status'], 'failed')
        self.assertIn('synthetic-only-key', project.read_text())

    def test_partial_save_receipt_and_unrelated_concurrent_fields(self):
        path = self.project / '.env.local.aihub-studio'
        path.write_text('UNRELATED=keep\n')
        initial = self.snapshot()
        target = self.target(initial, path)
        revisions = {f['id']: f['edit_revision'] for f in initial['fields']}
        def save(values, request_id):
            return self.request('/api/save', {'request_id': 'reliability-' + request_id, 'revision': initial['revision'],
                'changes': {'files': {target: {key: {'op': 'set', 'value': value} for key, value in values.items()}},
                    'switches': {}, 'field_revisions': revisions}})
        first = save({'AIHUB_API_KEY': 'synthetic-local-key', 'AIHUB_MODEL_FALLBACK_POLICY': 'invalid'}, 'partial')
        self.assertEqual(first['config']['field_results']['AIHUB_API_KEY']['status'], 'saved')
        self.assertEqual(first['config']['field_results']['AIHUB_MODEL_FALLBACK_POLICY']['status'], 'failed')
        before = path.read_bytes()
        self.assertEqual(save({'AIHUB_API_KEY': 'synthetic-local-key', 'AIHUB_MODEL_FALLBACK_POLICY': 'invalid'}, 'partial'), first)
        self.assertEqual(path.read_bytes(), before)
        second = save({'AIHUB_API_KEY': 'stale-edit', 'AIHUB_ELEVENLABS_DEFAULT_VOICE_ID': 'voice-two'}, 'concurrent')
        self.assertEqual(second['config']['field_results']['AIHUB_API_KEY']['code'], 'conflict')
        self.assertEqual(second['config']['field_results']['AIHUB_ELEVENLABS_DEFAULT_VOICE_ID']['status'], 'saved')
        self.assertIn('UNRELATED=keep', path.read_text())
        self.assertIn('AIHUB_API_KEY="synthetic-local-key"', path.read_text())
        self.assertEqual(self.field(self.snapshot(), 'AIHUB_ELEVENLABS_DEFAULT_VOICE_ID')['effective']['value'], 'voice-two')

    def test_first_global_save_ignores_project_write_and_git_availability(self):
        project = self.project / 'unwritable-project'
        project.mkdir()
        self.app.adapter = build(project)
        initial = self.snapshot()
        target = self.user / '.config/aihub-studio/.env'
        self.assertFalse(target.parent.exists())
        run, mkdir, os_open = subprocess.run, Path.mkdir, os.open
        def no_git(command, *args, **kwargs):
            if Path(command[0]).stem.lower() == 'git':
                raise FileNotFoundError('synthetic missing Git')
            return run(command, *args, **kwargs)
        def denied_mkdir(path, *args, **kwargs):
            if path.is_relative_to(project):
                raise PermissionError('synthetic project write denial')
            return mkdir(path, *args, **kwargs)
        def denied_open(path, flags, *args, **kwargs):
            if Path(path).is_relative_to(project) and flags & (os.O_WRONLY | os.O_RDWR | os.O_CREAT):
                raise PermissionError('synthetic project write denial')
            return os_open(path, flags, *args, **kwargs)
        with patch('subprocess.run', side_effect=no_git), patch.object(Path, 'mkdir', denied_mkdir), patch('os.open', side_effect=denied_open):
            result = self.request('/api/save', {'revision': initial['revision'], 'changes': {
                'files': {self.target(initial, target): {'AIHUB_API_KEY': {'op': 'set', 'value': 'synthetic-first-global'}}}, 'switches': {}}})
        self.assertEqual(result['config']['field_results']['AIHUB_API_KEY']['status'], 'saved')
        self.assertIn('synthetic-first-global', target.read_text())
        self.assertEqual(self.field(self.snapshot(), 'AIHUB_API_KEY')['effective']['source'], self.target(initial, target))
        self.assertEqual(list(project.iterdir()), [])

    def test_two_projects_merge_concurrent_global_fields_under_shared_coordination(self):
        from concurrent.futures import ThreadPoolExecutor
        other_project = self.project / 'another-project'
        other_project.mkdir()
        adapter = build(other_project)
        self.assertEqual(self.adapter.configuration.transaction.directory, adapter.configuration.transaction.directory)
        app = server.Server(adapter, other_project, 'configuration', self.project / 'runtime')
        thread = threading.Thread(target=app.serve_forever, daemon=True);thread.start()
        self.addCleanup(lambda: (app.shutdown(), app.server_close(), thread.join(timeout=5)))
        client = build_opener(ProxyHandler({}), HTTPCookieProcessor(CookieJar()))
        csrf = None
        def request(route, body=None):
            headers = {'Origin': app.origin, 'Content-Type': 'application/json', 'X-CSRF-Token': csrf or ''}
            with client.open(Request(app.origin + route, data=None if body is None else json.dumps(body).encode(), headers=headers), timeout=30) as response:
                return json.load(response)
        csrf = request('/api/session', {'token': app.token})['csrf']
        first, second = self.snapshot(), request('/api/state')['config']
        target = self.user / '.config/aihub-studio/.env'
        def payload(snapshot, key, value):
            return {'revision': snapshot['revision'], 'changes': {'files': {self.target(snapshot, target): {key: {'op': 'set', 'value': value}}}, 'switches': {}}}
        with ThreadPoolExecutor(max_workers=2) as pool:
            jobs = [pool.submit(self.request, '/api/save', payload(first, 'AIHUB_API_KEY', 'synthetic-shared-key')),
                    pool.submit(request, '/api/save', payload(second, 'AIHUB_ELEVENLABS_DEFAULT_VOICE_ID', 'shared-voice'))]
            results = [job.result() for job in jobs]
        self.assertTrue(all(next(iter(result['config']['field_results'].values()))['status'] == 'saved' for result in results))
        saved = self.snapshot()
        self.assertTrue(self.field(saved, 'AIHUB_API_KEY')['effective']['configured'])
        self.assertEqual(self.field(saved, 'AIHUB_ELEVENLABS_DEFAULT_VOICE_ID')['effective']['value'], 'shared-voice')

    def test_real_tracked_higher_source_blocks_the_entire_switch(self):
        key = 'AIHUB_ELEVENLABS_DEFAULT_VOICE_ID'
        project = self.project / '.env.local.aihub-studio'
        shared = self.project / '.env.local'
        global_file = self.user / '.config/aihub-studio/.env'
        global_file.parent.mkdir(parents=True)
        project.write_text(key + '=project-A\n')
        shared.write_text(key + '=project-B\n')
        global_file.write_text(key + '=global-C\n')
        def git(*args):
            return subprocess.run(['git', '-C', str(self.project), *args], capture_output=True, check=True).stdout
        git('init', '--quiet')
        git('add', '--', shared.name)
        index = git('ls-files', '--stage')
        before = {path: path.read_bytes() for path in (project, shared, global_file)}
        initial = self.snapshot()
        changes = {'files': {}, 'switches': {key: {'target': self.target(initial, global_file), 'mode': 'existing'}}}
        self.approve(changes, initial)
        failed = self.request('/api/save', {'changes': changes, 'revision': initial['revision']})
        self.assertEqual(failed['config']['field_results'][key]['code'], 'tracked')
        self.assertEqual(before, {path: path.read_bytes() for path in before})
        self.assertEqual(index, git('ls-files', '--stage'))

    def test_process_override_blocks_switch_and_failed_second_write_rolls_back(self):
        from importlib import import_module
        persistence = import_module('persistence')
        key = 'AIHUB_ELEVENLABS_DEFAULT_VOICE_ID'
        project = self.project / '.env.local.aihub-studio'
        shared = self.project / '.env.local'
        global_file = self.user / '.config/aihub-studio/.env'
        global_file.parent.mkdir(parents=True)
        project.write_text(key + '=project-A\n')
        shared.write_text(key + '=project-B\n')
        global_file.write_text(key + '=global-C\n')
        before = {path: path.read_bytes() for path in (project, shared, global_file)}
        with patch.dict(os.environ, {key: 'synthetic-process-voice'}):
            initial = self.snapshot()
            changes = {'files': {}, 'switches': {key: {'target': self.target(initial, global_file), 'mode': 'existing'}}}
            preview = self.request('/api/preview', {'changes': changes, 'revision': initial['revision']})['config']
            self.assertEqual(preview['scope_plans'][key]['state'], 'blocked')
            failed = self.request('/api/save', {'changes': changes, 'revision': initial['revision']})
            self.assertEqual(failed['config']['field_results'][key]['status'], 'failed')
        initial = self.snapshot()
        self.approve(changes, initial)
        replace = persistence.replace
        failures = []
        def fail_second(path, content, expected, *args, **kwargs):
            if Path(path) == shared and content == b'' and not failures:
                failures.append(True)
                raise PermissionError('synthetic second configuration write failure')
            return replace(path, content, expected, *args, **kwargs)
        with patch.object(persistence, 'replace', side_effect=fail_second):
            failed = self.request('/api/save', {'changes': changes, 'revision': initial['revision']})
            self.assertEqual(failed['config']['field_results'][key]['status'], 'failed')
        self.assertTrue(failures)
        self.assertEqual(before, {path: path.read_bytes() for path in before})
        self.assertEqual(self.field(self.snapshot(), key)['effective']['value'], 'project-A')
        self.assertFalse(self.adapter.configuration.transaction.journal.exists())

    def test_unset_key_empty_switch_reports_empty_attribution_and_direct_project_save_succeeds(self):
        project = self.project / '.env.local.aihub-studio'
        initial = self.snapshot()
        target = self.target(initial, project)
        preview = self.request('/api/preview', {
            'revision': initial['revision'],
            'changes': {'files': {}, 'switches': {'AIHUB_API_KEY': {'target': target, 'mode': 'input'}}},
        })['config']
        self.assertEqual(preview['scope_plans']['AIHUB_API_KEY']['state'], 'blocked')
        self.assertEqual(
            preview['scope_plans']['AIHUB_API_KEY']['message'],
            '请先填写有效内容，空值保存后不会在该位置生效。',
        )
        saved = self.request('/api/save', {
            'revision': initial['revision'],
            'changes': {'files': {target: {'AIHUB_API_KEY': {'op': 'set', 'value': 'synthetic-project-direct'}}}, 'switches': {}},
        })['config']
        self.assertEqual(saved['field_results']['AIHUB_API_KEY']['status'], 'saved')
        self.assertEqual(self.field(saved, 'AIHUB_API_KEY')['effective']['source'], target)
        self.assertIn('AIHUB_API_KEY="synthetic-project-direct"', project.read_text(encoding='utf-8'))


if __name__ == '__main__':
    unittest.main()

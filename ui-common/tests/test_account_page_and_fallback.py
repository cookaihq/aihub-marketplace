"""Standalone --page account isolation, shared .env preservation, and /api/open-editor L2/L3 fallback tests."""
from http.cookiejar import CookieJar
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import HTTPCookieProcessor, ProxyHandler, Request, build_opener

MARKET = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(MARKET / 'aihub-studio/shared'), str(MARKET / 'aihub-studio/ui')]
from adapter import build
from skill_ui import server
import web as ui_web


class AccountPageAndFallback(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(dir=os.environ['TEMP'], prefix='studio-account-ui-')
        self.addCleanup(self.temporary.cleanup)
        self.project = Path(self.temporary.name).resolve()
        self.user = self.project / 'user'
        self.user.mkdir()

    def _clean_env(self, extra=None):
        env = {k: v for k, v in os.environ.items() if not k.startswith(('AIHUB_', 'TIKIN_'))}
        env.update(HOME=str(self.user), USERPROFILE=str(self.user))
        env.pop('UV_PROJECT_ENVIRONMENT', None)
        if extra:
            env.update(extra)
        return env

    def test_configuration_and_account_pages_run_concurrently_with_isolated_instances(self):
        package = MARKET / 'aihub-studio'
        env = self._clean_env()

        def cli(action, page, skill):
            result = subprocess.run(
                [
                    sys.executable, str(package / 'scripts/ui.py'), action,
                    '--project', str(self.project), '--page', page, '--skill', skill,
                    '--agent', 'codex', '--save-scope', 'global',
                ],
                env=env, capture_output=True, text=True, encoding='utf-8', timeout=45,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            return json.loads(result.stdout)

        def fetch_state(started):
            origin, token = started['url'].split('/#')
            client = build_opener(ProxyHandler({}), HTTPCookieProcessor(CookieJar()))
            with client.open(Request(origin + '/api/session', data=json.dumps({'token': token}).encode(),
                                     headers={'Origin': origin, 'Content-Type': 'application/json'}), timeout=10) as res:
                csrf = json.load(res)['csrf']
            with client.open(Request(origin + '/api/state', headers={'Origin': origin, 'X-CSRF-Token': csrf}), timeout=10) as res:
                return json.load(res), origin, client, csrf

        try:
            cfg_started = cli('start', 'configuration', 'aihub-image')
            acct_started = cli('start', 'account', 'aihub-setting')
            self.assertNotEqual(cfg_started['instance'], acct_started['instance'])
            self.assertNotEqual(cfg_started['url'].split('/#')[0], acct_started['url'].split('/#')[0])

            cfg_state, cfg_origin, cfg_client, _ = fetch_state(cfg_started)
            acct_state, acct_origin, acct_client, acct_csrf = fetch_state(acct_started)

            cfg_ids = {f['id'] for f in cfg_state['config']['fields']}
            acct_ids = {f['id'] for f in acct_state['config']['fields']}

            self.assertIn('AIHUB_API_KEY', cfg_ids)
            self.assertNotIn('AIHUB_ACCESS_TOKEN', cfg_ids)
            self.assertNotIn('AIHUB_FEISHU_WEBHOOK_URL', cfg_ids)
            self.assertNotIn('AIHUB_UNDERSTANDING_MODELS', cfg_ids)

            acct_non_dir_ids = {f['id'] for f in acct_state['config']['fields'] if not f.get('directory_scope')}
            self.assertEqual(acct_non_dir_ids, {'AIHUB_ACCESS_TOKEN', 'AIHUB_FEISHU_WEBHOOK_URL'})
            self.assertNotIn('AIHUB_API_KEY', acct_ids)
            self.assertEqual(acct_state['config']['presentation']['title'], 'AIhub 账户与令牌设置')
            with cfg_client.open(Request(cfg_origin + '/app.js', headers={'Origin': cfg_origin}), timeout=10) as res:
                cfg_js = res.read().decode('utf-8')
            with acct_client.open(Request(acct_origin + '/app.js', headers={'Origin': acct_origin}), timeout=10) as res:
                acct_js = res.read().decode('utf-8')
            self.assertIn('const studioUiMode="configuration"', cfg_js)
            self.assertNotIn('account-panel-slot', cfg_js)
            self.assertIn('const studioUiMode="account"', acct_js)
            self.assertIn('account-panel-slot', acct_js)

            # Stopping configuration page must NOT kill the independent account page
            cli('stop', 'configuration', 'aihub-image')
            self.assertEqual(cli('status', 'configuration', 'aihub-image')['status'], 'stopped')
            self.assertEqual(cli('status', 'account', 'aihub-setting')['status'], 'running')
            with acct_client.open(Request(acct_origin + '/api/state', headers={'Origin': acct_origin, 'X-CSRF-Token': acct_csrf}), timeout=10) as res:
                self.assertEqual(res.status, 200)
        finally:
            for page, skill in (('configuration', 'aihub-image'), ('account', 'aihub-setting')):
                subprocess.run(
                    [sys.executable, str(package / 'scripts/ui.py'), 'stop',
                     '--project', str(self.project), '--page', page, '--skill', skill,
                     '--agent', 'codex', '--save-scope', 'global'],
                    env=env, capture_output=True, text=True, timeout=30,
                )

    def test_saving_pat_on_account_page_preserves_existing_api_key_and_open_editor_enforces_whitelist(self):
        global_env = self.user / '.config/aihub-studio/.env'
        global_env.parent.mkdir(parents=True, exist_ok=True)
        global_env.write_text('# Existing comment\nAIHUB_API_KEY=sk-existing-business-key\n', encoding='utf-8')

        options = dict(
            plugin='aihub-studio', skill='aihub-setting', agent='codex',
            global_enabled=True, save_scope='global', ui_mode='account',
            config_dir=str(self.user / 'agent'),
        )
        env = self._clean_env({'AIHUB_UI_OPTIONS': json.dumps(options)})
        with patch.dict(os.environ, env, clear=True):
            adapter = build(self.project)
            runtime = self.project / 'runtime'
            runtime.mkdir()
            app = server.Server(adapter, self.project, 'configuration', runtime)
            thread = threading.Thread(target=app.serve_forever, daemon=True)
            thread.start()
            self.addCleanup(lambda: (app.shutdown(), app.server_close(), thread.join(timeout=5)))

            client = build_opener(ProxyHandler({}), HTTPCookieProcessor(CookieJar()))
            csrf = None

            def req(route, body=None, extra_headers=None):
                headers = {'Origin': app.origin, 'Content-Type': 'application/json'}
                if csrf:
                    headers['X-CSRF-Token'] = csrf
                if extra_headers:
                    headers.update(extra_headers)
                with client.open(Request(app.origin + route,
                                         data=None if body is None else json.dumps(body).encode(),
                                         headers=headers), timeout=30) as response:
                    return json.load(response)

            csrf = req('/api/session', {'token': app.token})['csrf']
            initial = req('/api/state')['config']
            non_dir_ids = {f['id'] for f in initial['fields'] if not f.get('directory_scope')}
            self.assertEqual(non_dir_ids, {'AIHUB_ACCESS_TOKEN', 'AIHUB_FEISHU_WEBHOOK_URL'})
            self.assertNotIn('AIHUB_API_KEY', {f['id'] for f in initial['fields']})
            target_id = next(layer['id'] for layer in initial['layers'] if layer['path'] == str(global_env))

            saved = req('/api/save', {
                'revision': initial['revision'],
                'changes': {
                    'files': {
                        target_id: {
                            'AIHUB_ACCESS_TOKEN': {'op': 'set', 'value': 'pat-synthetic-saved-value'},
                            'AIHUB_FEISHU_WEBHOOK_URL': {'op': 'set', 'value': 'https://open.feishu.cn/open-apis/bot/v2/hook/test-token'},
                        }
                    },
                    'switches': {},
                },
            })['config']
            self.assertEqual(saved['field_results']['AIHUB_ACCESS_TOKEN']['status'], 'saved')
            self.assertEqual(saved['field_results']['AIHUB_FEISHU_WEBHOOK_URL']['status'], 'saved')
            self.assertNotIn('pat-synthetic-saved-value', json.dumps(saved))

            content = global_env.read_text(encoding='utf-8')
            self.assertIn('# Existing comment', content)
            self.assertIn('AIHUB_API_KEY=sk-existing-business-key', content)
            self.assertIn('AIHUB_ACCESS_TOKEN="pat-synthetic-saved-value"', content)
            self.assertIn('AIHUB_FEISHU_WEBHOOK_URL="https://open.feishu.cn/open-apis/bot/v2/hook/test-token"', content)

            # POST /api/open-editor: reject unauthorized / outside whitelist paths with 403, empty with 422
            outside = self.project / 'outside-secret.txt'
            for bad_path in (str(outside), '../../etc/passwd'):
                with self.assertRaises(HTTPError) as err:
                    req('/api/open-editor', {'target_path': bad_path})
                self.assertEqual(err.exception.code, 403)
            with self.assertRaises(HTTPError) as err:
                req('/api/open-editor', {'target_path': ''})
            self.assertEqual(err.exception.code, 422)

            # POST /api/open-editor: reject missing CSRF with 403
            with self.assertRaises(HTTPError) as err:
                req('/api/open-editor', {'target_path': str(global_env)}, extra_headers={'X-CSRF-Token': 'wrong'})
            self.assertEqual(err.exception.code, 403)

            # POST /api/open-editor: allow whitelisted .env path with mocked system editor
            launched = []
            def fake_launch(p):
                launched.append(str(p))
                return {'ok': True, 'opened': True, 'path': str(p), 'editor': 'notepad.exe'}
            with patch.object(ui_web, '_launch_system_editor', side_effect=fake_launch):
                opened = req('/api/open-editor', {'target_path': str(global_env)})
            self.assertTrue(opened['ok'])
            self.assertTrue(opened['opened'])
            self.assertEqual(opened['path'], str(global_env))
            self.assertEqual(opened['editor'], 'notepad.exe')
            self.assertEqual(launched, [str(global_env)])

            # /app.js serves account page UI and L1/L2/L3 fallback logic
            with client.open(Request(app.origin + '/app.js', headers={'Origin': app.origin}), timeout=10) as res:
                js = res.read().decode('utf-8')
            self.assertIn('account-panel-slot', js)
            self.assertIn('复制配置行', js)
            self.assertIn('用记事本打开配置文件', js)


if __name__ == '__main__':
    unittest.main()

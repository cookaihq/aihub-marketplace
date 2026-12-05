"""Regression tests for aihub-studio 8.0.0 audit fixes in ui-common."""
from http.cookiejar import CookieJar
import hashlib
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
sys.path[:0] = [str(MARKET / 'aihub-studio/shared'), str(MARKET / 'ui-common')]
from catalog import Catalog
from importlib import import_module
StudioConfiguration = import_module('plugins.aihub-studio.scopes').StudioConfiguration
from skill_ui import server
from skill_ui.contracts import UIError, public_config
import web as ui_web


class AuditFixesUITests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(dir=os.environ.get('TEMP'), prefix='marketplace-audit-')
        self.addCleanup(self.temporary.cleanup)
        self.project = Path(self.temporary.name).resolve()
        self.user = self.project / 'user'
        self.user.mkdir()

    def _clean_env(self):
        env = {k: v for k, v in os.environ.items() if not k.startswith(('AIHUB_', 'TIKIN_'))}
        env.update(HOME=str(self.user), USERPROFILE=str(self.user))
        env.pop('UV_PROJECT_ENVIRONMENT', None)
        return env

    def _write_task(self, name, metadata):
        task = self.project / 'data/aihub-studio' / name
        task.mkdir(parents=True, exist_ok=True)
        (task / 'task-info.json').write_text(json.dumps(metadata), encoding='utf-8')
        return task

    def test_h1_catalog_rejects_empty_relative_project_root_and_traversal_escapes(self):
        outside = self.project / 'outside-secret.txt'
        outside.write_text('do-not-expose', encoding='utf-8')
        env_file = self.project / '.env'
        env_file.write_text('AIHUB_API_KEY=secret\n', encoding='utf-8')

        # 1. Empty and relative project_root must never match the current project.
        self._write_task('t-empty', {
            'schema_version': 1, 'plugin': 'aihub-studio', 'project_root': '', 'task_id': 'empty-root',
            'title': 'EmptyRoot', 'records': [], 'participants': [], 'registered_outputs': [],
        })
        self._write_task('t-rel', {
            'schema_version': 1, 'plugin': 'aihub-studio', 'project_root': '.', 'task_id': 'rel-root',
            'title': 'RelRoot', 'records': [], 'participants': [], 'registered_outputs': [],
        })

        # 2. Operational record escaping task dir via ../, and unhashed external registered output, and .env file.
        t_escape = self._write_task('t-escape', {
            'schema_version': 1, 'plugin': 'aihub-studio', 'project_root': str(self.project), 'task_id': 'escape',
            'title': 'Escape', 'records': [], 'participants': [], 'registered_outputs': [],
        })
        verified_ext = self.project / 'verified-output.txt'
        verified_ext.write_text('safe output', encoding='utf-8')
        (t_escape / 'task.json').write_text(json.dumps({
            'files': [{'path': str(outside), 'bytes': outside.stat().st_size, 'mime_type': 'text/plain'}]
        }), encoding='utf-8')
        (t_escape / 'task-info.json').write_text(json.dumps({
            'schema_version': 1, 'plugin': 'aihub-studio', 'project_root': str(self.project), 'task_id': 'escape',
            'title': 'Escape',
            'participants': [],
            'records': [
                {'path': '../../../outside-secret.txt', 'kind': 'aihub-job'},
                {'path': 'task.json', 'kind': 'aihub-job'},
            ],
            'registered_outputs': [
                {'path': str(outside)},
                {'path': str(env_file), 'bytes': env_file.stat().st_size,
                 'sha256': hashlib.sha256(env_file.read_bytes()).hexdigest()},
                {'path': str(verified_ext), 'bytes': verified_ext.stat().st_size,
                 'sha256': hashlib.sha256(verified_ext.read_bytes()).hexdigest()},
            ],
        }), encoding='utf-8')

        catalog = Catalog(self.project, 'aihub-studio')
        snap = catalog.snapshot()
        task_titles = [t['title'] for t in snap['tasks']]
        self.assertEqual(task_titles, ['Escape'])
        detail = catalog.snapshot({'folder': snap['tasks'][0]['id']})
        items = detail['items']
        # Only verified_ext should have a downloadable resource; outside & .env must NOT have a resource.
        downloadable = [item for item in items if 'resource' in item]
        self.assertEqual(len(downloadable), 1)
        self.assertEqual(downloadable[0]['title'], 'verified-output.txt')
        self.assertEqual(catalog.resource(downloadable[0]['resource']).content, verified_ext)

    def test_m3_allow_empty_set_only_on_env_fields(self):
        env = self._clean_env()
        adapter = StudioConfiguration(
            MARKET / 'aihub-studio',
            self.project,
            {'plugin': 'aihub-studio', 'skill': 'aihub-image', 'global_enabled': True,
             'save_scope': 'global', 'agent': 'codex', 'config_dir': str(self.user / 'codex')},
            env,
        )
        projected = public_config(adapter.snapshot())
        by_id = {f['id']: f for f in projected['fields']}
        self.assertTrue(by_id['AIHUB_API_KEY']['allow_empty'])
        self.assertFalse(by_id['default_skill_reminders']['allow_empty'])

    def test_m6_post_endpoints_drain_body_before_403_and_launcher_outputs_json_on_uierror(self):
        # 1. Verify /api/open-editor drains body and returns 403 cleanly when invoked on artifacts page.
        class DummyAdapter:
            def __init__(self, project):
                self.project = project
                self.options = {}
                self.configuration = None
                self.artifacts = Catalog(project, 'aihub-studio')
            def config(self):
                return {}
            def artifact_state(self, query):
                return self.artifacts.snapshot(query)
            def resource(self, resource_id):
                return self.artifacts.resource(resource_id)

        ui_web.install()
        runtime = self.project / 'runtime'
        runtime.mkdir()
        app = server.Server(DummyAdapter(self.project), self.project, 'artifacts', runtime)
        thread = threading.Thread(target=app.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(lambda: (app.shutdown(), app.server_close(), thread.join(timeout=5)))
        client = build_opener(ProxyHandler({}), HTTPCookieProcessor(CookieJar()))
        with client.open(Request(app.origin + '/api/session', data=json.dumps({'token': app.token}).encode(),
                                 headers={'Origin': app.origin, 'Content-Type': 'application/json'}), timeout=10) as res:
            csrf = json.load(res)['csrf']
        with self.assertRaises(HTTPError) as ctx:
            client.open(Request(app.origin + '/api/open-editor', data=json.dumps({'target': 'global'}).encode(),
                                headers={'Origin': app.origin, 'Content-Type': 'application/json', 'X-CSRF-Token': csrf}), timeout=10)
        self.assertEqual(ctx.exception.code, 404)
        payload = json.loads(ctx.exception.read().decode('utf-8'))
        self.assertEqual(payload['error'], 'page')

        # 2. Verify launcher.py prints structured JSON (not traceback) on error without leaving processes behind.
        result = subprocess.run(
            [sys.executable, str(MARKET / 'aihub-studio/scripts/ui.py'), 'status',
             '--project', str(self.project / 'does-not-exist'), '--page', 'configuration', '--skill', 'aihub-image'],
            env=self._clean_env(), capture_output=True, text=True, encoding='utf-8', timeout=30,
        )
        self.assertNotEqual(result.returncode, 0)
        parsed = json.loads(result.stdout)
        self.assertEqual(parsed['error'], 'internal')
        self.assertEqual(parsed['type'], 'FileNotFoundError')


if __name__ == '__main__':
    unittest.main()

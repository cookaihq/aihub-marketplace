"""Marketplace additions around the pinned Skill UI handler; vendored files remain unchanged."""
import json
import hmac
from importlib import import_module
import os
from pathlib import Path
import subprocess
import sys
from urllib.parse import parse_qs, urlsplit

from skill_ui import server
from skill_ui.contracts import UIError
from persistence import checked, git_safe, replace

ASSETS = Path(__file__).resolve().parent
CoreHandler = server.Handler


def _editor_command(path_str):
    if os.name == 'nt':
        return ['notepad.exe', path_str], 'notepad.exe'
    if sys.platform == 'darwin':
        return ['open', '-t', path_str], 'open -t'
    return ['xdg-open', path_str], 'xdg-open'


def _launch_system_editor(path_str):
    cmd, label = _editor_command(path_str)
    kwargs = {'stdin': subprocess.DEVNULL, 'stdout': subprocess.DEVNULL, 'stderr': subprocess.DEVNULL}
    if os.name == 'nt':
        kwargs['creationflags'] = getattr(subprocess, 'DETACHED_PROCESS', 0x00000008) | getattr(subprocess, 'CREATE_NEW_PROCESS_GROUP', 0x00000200)
    else:
        kwargs['start_new_session'] = True
    try:
        subprocess.Popen(cmd, **kwargs)
        return {'ok': True, 'opened': True, 'path': path_str, 'editor': label}
    except OSError as error:
        return {'ok': False, 'opened': False, 'path': path_str, 'editor': label,
                'message': f'无法启动系统编辑器（{label}）：{error}'}


def open_editor_for_configuration(configuration, target_path):
    """Validate target_path against the configuration whitelist, ensure private file exists, and launch OS editor."""
    if not isinstance(target_path, str) or not target_path.strip():
        raise UIError('target', '缺少目标配置文件路径。', 422)
    raw = target_path.strip()
    if any(c in raw for c in '\r\n\0'):
        raise UIError('target', '目标文件路径无效。', 422)
    allowed = configuration.allowed_editor_paths()
    norm_key = os.path.normcase(os.path.abspath(raw))
    if norm_key not in allowed:
        raise UIError('target', '拒绝打开未声明或只读的路径；仅允许打开当前配置中心声明的 .env 配置文件。', 403)
    canonical = allowed[norm_key]
    target = checked(canonical)
    git_safe(target, owner_path=configuration.project)
    if not target.exists():
        replace(target, b'', None, owner_path=configuration.project)
    return _launch_system_editor(str(target))


class MarketplaceHandler(CoreHandler):
    def post(self):
        parsed_path = urlsplit(self.path).path
        if parsed_path == '/api/open-editor':
            payload = self.body()
            self.check_origin(post=True)
            self.authorized()
            self.server.lifetime()
            if not hmac.compare_digest(self.headers.get('X-CSRF-Token', ''), self.server.csrf):
                raise UIError('csrf', '请重新打开页面。', 403)
            if self.server.page != 'configuration' or self.server.adapter.plugin != 'aihub-studio':
                raise UIError('page', '此页面不支持打开配置文件。', 404)
            if not isinstance(payload, dict) or set(payload.keys()) - {'target_path'}:
                raise UIError('payload', '仅允许传递 target_path，禁止传递任何密钥内容。', 422)
            with self.server.lock:
                result = open_editor_for_configuration(self.server.adapter.configuration, payload.get('target_path'))
            return self.send(200, result)
        if parsed_path == '/api/elevenlabs-voices/refresh':
            self.body()
            self.check_origin(post=True)
            self.authorized()
            self.server.lifetime()
            if not hmac.compare_digest(self.headers.get('X-CSRF-Token', ''), self.server.csrf):
                raise UIError('csrf', '请重新打开页面。', 403)
            ui_mode = self.server.adapter.options.get('ui_mode', 'configuration')
            if self.server.page != 'configuration' or self.server.adapter.plugin != 'aihub-studio' or ui_mode == 'account':
                raise UIError('page', '此页面不提供音色库。', 404)
            with self.server.lock:
                configuration = self.server.adapter.configuration
            return self.send(200, import_module('plugins.aihub-studio.web').eleven_library.load(
                configuration, refresh=True))
        return super().post()

    def send_header(self, keyword, value):
        ui_mode = self.server.adapter.options.get('ui_mode', 'configuration')
        if (keyword.lower() == 'content-security-policy' and self.server.page == 'configuration'
                and self.server.adapter.plugin == 'aihub-studio' and ui_mode != 'account'):
            value = import_module('plugins.aihub-studio.web').media_policy(value)
        super().send_header(keyword, value)

    def get(self):
        parsed = urlsplit(self.path)
        if parsed.path in ('/app.js', '/style.css', '/configuration.css'):
            self.check_origin()
            name = parsed.path[1:]
            original = (server.STATIC / name).read_text(encoding='utf-8')
            extras = ('plugins/tikin-social/form.js', 'markdown.js', 'artifacts.js') if name.endswith('.js') else ('artifacts.css',)
            studio = self.server.adapter.plugin == 'aihub-studio'
            ui_mode = self.server.adapter.options.get('ui_mode', 'configuration')
            if studio:
                extras = ('plugins/aihub-studio/form.js', 'markdown.js', 'artifacts.js') if name.endswith('.js') else ('artifacts.css',)
            if name == 'configuration.css':
                extras = ()
            prelude = ("if(!new URL(location.href).searchParams.has('view')){const u=new URL(location.href);u.searchParams.set('view','collection');history.replaceState(history.state,'',u);}\n"
                       if name.endswith('.js') and self.server.page == 'artifacts' else '')
            if name.endswith('.js'):
                prelude += 'const marketplaceSaveScope=' + json.dumps(self.server.adapter.options.get('save_scope', 'global')) + ';\n'
                prelude += 'const studioUiMode=' + json.dumps(ui_mode) + ';\n'
            content = prelude + original + '\n' + '\n'.join((ASSETS / file).read_text(encoding='utf-8') for file in extras)
            if self.server.page == 'configuration' and studio and name != 'style.css':
                content += '\n' + import_module('plugins.aihub-studio.web').assets('js' if name.endswith('.js') else 'css', ui_mode)
            return self.send(200, content.encode(), ('text/javascript' if name.endswith('.js') else 'text/css') + '; charset=utf-8')
        if parsed.path in ('/api/minimax-voices', '/api/elevenlabs-voices'):
            self.check_origin()
            self.authorized()
            self.server.lifetime()
            ui_mode = self.server.adapter.options.get('ui_mode', 'configuration')
            if self.server.page != 'configuration' or self.server.adapter.plugin != 'aihub-studio' or ui_mode == 'account':
                raise UIError('page', '此页面不提供音色库。', 404)
            provider = 'elevenlabs' if parsed.path == '/api/elevenlabs-voices' else 'minimax'
            with self.server.lock:
                configuration = self.server.adapter.configuration
            return self.send(200, import_module('plugins.aihub-studio.web').voices(configuration, provider))
        if parsed.path == '/api/artifacts':
            self.check_origin()
            self.authorized()
            self.server.lifetime()
            if self.server.page != 'artifacts':
                raise UIError('page', '此页面不提供产物集合。', 404)
            query = {key: values[-1] for key, values in parse_qs(parsed.query).items()}
            if any(len(value) > 512 for value in query.values()):
                raise UIError('query', '筛选条件过长。')
            with self.server.lock:
                catalog = self.server.adapter.catalog
                if query.pop('refresh', None) == '1':
                    catalog.refresh()
                return self.send(200, catalog.snapshot(query))
        return super().get()


def install():
    # Server resolves its handler at construction, after the trusted adapter is loaded.
    server.Handler = MarketplaceHandler

"""Called from each Plugin's pinned runtime entry. Never accepts credential values."""
import argparse
from contextlib import redirect_stdout
import hashlib
import io
import json
import os
from pathlib import Path
import sys
import time
import subprocess


def ensure_preview_runtime(package):
    """An existing venv from an older installation may not contain the new parser."""
    check = [sys.executable, '-I', '-c',
             'from markdown_it import MarkdownIt, __version__; '
             'assert __version__ == "4.0.0"; assert MarkdownIt().parse("# ready")']
    flags = {'creationflags': 0x08000000} if os.name == 'nt' else {}
    def available():
        try:
            return subprocess.run(check, capture_output=True, timeout=15, **flags).returncode == 0
        except (OSError, subprocess.SubprocessError):
            return False
    if available():
        return
    sys.stderr.write('[ui] Markdown 依赖不可用，正在按 uv.lock 修复当前 Plugin 环境。\n')
    try:
        result = subprocess.run(['uv', 'sync', '--frozen', '--no-dev', '--project', str(package),
                                 '--reinstall-package', 'markdown-it-py', '--reinstall-package', 'mdurl'],
                                capture_output=True, timeout=120, **flags)
        if result.returncode == 0 and available():
            return
        reason = 'dependency_check_failed' if result.returncode == 0 else 'dependency_sync_failed'
    except (OSError, subprocess.SubprocessError) as error:
        reason = type(error).__name__
    print(json.dumps({'status': 'runtime_error', 'reason': reason,
                      'message': 'Markdown 依赖修复失败；请按当前 Plugin 的 uv.lock 恢复环境后重试。'}, ensure_ascii=False))
    raise SystemExit(1)


def main(package, plugin):
    if hasattr(sys.stdout, 'reconfigure'):
        sys.stdout.reconfigure(encoding='utf-8')
    if hasattr(sys.stderr, 'reconfigure'):
        sys.stderr.reconfigure(encoding='utf-8')
    parser = argparse.ArgumentParser(description='Manage a local Plugin configuration or artifact page.')
    parser.add_argument('command', choices=('start', 'status', 'stop'))
    parser.add_argument('--project', type=Path, required=True)
    page_choices = ('configuration', 'artifacts', 'account') if plugin == 'aihub-studio' else ('configuration', 'artifacts')
    parser.add_argument('--page', choices=page_choices, required=True)
    parser.add_argument('--task-dir', type=Path, action='append', default=[])
    parser.add_argument('--skill')
    if plugin == 'aihub-studio':
        parser.add_argument('--fields', help='Comma-separated field IDs to focus; the complete form remains available')
    parser.add_argument('--agent', choices=('codex', 'claude-code', 'workbuddy', 'hermes'))
    parser.add_argument('--config-dir', type=Path)
    parser.add_argument('--no-global-config', action='store_true')
    parser.add_argument('--save-scope', choices=('global', 'project'), default='global')
    parser.add_argument('--idle-seconds', type=int, default=3600)
    parser.add_argument('--public-origin')
    parser.add_argument('--runtime-dir', type=Path)
    parser.add_argument('--task-id')
    parser.add_argument('--task-binding')
    parser.add_argument('--continuation')
    parser.add_argument('--keep-running', action='store_true',
                        help='Keep start attached to the host native background tool until this page stops.')
    args = parser.parse_args()
    if args.keep_running and args.command != 'start':
        parser.error('--keep-running is only valid with start')
    sys.path.insert(0, str(package / 'shared'))
    from skill_ui.contracts import UIError
    try:
        project = args.project.resolve(strict=True)
        if not project.is_dir() or project.is_relative_to(package):
            parser.error('project must be an existing work directory outside the Plugin installation')
        options = {'plugin': plugin, 'task_dirs': [str(path.resolve(strict=True)) for path in args.task_dir], 'skill': args.skill,
                   'agent': args.agent, 'config_dir': str(args.config_dir.resolve()) if args.config_dir else None,
                   'global_enabled': not args.no_global_config, 'save_scope': args.save_scope}
        if plugin == 'aihub-studio' and args.page in ('configuration', 'account'):
            # Separate ui_mode produces distinct runtime scope hashes so configuration and account
            # pages can stay open side-by-side without killing or overwriting each other.
            options['ui_mode'] = args.page
        if args.task_id:
            if len(args.task_id) > 128 or not args.task_binding or len(args.task_binding) > 128:
                parser.error('task identity and binding are required and must be bounded')
            options['task'] = {'id': args.task_id, 'binding': args.task_binding,
                               'continuation': args.continuation or '请重新检查配置，并继续此前已授权的任务。'}
        encoded = json.dumps(options, ensure_ascii=False, sort_keys=True)
        os.environ['AIHUB_UI_OPTIONS'] = encoded
        scope = hashlib.sha256(encoded.encode()).hexdigest()[:16]
        from skill_ui.storage import user_state_directory
        runtime = (args.runtime_dir or user_state_directory(plugin) / 'ui').resolve() / scope
        if runtime.is_relative_to(package):
            parser.error('runtime directory must stay outside the installation')
        if args.command == 'start':
            ensure_preview_runtime(package)
        from skill_ui.__main__ import main as core_main
        core_page = 'configuration' if args.page == 'account' else args.page
        sys.argv = [sys.argv[0], args.command, '--adapter', str(package / 'ui' / 'adapter.py'), '--project', str(project),
                    '--page', core_page, '--runtime-dir', str(runtime), '--idle-seconds', str(args.idle_seconds)]
        if args.public_origin:
            sys.argv += ['--public-origin', args.public_origin]
        if plugin == 'aihub-studio' and args.fields and args.page in ('configuration', 'account'):
            sys.argv += ['--fields', args.fields]
        if not args.keep_running:
            return core_main()
        # WorkBuddy reaps a completed tool's child process tree. Keep the original
        # native background tool alive; do not escape its process/security controls.
        with redirect_stdout(io.StringIO()) as output:
            result = core_main()
        started = output.getvalue()
        print(started, end='', flush=True)
        state = json.loads(started)
        from skill_ui.__main__ import running
        while True:
            record = running(Path(state['runtime']))
            if not record or record['instance'] != state.get('instance'):
                break
            time.sleep(1)
        return result
    except UIError as exc:
        print(json.dumps({'error': exc.code, 'message': exc.message}, ensure_ascii=False))
        raise SystemExit(1) from None
    except Exception as exc:
        print(json.dumps({'error': 'internal', 'type': type(exc).__name__,
                          'message': '启动或状态操作失败；核对路径、权限与适配器。'}, ensure_ascii=False))
        raise SystemExit(1) from None

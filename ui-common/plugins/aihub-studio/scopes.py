"""Studio's field scopes project through its original loader and file transaction."""
from scoped_configuration import ScopedConfiguration


class StudioConfiguration(ScopedConfiguration):
    def _state(self, overrides=None):
        snapshot, data, paths = super()._state(overrides)
        ui_mode = self.options.get('ui_mode', 'configuration')
        for field in snapshot['fields']:
            if field['type'] == 'select':
                field['choice_labels'] = {'auto': '自动选择', 'confirm': '切换前确认', 'off': '关闭',
                    'preflight_only': '仅预检'}
        if ui_mode == 'account':
            snapshot['presentation'] = {
                'title': 'AIhub 账户与令牌设置',
                'description': '填写或更新 AIhub 访问令牌（PAT）与余额飞书提醒 Webhook；与多媒体创作配置相互独立，共用 ~/.config/aihub-studio/.env 且互不覆盖。',
                'focus': ['AIHUB_ACCESS_TOKEN', 'AIHUB_FEISHU_WEBHOOK_URL'],
                'ui_mode': 'account',
            }
            if self.options.get('save_scope') == 'project':
                snapshot['presentation']['initial_target'] = snapshot['default_targets']['project']
            snapshot['validation'] = '本地格式与原加载器回读；未验证在线 PAT 权限范围。'
            snapshot['note'] = 'PAT 与可选飞书 Webhook 默认保存在 ~/.config/aihub-studio/.env，不会覆盖已有 AIHUB_API_KEY；若仅临时使用可改用进程环境变量注入。'
            return snapshot, data, paths

        focus = ['AIHUB_API_KEY']
        caller = self.options.get('skill')
        if caller and caller != 'aihub-setting':
            model = 'AIHUB_' + caller.removeprefix('aihub-').upper() + '_MODELS'
            if any(f['id'] == model for f in snapshot['fields']):
                focus.append(model)
        if caller == 'aihub-audio':
            focus.extend(['AIHUB_ELEVENLABS_DEFAULT_VOICE_ID', 'AIHUB_ELEVENLABS_FAVORITE_VOICE_IDS'])
        snapshot['presentation'] = {
            'title': 'AIhub 设置',
            'description': '展开项目或全局设置，查看详情或切换生效位置。',
            'focus': focus,
            'ui_mode': 'configuration',
        }
        if self.options.get('save_scope') == 'project':
            snapshot['presentation']['initial_target'] = snapshot['default_targets']['project']
        snapshot['validation'] = '本地格式与原加载器回读；未验证在线鉴权。'
        snapshot['note'] = '切换位置会清理遮蔽目标的高层同项设置；已保存的清理不会因撤销草稿恢复。'
        return snapshot, data, paths

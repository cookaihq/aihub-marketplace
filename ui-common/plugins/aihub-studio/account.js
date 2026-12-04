// Standalone account management page (`--page account`) collapsible guides & reserved panel slot.
const baseAccountField = Configuration.prototype.fieldHTML;
Configuration.prototype.fieldHTML = function(field) {
  const fragment = document.createElement('template');
  fragment.innerHTML = baseAccountField.call(this, field);
  const rootField = fragment.content.querySelector('.context-field');
  if (!rootField) return fragment.innerHTML;

  if (field.id === 'AIHUB_ACCESS_TOKEN') {
    const heading = fragment.content.querySelector('.context-field-label');
    if (heading) {
      const info = document.createElement('div');
      info.className = 'key-heading-info';
      info.innerHTML = '<p class="key-guide"><a href="https://api.aihubmax.com/security" target="_blank" rel="noreferrer">前往创建访问令牌（安全与访问）↗</a></p>';
      heading.append(info);
    }
    rootField.insertAdjacentHTML('beforeend', `
      <details class="guide-details">
        <summary>如何创建最小权限访问令牌（PAT）</summary>
        <ol class="guide-steps">
          <li>打开 <a href="https://api.aihubmax.com/security" target="_blank" rel="noreferrer">https://api.aihubmax.com/security ↗</a>（左侧「个人 → 安全与访问」），在「访问令牌」卡片右上角点击 <strong>「+ 创建访问令牌」</strong>。</li>
          <li>填写令牌名称，并选择合理的<strong>过期时间</strong>（建议选 30 天 / 90 天 / 180 天，不要点「全选」）。</li>
          <li>在「权限 → 个人」中按需点亮对应按钮（其余「用量 / 钱包 / 账户安全」保持不选）：
            <ul class="guide-perm-list">
              <li><strong>仅查询主账号余额 / 配置飞书提醒</strong>：<span class="perm-row">个人资料 <kbd>查看</kbd></span></li>
              <li><strong>管理 API 密钥（查看、创建、修改、停用、找回）</strong>：<span class="perm-row">个人资料 <kbd>查看</kbd></span>、<span class="perm-row">API 密钥 <kbd>查看</kbd> <kbd>编辑</kbd> <kbd>查看完整密钥</kbd></span><span class="perm-note">（若无需找回已有密钥明文，可不选「查看完整密钥」）</span></li>
            </ul>
          </li>
          <li>点击 <strong>「创建访问令牌」</strong>，复制生成的令牌粘贴到上方输入框保存（如仅本次临时操作，也可不落盘、通过进程环境变量注入）。</li>
        </ol>
      </details>
    `);
  }

  if (field.id === 'AIHUB_FEISHU_WEBHOOK_URL') {
    rootField.insertAdjacentHTML('beforeend', `
      <details class="guide-details">
        <summary>如何获取飞书自定义机器人 Webhook URL</summary>
        <ol class="guide-steps">
          <li>新建一个用于接收余额提醒的飞书群，或打开一个已有的飞书群，点击右上角「设置」。</li>
          <li>进入「群机器人」→ 点击「添加机器人」。</li>
          <li>选择「自定义机器人」，填写名称与说明后点击「添加」。</li>
          <li>复制生成的 <code>https://open.feishu.cn/open-apis/bot/v2/hook/...</code> 地址，粘贴到上方输入框保存。</li>
        </ol>
      </details>
    `);
  }
  return fragment.innerHTML;
};

const baseAccountHtml = Configuration.prototype.html;
Configuration.prototype.html = function() {
  const html = baseAccountHtml.call(this);
  if (typeof studioUiMode === 'undefined' || studioUiMode !== 'account') return html;
  const slot = `
    <section id="account-panel-slot" class="account-panel-slot" aria-label="账户扩展预留区">
      <h2>API Key 用量与健康面板（预留位）</h2>
      <p>后续可在此扩展查看各 API Key 使用情况、分组健康与消费统计。当前可直接回到对话，让 <code>aihub-setting</code> 为你查询 Key 列表、诊断即将退役分组、创建个人/团队/Agent Key 或检查主账号余额。</p>
    </section>
  `;
  return html.replace('<footer class="context-save"', slot + '<footer class="context-save"');
};

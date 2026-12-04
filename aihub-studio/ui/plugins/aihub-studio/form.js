// Studio guidance & unified L1/L2/L3 save fallback; all persistence stays in Configuration.
const baseStudioField = Configuration.prototype.fieldHTML;
Configuration.prototype.fieldHTML = function(field) {
  const fragment = document.createElement('template');
  fragment.innerHTML = baseStudioField.call(this, field);
  if (field.id === 'AIHUB_API_KEY') {
    const heading = fragment.content.querySelector('.context-field-label');
    const help = fragment.content.querySelector('.field-help');
    const info = document.createElement('div');
    info.className = 'key-heading-info';
    if (help) info.append(help);
    info.insertAdjacentHTML('beforeend', '<p class="key-guide"><a href="https://api.aihubmax.com/console" target="_blank" rel="noreferrer">获取 API Key ↗</a><span>或通过 aihub-setting 自动创建</span></p>');
    if (heading) heading.append(info);
  }
  return fragment.innerHTML;
};

function studioFallbackTarget(cfg) {
  const pendingTargets = Object.keys(cfg.pendingFiles ? cfg.pendingFiles() : {});
  for (const layerId of pendingTargets) {
    const layer = cfg.layer(layerId);
    if (layer && !layer.readonly && layer.scope !== 'process' && !String(layer.path || '').endsWith('settings.json')) {
      return layer;
    }
  }
  const defaults = cfg.snapshot?.default_targets || {};
  const preferredId = (typeof marketplaceSaveScope === 'string' && defaults[marketplaceSaveScope]) || defaults.global || defaults.project;
  const preferred = preferredId ? cfg.layer(preferredId) : null;
  if (preferred && !preferred.readonly) return preferred;
  return (cfg.snapshot?.layers || []).find(l => !l.readonly && l.scope !== 'process' && !String(l.path || '').endsWith('settings.json')) || null;
}

function studioFallbackEnvLines(cfg, targetPath) {
  const lines = [];
  const seen = new Set();
  const pending = cfg.pendingFiles ? cfg.pendingFiles() : {};
  for (const [, edits] of Object.entries(pending)) {
    for (const [key, change] of Object.entries(edits || {})) {
      if (!/^[A-Z][A-Z0-9_]*$/.test(key) || !change || change.op !== 'set') continue;
      let val = change.value;
      if (Array.isArray(val)) val = key === 'AIHUB_ELEVENLABS_FAVORITE_VOICE_IDS' ? JSON.stringify(val) : val.join(',');
      else if (typeof val === 'boolean') val = val ? '1' : '0';
      else if (val == null) val = '';
      else val = String(val);
      if (val.includes('••••••')) continue;
      lines.push(`${key}="${val}"`);
      seen.add(key);
    }
  }
  if (!lines.length) {
    const fields = (cfg.snapshot?.fields || []).filter(f => /^[A-Z][A-Z0-9_]*$/.test(f.id) && !f.directory_scope);
    for (const f of fields.slice(0, 2)) {
      if (seen.has(f.id)) continue;
      const placeholder = f.id === 'AIHUB_ACCESS_TOKEN' ? 'your-aihub-pat'
        : f.id === 'AIHUB_FEISHU_WEBHOOK_URL' ? 'https://open.feishu.cn/open-apis/bot/v2/hook/your-hook-token'
        : f.id === 'AIHUB_API_KEY' ? 'sk-your-aihub-api-key' : 'value';
      lines.push(`${f.id}="${placeholder}"`);
    }
  }
  return `# 目标配置文件：${targetPath}\n${lines.join('\n')}`;
}

async function copyTextFallback(text) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();
  const ok = document.execCommand('copy');
  area.remove();
  if (!ok) throw new Error('浏览器拒绝剪贴板写入');
}

const baseStudioPaint = Configuration.prototype.paint;
Configuration.prototype.paint = function() {
  baseStudioPaint.call(this);
  const feedback = document.getElementById('config-feedback');
  if (!feedback || !this.snapshot) return;
  const failedResults = Object.values(this.saveResults || {}).filter(item => item && item.status === 'failed');
  const hasValidationErrors = Boolean(this.preview?.validation_errors?.length);
  const hasFailure = Boolean(this.error || this.uncertain || hasValidationErrors || failedResults.length);
  const existing = feedback.querySelector('.save-fallback-box');
  if (!hasFailure) {
    if (existing) existing.remove();
    return;
  }
  const target = studioFallbackTarget(this);
  if (!target?.path) return;
  const targetPath = target.path;
  const reason = this.error
    || (hasValidationErrors ? this.preview.validation_errors.join('；') : '')
    || failedResults.map(r => r.message).filter(Boolean).join('；')
    || '页面保存未能完成。';
  const envSnippet = studioFallbackEnvLines(this, targetPath);

  let box = existing;
  if (!box) {
    box = document.createElement('div');
    box.className = 'save-fallback-box';
    box.setAttribute('role', 'region');
    box.setAttribute('aria-label', '保存失败手动兜底');
    feedback.appendChild(box);
  }
  const prevStatus = box.dataset.editorStatus || '';
  box.innerHTML = '';

  const head = document.createElement('p');
  head.className = 'save-fallback-title';
  head.textContent = '无法直接保存时，可使用以下兜底方式完成配置：';
  box.appendChild(head);

  const detail = document.createElement('p');
  detail.className = 'save-fallback-reason';
  detail.textContent = `失败原因：${reason}`;
  box.appendChild(detail);

  const pathLine = document.createElement('p');
  pathLine.className = 'save-fallback-path';
  const pathLabel = document.createElement('span');
  pathLabel.textContent = '目标文件完整路径：';
  const pathCode = document.createElement('code');
  pathCode.textContent = targetPath;
  pathLine.append(pathLabel, pathCode);
  box.appendChild(pathLine);

  const actions = document.createElement('div');
  actions.className = 'save-fallback-actions';

  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.className = 'fallback-button';
  copyBtn.dataset.fallbackAction = 'copy-env';
  copyBtn.textContent = '复制配置行';
  copyBtn.addEventListener('click', async () => {
    try {
      await copyTextFallback(studioFallbackEnvLines(this, targetPath));
      this.toast('已复制配置行到剪贴板');
      statusNote.textContent = '已复制配置行。请粘贴保存到目标文件后，回到对话发送「已手动保存配置，请检查」。';
      box.dataset.editorStatus = statusNote.textContent;
    } catch {
      statusNote.textContent = '浏览器未能写入剪贴板，请展开下方「手动填写模板」直接复制。';
      box.dataset.editorStatus = statusNote.textContent;
    }
  });

  const openBtn = document.createElement('button');
  openBtn.type = 'button';
  openBtn.className = 'fallback-button';
  openBtn.dataset.fallbackAction = 'open-editor';
  openBtn.textContent = '用记事本打开配置文件';
  openBtn.addEventListener('click', async () => {
    openBtn.disabled = true;
    try {
      const res = await this.api('/api/open-editor', { target_path: targetPath });
      if (res?.opened) {
        statusNote.textContent = `已通过系统编辑器（${res.editor || '记事本'}）打开 ${res.path}。粘贴保存后请回到对话发送「已手动保存配置，请检查」。`;
      } else {
        statusNote.textContent = `${res?.message || '无法自动拉起记事本'}；请按下方完整路径手动打开文件并粘贴配置行。`;
      }
      box.dataset.editorStatus = statusNote.textContent;
    } catch (err) {
      statusNote.textContent = `无法连接页面打开记事本（${err?.message || '网络不可用'}）；请手动打开 ${targetPath}，粘贴下方配置行保存后回到对话发送「已手动保存配置，请检查」。`;
      box.dataset.editorStatus = statusNote.textContent;
    } finally {
      openBtn.disabled = false;
    }
  });

  actions.append(copyBtn, openBtn);
  box.appendChild(actions);

  const statusNote = document.createElement('p');
  statusNote.className = 'save-fallback-status';
  statusNote.textContent = prevStatus || '粘贴保存后，请回到对话发送「已手动保存配置，请检查」。';
  box.appendChild(statusNote);

  const manual = document.createElement('details');
  manual.className = 'save-fallback-manual';
  const summary = document.createElement('summary');
  summary.textContent = '手动填写模板与完整路径（L3 兜底）';
  const pre = document.createElement('pre');
  pre.className = 'save-fallback-snippet';
  pre.textContent = envSnippet;
  manual.append(summary, pre);
  box.appendChild(manual);
};

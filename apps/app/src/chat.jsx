import React from 'react';

const { useEffect, useRef, useState } = React;

async function api(path, options) {
  const response = await fetch(path, {
    method: options?.method ?? 'GET',
    headers: options?.body ? { 'content-type': 'application/json' } : undefined,
    body: options?.body ? JSON.stringify(options.body) : undefined,
  });
  const text = await response.text();
  const json = text ? JSON.parse(text) : {};
  if (!response.ok) throw new Error(json.error ?? `HTTP ${response.status}`);
  return json;
}

function ToolBlock({ block }) {
  const [open, setOpen] = useState(false);
  return React.createElement(
    'div',
    { className: 'chat-tool' },
    React.createElement(
      'button',
      { type: 'button', className: 'chat-tool-head', onClick: () => setOpen((value) => !value) },
      React.createElement('span', { className: 'chat-tool-name' }, '⚙ ' + block.name),
      React.createElement('span', { className: 'chat-tool-toggle' }, open ? '收起' : '参数'),
    ),
    open
      ? React.createElement('pre', { className: 'chat-tool-args' }, JSON.stringify(block.arguments, null, 2))
      : null,
  );
}

function ApprovalCard({ entry, resolved, onAnswer }) {
  if (resolved) {
    return React.createElement(
      'div',
      { className: 'chat-approval resolved' },
      React.createElement('span', null, `审批${resolved.outcome === 'allowed-once' ? '已通过' : '已拒绝'}：${entry.toolName}`),
    );
  }
  return React.createElement(
    'div',
    { className: 'chat-approval' },
    React.createElement('div', { className: 'chat-approval-title' }, '需要审批：' + (entry.toolName ?? '工具调用')),
    entry.reason ? React.createElement('div', { className: 'chat-approval-reason' }, entry.reason) : null,
    React.createElement(
      'div',
      { className: 'chat-approval-actions' },
      React.createElement(
        'button',
        { type: 'button', className: 'primary', onClick: () => onAnswer(entry.approvalId, 'allowed-once') },
        '允许一次',
      ),
      React.createElement('button', { type: 'button', onClick: () => onAnswer(entry.approvalId, 'rejected') }, '拒绝'),
    ),
  );
}

export function Chat() {
  const [entries, setEntries] = useState([]);
  const [status, setStatus] = useState(null);
  const [error, setError] = useState(null);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsInfo, setSettingsInfo] = useState(null);
  const [keyInput, setKeyInput] = useState('');
  const [baseInput, setBaseInput] = useState('https://api.deepseek.com/v1');
  const [modelInput, setModelInput] = useState('deepseek-chat');
  const [saving, setSaving] = useState(false);
  const [testMsg, setTestMsg] = useState(null);
  const lastId = useRef(0);
  const listRef = useRef(null);

  const merge = (incoming) => {
    if (incoming.length === 0) return;
    setEntries((previous) => {
      const known = new Set(previous.map((entry) => entry.id));
      const merged = previous.concat(incoming.filter((entry) => !known.has(entry.id)));
      merged.sort((a, b) => a.id - b.id);
      return merged;
    });
    for (const entry of incoming) lastId.current = Math.max(lastId.current, entry.id);
  };

  useEffect(() => {
    api('/api/status').then(setStatus).catch((cause) => setError(cause.message));
    api('/api/transcript').then((data) => merge(data.entries ?? [])).catch(() => {});
    api('/api/settings')
      .then((info) => {
        setSettingsInfo(info);
        setBaseInput(info.baseUrl || 'https://api.deepseek.com/v1');
        setModelInput(info.model || 'deepseek-chat');
      })
      .catch(() => {});
    const source = new EventSource(`/api/events?after=${lastId.current}`);
    source.onmessage = (event) => {
      try {
        merge([JSON.parse(event.data)]);
      } catch {
        /* ignore malformed frame */
      }
    };
    return () => source.close();
  }, []);

  useEffect(() => {
    if (listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight;
  }, [entries]);

  const send = async () => {
    const value = text.trim();
    if (!value || sending) return;
    setSending(true);
    setError(null);
    try {
      await api('/api/chat', { method: 'POST', body: { text: value } });
      setText('');
    } catch (cause) {
      setError(cause.message);
    } finally {
      setSending(false);
    }
  };

  const answer = async (approvalId, outcome) => {
    try {
      await api('/api/approval', { method: 'POST', body: { approvalId, outcome } });
    } catch (cause) {
      setError(cause.message);
    }
  };

  const reset = async () => {
    try {
      await api('/api/reset', { method: 'POST' });
      setEntries([]);
      lastId.current = 0;
    } catch (cause) {
      setError(cause.message);
    }
  };

  const refreshStatus = () => api('/api/status').then(setStatus).catch(() => {});

  const saveSettings = async () => {
    if (saving) return;
    setSaving(true);
    setTestMsg(null);
    try {
      const info = await api('/api/settings', {
        method: 'POST',
        body: {
          apiKey: keyInput.trim() || undefined,
          baseUrl: baseInput.trim(),
          model: modelInput.trim(),
        },
      });
      setSettingsInfo(info);
      setKeyInput('');
      await refreshStatus();
      setTestMsg({ tone: 'ok', text: '已保存并立即生效。' });
    } catch (cause) {
      setTestMsg({ tone: 'error', text: cause.message });
    } finally {
      setSaving(false);
    }
  };

  const testConnection = async () => {
    setSaving(true);
    setTestMsg(null);
    try {
      const result = await api('/api/settings/test', {
        method: 'POST',
        body: {
          apiKey: keyInput.trim() || undefined,
          baseUrl: baseInput.trim(),
          model: modelInput.trim(),
        },
      });
      setTestMsg({ tone: 'ok', text: `连接成功（${result.model}）：${result.reply || 'OK'}` });
    } catch (cause) {
      setTestMsg({ tone: 'error', text: cause.message });
    } finally {
      setSaving(false);
    }
  };

  const clearKey = async () => {
    if (!window.confirm('清除本机保存的 API Key？环境变量中的 Key 仍会生效。')) return;
    setSaving(true);
    setTestMsg(null);
    try {
      const info = await api('/api/settings', { method: 'POST', body: { clearKey: true } });
      setSettingsInfo(info);
      await refreshStatus();
      setTestMsg({ tone: 'ok', text: '已清除本机保存的 Key。' });
    } catch (cause) {
      setTestMsg({ tone: 'error', text: cause.message });
    } finally {
      setSaving(false);
    }
  };

  const resolvedApprovals = new Map();
  for (const entry of entries) {
    if (entry.kind === 'approval-resolved') resolvedApprovals.set(entry.approvalId, entry);
  }

  const statusBadge = status
    ? status.ready
      ? { text: 'AI 已就绪 · ' + status.model, tone: 'ok' }
      : status.hasKey
        ? { text: 'AI 未启动', tone: 'warn' }
        : { text: '未配置 Key', tone: 'warn' }
    : { text: '读取中…', tone: 'muted' };

  return React.createElement(
    'div',
    { className: 'chat' },
    React.createElement(
      'div',
      { className: 'chat-bar' },
      React.createElement('span', { className: 'chat-status ' + statusBadge.tone }, statusBadge.text),
      status?.missingRuntime
        ? React.createElement('span', { className: 'chat-status error' }, '未找到 DSH 运行时')
        : null,
      React.createElement('span', { className: 'chat-spacer' }),
      React.createElement('button', { type: 'button', onClick: () => setSettingsOpen((value) => !value) }, '模型设置'),
      React.createElement('button', { type: 'button', onClick: reset }, '清空显示'),
    ),
    settingsOpen
      ? React.createElement(
          'div',
          { className: 'chat-settings' },
          React.createElement('div', { className: 'chat-settings-title' }, '模型设置'),
          React.createElement(
            'label',
            { className: 'chat-field' },
            React.createElement('span', null, 'API Key'),
            React.createElement('input', {
              type: 'password',
              value: keyInput,
              placeholder: settingsInfo?.hasKey
                ? `已保存 ${settingsInfo.apiKeyMasked}（留空不修改）`
                : 'sk-...',
              onChange: (event) => setKeyInput(event.target.value),
            }),
          ),
          React.createElement(
            'label',
            { className: 'chat-field' },
            React.createElement('span', null, 'Base URL'),
            React.createElement('input', {
              value: baseInput,
              placeholder: 'https://api.deepseek.com/v1',
              onChange: (event) => setBaseInput(event.target.value),
            }),
          ),
          React.createElement(
            'label',
            { className: 'chat-field' },
            React.createElement('span', null, '模型'),
            React.createElement('input', {
              value: modelInput,
              placeholder: 'deepseek-chat',
              onChange: (event) => setModelInput(event.target.value),
            }),
          ),
          React.createElement(
            'div',
            { className: 'chat-settings-actions' },
            React.createElement('button', { type: 'button', className: 'primary', disabled: saving, onClick: saveSettings }, saving ? '处理中…' : '保存并应用'),
            React.createElement('button', { type: 'button', disabled: saving, onClick: testConnection }, '测试连接'),
            React.createElement('button', { type: 'button', disabled: saving, onClick: clearKey }, '清除 Key'),
            React.createElement('button', { type: 'button', onClick: () => setSettingsOpen(false) }, '关闭'),
          ),
          testMsg ? React.createElement('div', { className: 'chat-settings-msg ' + testMsg.tone }, testMsg.text) : null,
          React.createElement(
            'p',
            { className: 'chat-settings-hint' },
            'Key 只保存在本机 %LOCALAPPDATA%\\GameTuner\\settings.json，不会上传；保存后立即生效。任何支持 tools 的 OpenAI 兼容模型都可以用。',
          ),
        )
      : null,
    !status?.hasKey
      ? React.createElement(
          'div',
          { className: 'chat-notice' },
          '未检测到模型 Key。点上方「模型设置」填入 Key，保存后立即可对话；不配置则只能使用画质面板。',
        )
      : null,
    React.createElement(
      'div',
      { className: 'chat-list', ref: listRef },
      entries.length === 0
        ? React.createElement(
            'div',
            { className: 'chat-empty' },
            React.createElement('h2', null, 'AI 画质助手'),
            React.createElement('p', null, '可以直接说：「扫描我的 UE 游戏，帮我找霍格沃茨的配置」，或「为什么我的帧率不稳？」'),
            React.createElement('p', { className: 'muted' }, '写入配置需要你在弹窗中批准；未验证的游戏只读。'),
          )
        : entries.map((entry) => {
            if (entry.kind === 'user') {
              return React.createElement('div', { key: entry.id, className: 'chat-row user' }, React.createElement('div', { className: 'chat-bubble user' }, entry.text));
            }
            if (entry.kind === 'assistant') {
              return React.createElement(
                'div',
                { key: entry.id, className: 'chat-row assistant' },
                React.createElement(
                  'div',
                  { className: 'chat-bubble assistant' },
                  (entry.blocks ?? []).map((block, index) =>
                    block.type === 'text'
                      ? React.createElement('p', { key: index, className: 'chat-text' }, block.text)
                      : React.createElement(ToolBlock, { key: index, block }),
                  ),
                ),
              );
            }
            if (entry.kind === 'turn-end') {
              return React.createElement('div', { key: entry.id, className: 'chat-divider' }, entry.reason === 'completed' ? '本轮完成' : entry.reason);
            }
            if (entry.kind === 'approval') {
              return React.createElement(ApprovalCard, {
                key: entry.id,
                entry,
                resolved: resolvedApprovals.get(entry.approvalId),
                onAnswer: answer,
              });
            }
            if (entry.kind === 'approval-resolved') return null;
            if (entry.kind === 'status') {
              return React.createElement('div', { key: entry.id, className: 'chat-statusline' }, '状态：' + entry.status);
            }
            if (entry.kind === 'notice') {
              return React.createElement('div', { key: entry.id, className: 'chat-notice' }, entry.text);
            }
            if (entry.kind === 'tool-event') {
              return React.createElement(
                'details',
                { key: entry.id, className: 'chat-toolevent' },
                React.createElement('summary', null, entry.eventType),
                React.createElement('pre', null, entry.summary),
              );
            }
            return null;
          }),
    ),
    error ? React.createElement('div', { className: 'chat-error' }, error) : null,
    React.createElement(
      'div',
      { className: 'chat-input' },
      React.createElement('textarea', {
        rows: 2,
        value: text,
        placeholder: status?.ready ? '问点什么，或让我扫描/分析/预览配置…（Enter 发送）' : 'AI 尚未就绪',
        onChange: (event) => setText(event.target.value),
        onKeyDown: (event) => {
          if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault();
            send();
          }
        },
      }),
      React.createElement('button', { type: 'button', className: 'primary', disabled: sending || !status?.ready, onClick: send }, sending ? '发送中…' : '发送'),
    ),
  );
}

/**
 * Game Tuner — DSH Web Client half.
 *
 * A single self-contained script (no imports, no build step) that registers:
 *   - a "画质调节" action at the sidebar foot;
 *   - a frame-wide panel in `shell.overlay`, driven by the host plugin's
 *     read-only HTTP API at /game-tuner/api.
 *
 * Writes are intentionally absent: applying a plan and restoring a backup are
 * tool calls, so they always go through DSH's approval pipeline.
 */
(function attachGameTunerUi(global) {
  'use strict';

  var API = '/game-tuner/api';

  var store = {
    open: false,
    listeners: new Set(),
    subscribe: function (listener) {
      store.listeners.add(listener);
      return function () {
        store.listeners.delete(listener);
      };
    },
    isOpen: function () {
      return store.open;
    },
    setOpen: function (value) {
      if (store.open === value) return;
      store.open = value;
      store.listeners.forEach(function (listener) {
        listener();
      });
    },
  };

  var activeGameId = null;
  var activeTab = 'dashboard';

  function createGameTunerClient(React) {
    var h = React.createElement;
    var useState = React.useState;
    var useEffect = React.useEffect;
    var useCallback = React.useCallback;

    function useOpen() {
      if (typeof React.useSyncExternalStore === 'function') {
        // The third argument keeps the component server-renderable.
        return React.useSyncExternalStore(store.subscribe, store.isOpen, store.isOpen);
      }
      var pair = useState(store.isOpen);
      useEffect(function () {
        return store.subscribe(function () {
          pair[1](store.isOpen);
        });
      }, []);
      return pair[0];
    }

    function api(path, options) {
      var url = path.indexOf('/api/') === 0 ? path : API + path;
      return fetch(url, {
        method: (options && options.method) || 'GET',
        headers: options && options.body ? { 'content-type': 'application/json' } : undefined,
        body: options && options.body ? JSON.stringify(options.body) : undefined,
        credentials: 'same-origin',
      }).then(function (response) {
        return response.json().then(function (json) {
          if (!response.ok) {
            var message = (json && json.error) || 'HTTP ' + response.status;
            throw new Error(message);
          }
          return json;
        });
      });
    }

    function useRemote(path, deps) {
      var state = useState({ loading: true, data: null, error: null });
      var value = state[0];
      var setValue = state[1];
      var reload = useCallback(function () {
        setValue({ loading: true, data: value.data, error: null });
        api(path)
          .then(function (data) {
            setValue({ loading: false, data: data, error: null });
          })
          .catch(function (error) {
            setValue({ loading: false, data: null, error: error.message });
          });
      }, [path]);

      useEffect(function () {
        reload();
      }, [reload].concat(deps || []));

      return { data: value.data, loading: value.loading, error: value.error, reload: reload };
    }

    /* ---------------------------------------------------------------- */
    /* Small presentational pieces                                       */
    /* ---------------------------------------------------------------- */

    function Card(props) {
      return h(
        'section',
        { className: 'gt-card' + (props.className ? ' ' + props.className : '') },
        props.title ? h('h3', { className: 'gt-card-title' }, props.title) : null,
        props.children,
      );
    }

    function Stat(props) {
      return h(
        'div',
        { className: 'gt-stat' },
        h('div', { className: 'gt-stat-label' }, props.label),
        h('div', { className: 'gt-stat-value' }, props.value),
        props.hint ? h('div', { className: 'gt-stat-hint' }, props.hint) : null,
      );
    }

    function Badge(props) {
      return h('span', { className: 'gt-badge gt-badge-' + (props.tone || 'neutral') }, props.children);
    }

    function Button(props) {
      return h(
        'button',
        {
          type: 'button',
          className: 'gt-btn' + (props.primary ? ' gt-btn-primary' : ''),
          disabled: props.disabled,
          onClick: props.onClick,
        },
        props.children,
      );
    }

    function Notice(props) {
      if (!props.children) return null;
      return h('div', { className: 'gt-notice gt-notice-' + (props.tone || 'info') }, props.children);
    }

    function Loading(props) {
      if (props.loading) return h('div', { className: 'gt-muted' }, '读取中…');
      if (props.error) return h(Notice, { tone: 'error' }, props.error);
      return null;
    }

    function bytes(value) {
      if (typeof value !== 'number' || !isFinite(value)) return '未知';
      var gb = value / 1024 / 1024 / 1024;
      return gb >= 1 ? gb.toFixed(1) + ' GB' : Math.round(value / 1024 / 1024) + ' MB';
    }

    /* ---------------------------------------------------------------- */
    /* Launcher                                                          */
    /* ---------------------------------------------------------------- */

    function Launcher(props) {
      var open = useOpen();
      return h(
        'button',
        {
          type: 'button',
          className: 'gt-launcher' + (props && props.wide ? '' : ' gt-launcher-compact'),
          title: 'Game Tuner 画质调节',
          onClick: function () {
            store.setOpen(!open);
          },
        },
        h('span', { className: 'gt-launcher-icon', 'aria-hidden': true }, '◎'),
        props && props.wide ? h('span', null, '画质调节') : null,
      );
    }

    /* ---------------------------------------------------------------- */
    /* Dashboard                                                         */
    /* ---------------------------------------------------------------- */

    function Dashboard() {
      var snapshot = useRemote('/snapshot');
      var data = snapshot.data;

      if (snapshot.loading && !data) return h(Loading, { loading: true });
      if (snapshot.error) return h(Loading, { error: snapshot.error });

      var hardware = data.hardware;
      var score = data.score;
      var gpu = hardware && hardware.gpus && hardware.gpus.length > 0 ? hardware.gpus[0] : null;

      return h(
        'div',
        null,
        h(
          'div',
          { className: 'gt-toolbar' },
          h(Button, { onClick: function () { snapshot.reload(); } }, '刷新'),
          h(Button, {
            onClick: function () {
              api('/hardware/refresh', { method: 'POST' }).then(snapshot.reload);
            },
          }, '重新探测硬件'),
          h(Button, {
            onClick: function () {
              api('/scan', { method: 'POST' }).then(snapshot.reload);
            },
          }, '扫描游戏'),
          h('span', { className: 'gt-muted' }, '数据目录：' + data.dataDir),
        ),
        h(
          'div',
          { className: 'gt-grid' },
          h(Stat, {
            label: 'CPU',
            value: hardware && hardware.cpu ? hardware.cpu.name : '未知',
            hint: hardware && hardware.cpu ? hardware.cpu.cores + ' 核 / ' + hardware.cpu.logicalProcessors + ' 线程' : '',
          }),
          h(Stat, {
            label: 'GPU',
            value: gpu ? gpu.name : '未知',
            hint: gpu ? '显存 ' + bytes(gpu.vramBytes) : '',
          }),
          h(Stat, {
            label: '内存',
            value: hardware && hardware.memory ? bytes(hardware.memory.totalBytes) : '未知',
            hint: hardware && hardware.memory ? '可用 ' + bytes(hardware.memory.availableBytes) : '',
          }),
          h(Stat, {
            label: '综合评分',
            value: score && score.overall !== null ? String(score.overall) : '未知',
            hint: score ? '置信度 ' + score.confidence : '',
          }),
          h(Stat, { label: '已识别游戏', value: String(data.games.length), hint: data.lastScan ? '上次扫描 ' + data.lastScan : '' }),
          h(Stat, { label: '正在运行', value: String(data.running.length) }),
          h(Stat, {
            label: '知识库',
            value: data.knowledge.entries + ' 条',
            hint: '已验证 ' + data.knowledge.verified + ' 条' + (data.knowledge.issues ? '，' + data.knowledge.issues + ' 个错误' : ''),
          }),
          h(Stat, { label: '备份', value: String(data.backups.length) }),
        ),
        hardware && hardware.warnings && hardware.warnings.length > 0
          ? h(Notice, { tone: 'warn' }, hardware.warnings.join('；'))
          : null,
        h(
          'div',
          { className: 'gt-columns' },
          h(
            Card,
            { title: '最近操作' },
            data.recentLogs.length === 0
              ? h('p', { className: 'gt-muted' }, '还没有操作记录。')
              : h(
                  'ul',
                  { className: 'gt-list' },
                  data.recentLogs.map(function (entry) {
                    return h(
                      'li',
                      { key: entry.id },
                      h(Badge, { tone: entry.result === 'ok' ? 'ok' : entry.result === 'refused' ? 'warn' : 'error' }, entry.action),
                      h('span', { className: 'gt-list-main' }, entry.message),
                      h('span', { className: 'gt-muted' }, new Date(entry.at).toLocaleString()),
                    );
                  }),
                ),
          ),
          h(
            Card,
            { title: '正在运行' },
            data.running.length === 0
              ? h('p', { className: 'gt-muted' }, '没有匹配到已识别的游戏进程。')
              : h(
                  'ul',
                  { className: 'gt-list' },
                  data.running.map(function (entry) {
                    return h('li', { key: entry.gameId }, h('span', { className: 'gt-list-main' }, entry.name), h('span', { className: 'gt-muted' }, 'PID ' + entry.pid));
                  }),
                ),
          ),
        ),
      );
    }

    /* ---------------------------------------------------------------- */
    /* Library                                                           */
    /* ---------------------------------------------------------------- */

    function Library(props) {
      var games = useRemote('/games');
      var list = (games.data && games.data.games) || [];
      var discoveryState = useState({});
      var discoveries = discoveryState[0];
      var setDiscoveries = discoveryState[1];
      var busyState = useState({});
      var busy = busyState[0];
      var setBusy = busyState[1];
      var manualState = useState({
        open: false,
        name: '',
        installDir: '',
        executable: '',
        configDir: '',
        busy: false,
        error: null,
      });
      var manual = manualState[0];
      var setManual = manualState[1];
      var updateManual = function (patch) {
        setManual(function (previous) {
          return Object.assign({}, previous, patch);
        });
      };
      var submitManual = function () {
        var installDir = manual.installDir.trim();
        if (installDir === '') {
          updateManual({ error: '请填写安装目录。' });
          return;
        }
        updateManual({ busy: true, error: null });
        api('/games/manual', {
          method: 'POST',
          body: {
            name: manual.name.trim(),
            installDir: installDir,
            executable: manual.executable.trim() || undefined,
            configDir: manual.configDir.trim() || undefined,
          },
        })
          .then(function () {
            updateManual({
              open: false,
              busy: false,
              name: '',
              installDir: '',
              executable: '',
              configDir: '',
            });
            games.reload();
          })
          .catch(function (error) {
            updateManual({ busy: false, error: error.message });
          });
      };
      var removeManual = function (game) {
        if (!window.confirm('从游戏库移除「' + game.name + '」？不会删除游戏文件。')) return;
        api('/games/manual/' + encodeURIComponent(game.id), { method: 'DELETE' })
          .then(function () {
            games.reload();
          })
          .catch(function (error) {
            window.alert(error.message);
          });
      };

      // Load previously saved discovery records once per game list change.
      useEffect(function () {
        list.forEach(function (game) {
          api('/games/' + encodeURIComponent(game.id) + '/config-paths')
            .then(function (record) {
              if (!record || !record.candidates || record.candidates.length === 0) return;
              setDiscoveries(function (previous) {
                if (previous[game.id]) return previous;
                var next = Object.assign({}, previous);
                next[game.id] = {
                  candidates: record.candidates,
                  verifiedPath: record.verifiedPath,
                  usedAgent: false,
                  degraded: false,
                  notes: ['已保存的发现结果'],
                };
                return next;
              });
            })
            .catch(function () {});
        });
      }, [games.data]);

      var pollJob = function (jobId, gameId) {
        var started = Date.now();
        var tick = function () {
          api('/discover-jobs/' + encodeURIComponent(jobId))
            .then(function (job) {
              if (job.status === 'running') {
                if (Date.now() - started > 120000) {
                  setBusy(function (previous) {
                    var next = Object.assign({}, previous);
                    next[gameId] = false;
                    return next;
                  });
                  setDiscoveries(function (previous) {
                    var next = Object.assign({}, previous);
                    next[gameId] = { error: '查找超时（2 分钟）。' };
                    return next;
                  });
                  return;
                }
                setTimeout(tick, 1200);
                return;
              }
              setBusy(function (previous) {
                var next = Object.assign({}, previous);
                next[gameId] = false;
                return next;
              });
              setDiscoveries(function (previous) {
                var next = Object.assign({}, previous);
                next[gameId] = job.status === 'done' ? job.result : { error: job.error || '查找失败。' };
                return next;
              });
            })
            .catch(function (error) {
              setBusy(function (previous) {
                var next = Object.assign({}, previous);
                next[gameId] = false;
                return next;
              });
              setDiscoveries(function (previous) {
                var next = Object.assign({}, previous);
                next[gameId] = { error: error.message };
                return next;
              });
            });
        };
        setTimeout(tick, 800);
      };

      var startDiscover = function (gameId, allowWeb, forceAgent, webFirst) {
        setBusy(function (previous) {
          var next = Object.assign({}, previous);
          next[gameId] = true;
          return next;
        });
        setDiscoveries(function (previous) {
          var next = Object.assign({}, previous);
          delete next[gameId];
          return next;
        });
        api('/games/' + encodeURIComponent(gameId) + '/discover', {
          method: 'POST',
          body: { allowWeb: allowWeb, forceAgent: forceAgent === true, webFirst: webFirst === true },
        })
          .then(function (job) {
            pollJob(job.jobId, gameId);
          })
          .catch(function (error) {
            setBusy(function (previous) {
              var next = Object.assign({}, previous);
              next[gameId] = false;
              return next;
            });
            setDiscoveries(function (previous) {
              var next = Object.assign({}, previous);
              next[gameId] = { error: error.message };
              return next;
            });
          });
      };

      var confirmPath = function (gameId, candidatePath) {
        api('/games/' + encodeURIComponent(gameId) + '/config-paths/confirm', {
          method: 'POST',
          body: { path: candidatePath, note: '面板确认' },
        })
          .then(function (result) {
            if (!result.ok) {
              window.alert(result.reason || '确认失败。');
              return;
            }
            setDiscoveries(function (previous) {
              var next = Object.assign({}, previous);
              var current = next[gameId];
              if (current && current.candidates) {
                next[gameId] = Object.assign({}, current, {
                  verifiedPath: result.candidate.path,
                  candidates: current.candidates.map(function (candidate) {
                    return Object.assign({}, candidate, {
                      verified: candidate.path === result.candidate.path,
                    });
                  }),
                });
              }
              return next;
            });
          })
          .catch(function (error) {
            window.alert(error.message);
          });
      };

      var renderDiscovery = function (game) {
        var result = discoveries[game.id];
        if (busy[game.id]) {
          return h('div', { className: 'gt-notice gt-notice-info' }, '正在查找配置：先本地探测，必要时由 Agent 联网研究并本地复核…');
        }
        if (!result) return null;
        if (result.error) return h(Notice, { tone: 'error' }, result.error);

        return h(
          'div',
          { className: 'gt-candidates' },
          result.degraded ? h(Notice, { tone: 'warn' }, 'Agent 以降级模式运行（网络/模型不可用）。') : null,
          (result.notes || []).length > 0
            ? h(
                'ul',
                { className: 'gt-list' },
                result.notes.map(function (note, index) {
                  return h('li', { key: index }, h('span', { className: 'gt-muted' }, note));
                }),
              )
            : null,
          (result.candidates || []).length === 0
            ? h(Notice, null, '没有找到通过本地验证的配置文件。')
            : h(
                'ul',
                { className: 'gt-candidate-list' },
                result.candidates.slice(0, 6).map(function (candidate) {
                  var verified = candidate.verified || result.verifiedPath === candidate.path;
                  return h(
                    'li',
                    { key: candidate.path, className: 'gt-candidate' },
                    h(
                      'div',
                      { className: 'gt-candidate-head' },
                      h('span', { className: 'gt-mono gt-candidate-path' }, candidate.path),
                      h(Badge, { tone: candidate.grade === 'high' ? 'ok' : candidate.grade === 'medium' ? 'warn' : 'neutral' }, candidate.grade + ' ' + candidate.confidence),
                      verified ? h(Badge, { tone: 'ok' }, '已确认') : null,
                    ),
                    h(
                      'div',
                      { className: 'gt-muted' },
                      (candidate.evidence || []).slice(0, 4).join('；'),
                    ),
                    h(
                      'div',
                      { className: 'gt-toolbar' },
                      verified
                        ? null
                        : h(
                            Button,
                            {
                              onClick: function () {
                                confirmPath(game.id, candidate.path);
                              },
                            },
                            '确认该路径',
                          ),
                      h('span', { className: 'gt-muted' }, '来源 ' + candidate.source),
                    ),
                  );
                }),
              ),
          h(
            'div',
            { className: 'gt-toolbar' },
            h(
              Button,
              {
                onClick: function () {
                  startDiscover(game.id, false, false, false);
                },
              },
              '仅本地重查',
            ),
            h(
              Button,
              {
                onClick: function () {
                  startDiscover(game.id, true, true, true);
                },
              },
              '联网重查',
            ),
            result.runId
              ? h('span', { className: 'gt-muted' }, 'run ' + result.runId)
              : null,
          ),
        );
      };

      return h(
        'div',
        null,
        h(
          'div',
          { className: 'gt-toolbar' },
          h(Button, { onClick: function () { games.reload(); } }, '刷新'),
          h(Button, {
            onClick: function () {
              api('/scan', { method: 'POST' }).then(games.reload);
            },
          }, '重新扫描'),
          h(Button, {
            onClick: function () {
              updateManual({ open: !manual.open, error: null });
            },
          }, manual.open ? '取消添加' : '手动添加游戏'),
        ),
        manual.open
          ? h(
              'div',
              { className: 'gt-manual-form' },
              h('h3', null, '手动添加游戏'),
              h('p', { className: 'gt-muted' }, '适用于 GOG、Xbox/Game Pass、EA、Ubisoft、绿色版等没有 Steam/Epic 清单的游戏。填安装目录即可；可执行文件和配置目录可留空自动识别。'),
              h('label', null, h('span', null, '游戏名称（可选）'), h('input', {
                value: manual.name,
                placeholder: '例如：我的游戏',
                onChange: function (event) { updateManual({ name: event.target.value }); },
              })),
              h('label', null, h('span', null, '安装目录 *'), h('input', {
                value: manual.installDir,
                placeholder: 'D:\\Games\\MyGame',
                onChange: function (event) { updateManual({ installDir: event.target.value }); },
              })),
              h('label', null, h('span', null, '可执行文件（可选）'), h('input', {
                value: manual.executable,
                placeholder: 'D:\\Games\\MyGame\\Binaries\\Win64\\MyGame-Win64-Shipping.exe',
                onChange: function (event) { updateManual({ executable: event.target.value }); },
              })),
              h('label', null, h('span', null, '配置目录（可选）'), h('input', {
                value: manual.configDir,
                placeholder: '%LOCALAPPDATA%\\MyGame\\Saved\\Config\\WindowsNoEditor',
                onChange: function (event) { updateManual({ configDir: event.target.value }); },
              })),
              manual.error ? h(Notice, { tone: 'error' }, manual.error) : null,
              h(
                'div',
                { className: 'gt-toolbar' },
                h(Button, { primary: true, disabled: manual.busy, onClick: submitManual }, manual.busy ? '添加中…' : '添加'),
                h(Button, { disabled: manual.busy, onClick: function () { updateManual({ open: false, error: null }); } }, '取消'),
              ),
            )
          : null,
        h(Loading, { loading: games.loading, error: games.error }),
        list.length === 0
          ? h(Notice, null, '没有发现已安装的 UE4/UE5 游戏。Game Tuner 只扫描 Steam / Epic 的安装清单，并验证真实的目录结构。')
          : h(
              'ul',
              { className: 'gt-game-list' },
              list.map(function (game) {
                var active = game.id === props.activeGameId;
                var versionLabel = game.engine === 'unknown'
                  ? 'UE（版本未确认）'
                  : game.engine + (game.engineVersion ? ' ' + game.engineVersion : '');
                var shownWarnings = game.warnings.filter(function (warning) {
                  if (!game.verifiedConfig) return true;
                  return warning.indexOf('未找到 .uproject') < 0 && warning.indexOf('按可执行文件名') < 0;
                });
                return h(
                  'li',
                  { key: game.id, className: 'gt-game' + (active ? ' gt-game-active' : '') },
                  h(
                    'div',
                    { className: 'gt-game-head' },
                    h('strong', null, game.name),
                    h(Badge, null, versionLabel),
                    game.verifiedConfig ? h(Badge, { tone: 'ok' }, '配置已定位') : h(Badge, { tone: 'warn' }, '配置未定位'),
                    discoveries[game.id] && discoveries[game.id].verifiedPath
                      ? h(Badge, { tone: 'ok' }, '路径已确认')
                      : null,
                  ),
                  h('div', { className: 'gt-muted gt-mono' }, game.installDir),
                  h('div', { className: 'gt-muted' }, '项目名：' + (game.projectName || '未知') + '　可执行文件：' + (game.executable ? game.executable.split(/[\\/]/).pop() : '未知')),
                  game.configRoots.length > 0
                    ? h(
                        'div',
                        { className: 'gt-muted gt-mono' },
                        game.configRoots.map(function (root) {
                          return h('div', { key: root }, '配置目录：' + root);
                        }),
                      )
                    : null,
                  shownWarnings.length > 0 ? h(Notice, { tone: 'warn' }, shownWarnings.join('；')) : null,
                  shownWarnings.length === 0 && game.engine === 'unknown'
                    ? h('div', { className: 'gt-muted' }, '引擎版本未确认，不影响学习模式；可调项由游戏自身写入行为决定。')
                    : null,
                  h(
                    'div',
                    { className: 'gt-toolbar' },
                    h(
                      Button,
                      { primary: true, onClick: function () { props.onSelect(game.id); } },
                      active ? '当前选中' : '设为当前游戏',
                    ),
                    h(
                      Button,
                      {
                        disabled: busy[game.id] === true,
                        onClick: function () {
                          startDiscover(game.id, true, false, false);
                        },
                      },
                      busy[game.id] ? '查找中…' : '自动查找配置',
                    ),
                    h(
                      Button,
                      {
                        disabled: busy[game.id] === true,
                        onClick: function () {
                          startDiscover(game.id, false, false, false);
                        },
                      },
                      '仅本地',
                    ),
                    game.discoveredBy && game.discoveredBy.indexOf('manual') >= 0
                      ? h(Button, { onClick: function () { removeManual(game); } }, '移除手动添加')
                      : null,
                    h('details', null, h('summary', null, '识别证据'), h('ul', { className: 'gt-list' }, game.evidence.map(function (line, index) { return h('li', { key: index }, line); }))),
                  ),
                  renderDiscovery(game),
                );
              }),
            ),
      );
    }

    /* ---------------------------------------------------------------- */
    /* Optimizer                                                         */
    /* ---------------------------------------------------------------- */

    function OperationsTable(props) {
      if (!props.operations || props.operations.length === 0) {
        return h('p', { className: 'gt-muted' }, props.emptyText || '没有需要修改的项。');
      }
      return h(
        'table',
        { className: 'gt-table' },
        h('thead', null, h('tr', null, h('th', null, '参数'), h('th', null, '当前'), h('th', null, '修改为'), h('th', null, '理由'))),
        h(
          'tbody',
          null,
          props.operations.map(function (operation, index) {
            return h(
              'tr',
              { key: operation.key + index },
              h('td', { className: 'gt-mono' }, operation.key),
              h('td', { className: 'gt-mono' }, operation.before === null ? '（无）' : operation.before),
              h('td', { className: 'gt-mono gt-after' }, operation.after),
              h('td', { className: 'gt-reason' }, operation.reason),
            );
          }),
        ),
      );
    }

    function Optimizer(props) {
      var presetState = useState('balanced');
      var preset = presetState[0];
      var setPreset = presetState[1];
      var previewState = useState(null);
      var preview = previewState[0];
      var setPreview = previewState[1];
      var busyState = useState(false);
      var busy = busyState[0];
      var setBusy = busyState[1];
      var errorState = useState(null);
      var error = errorState[0];
      var setError = errorState[1];

      if (!props.gameId) return h(Notice, null, '请先在「游戏库」里选择一款游戏。');

      var runPreview = function () {
        setBusy(true);
        setError(null);
        api('/games/' + encodeURIComponent(props.gameId) + '/preview', { method: 'POST', body: { preset: preset } })
          .then(function (data) {
            setPreview(data);
            setBusy(false);
          })
          .catch(function (cause) {
            setError(cause.message);
            setBusy(false);
          });
      };

      var presets = [
        { id: 'performance', label: '性能优先', desc: '降低负载，优先帧率' },
        { id: 'balanced', label: '均衡模式', desc: '平衡画质与帧率' },
        { id: 'quality', label: '画质优先', desc: '在硬件允许范围内提升画质' },
      ];

      return h(
        'div',
        null,
        h(
          'div',
          { className: 'gt-presets' },
          presets.map(function (entry) {
            return h(
              'button',
              {
                key: entry.id,
                type: 'button',
                className: 'gt-preset' + (preset === entry.id ? ' gt-preset-active' : ''),
                onClick: function () {
                  setPreset(entry.id);
                  setPreview(null);
                },
              },
              h('strong', null, entry.label),
              h('span', null, entry.desc),
            );
          }),
        ),
        h(Button, { primary: true, disabled: busy, onClick: runPreview }, busy ? '生成中…' : '生成修改预览'),
        h(Loading, { error: error }),
        preview
          ? h(
              'div',
              null,
              h(
                Card,
                { title: '修改预览' },
                preview.refusal ? h(Notice, { tone: 'error' }, preview.refusal) : null,
                h(OperationsTable, { operations: preview.operations }),
                preview.warnings && preview.warnings.length > 0 ? h(Notice, { tone: 'warn' }, preview.warnings.join('；')) : null,
              ),
              preview.plan
                ? h(
                    Card,
                    { title: '修改计划' },
                    h(Stat, { label: '计划 ID', value: h('code', null, preview.plan.id) }),
                    h(Stat, { label: '有效期至', value: new Date(preview.plan.expiresAt).toLocaleString() }),
                    h(Stat, { label: '原始文件哈希', value: h('code', { className: 'gt-hash' }, preview.plan.originalHash) }),
                    h(Stat, { label: '修改后哈希', value: h('code', { className: 'gt-hash' }, preview.plan.expectedHash) }),
                    h(
                      Notice,
                      { tone: 'info' },
                      '写入必须经过 DSH 审批：回到对话里让助手调用 game_apply_patch，并附上计划 ID。',
                    ),
                    h(
                      'div',
                      { className: 'gt-copy-row' },
                      h(
                        'code',
                        { className: 'gt-copy' },
                        '应用 Game Tuner 计划 ' + preview.plan.id + '（' + preview.preset + '）到 ' + preview.game.name,
                      ),
                      h(
                        Button,
                        {
                          onClick: function () {
                            var text = '应用 Game Tuner 计划 ' + preview.plan.id + '（' + preview.preset + '）到 ' + preview.game.name;
                            if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text);
                            else window.prompt('复制下面的指令发给助手：', text);
                          },
                        },
                        '复制指令',
                      ),
                    ),
                  )
                : null,
              h(
                Card,
                { title: '被跳过的项' },
                h(
                  'ul',
                  { className: 'gt-list' },
                  (preview.skipped || []).slice(0, 12).map(function (entry, index) {
                    return h('li', { key: index }, h('span', { className: 'gt-mono' }, entry.setting), h('span', { className: 'gt-muted' }, entry.reason));
                  }),
                ),
              ),
            )
          : null,
        window.__GAME_TUNER_DESKTOP__ ? h(LearningPanel, { gameId: props.gameId }) : null,
      );
    }

    /* ---------------------------------------------------------------- */
    /* Analysis                                                          */
    /* ---------------------------------------------------------------- */

    function Analysis(props) {
      var analysis = useRemote(
        props.gameId ? '/games/' + encodeURIComponent(props.gameId) + '/analysis' : '/health',
        [props.gameId],
      );
      if (!props.gameId) return h(Notice, null, '请先在「游戏库」里选择一款游戏。');
      if (analysis.loading && !analysis.data) return h(Loading, { loading: true });
      if (analysis.error) return h(Notice, { tone: 'error' }, analysis.error);

      var data = analysis.data;
      var score = data.score;
      var labels = { gpu: '显卡', cpu: 'CPU', vram: '显存', memory: '内存', unknown: '整体' };

      return h(
        'div',
        null,
        h(
          'div',
          { className: 'gt-grid' },
          h(Stat, { label: '显卡评分', value: score.gpu === null ? '未知' : String(score.gpu) }),
          h(Stat, { label: 'CPU 评分', value: score.cpu === null ? '未知' : String(score.cpu) }),
          h(Stat, { label: '显存评分', value: score.vram === null ? '未知' : String(score.vram) }),
          h(Stat, { label: '内存评分', value: score.memory === null ? '未知' : String(score.memory) }),
        ),
        h(
          Card,
          { title: '瓶颈判断' },
          h('p', null, h(Badge, { tone: 'warn' }, labels[data.bottleneck.component]), ' ', data.bottleneck.summary),
          h('p', { className: 'gt-muted' }, '置信度：' + data.bottleneck.confidence),
        ),
        h(
          Card,
          { title: '设置与硬件匹配度' },
          h(
            'table',
            { className: 'gt-table' },
            h('thead', null, h('tr', null, h('th', null, '设置'), h('th', null, '当前'), h('th', null, '建议'), h('th', null, '判断'))),
            h(
              'tbody',
              null,
              data.settingsMatches.map(function (row, index) {
                return h(
                  'tr',
                  { key: index },
                  h('td', null, row.setting),
                  h('td', { className: 'gt-mono' }, row.current),
                  h('td', { className: 'gt-mono' }, row.recommended),
                  h('td', null, h(Badge, { tone: row.verdict === 'matched' ? 'ok' : 'warn' }, row.verdict), row.note),
                );
              }),
            ),
          ),
        ),
        h(
          Card,
          { title: '不确定性' },
          h('ul', { className: 'gt-list' }, data.uncertainty.map(function (line, index) { return h('li', { key: index }, line); })),
        ),
      );
    }

    /* ---------------------------------------------------------------- */
    /* Configuration manager                                             */
    /* ---------------------------------------------------------------- */

    function ConfigManager(props) {
      var profile = useRemote(
        props.gameId ? '/games/' + encodeURIComponent(props.gameId) + '/profile' : '/health',
        [props.gameId],
      );
      var backups = useRemote('/backups');
      var logs = useRemote('/logs?limit=30');
      if (!props.gameId) return h(Notice, null, '请先在「游戏库」里选择一款游戏。');

      var data = profile.data;
      var values = (data && data.values) || {};
      var keys = Object.keys(values);

      return h(
        'div',
        null,
        h(
          Card,
          { title: '配置文件' },
          data
            ? h(
                'div',
                null,
                h('div', { className: 'gt-mono' }, data.file ? data.file.path : '未找到配置文件'),
                h('div', { className: 'gt-muted' }, '编码：' + (data.settings ? data.settings.encoding : '未知') + '　白名单：' + data.whitelistStatus.reason),
                data.warnings.length > 0 ? h(Notice, { tone: 'warn' }, data.warnings.join('；')) : null,
              )
            : h(Loading, { loading: profile.loading, error: profile.error }),
        ),
        data
          ? h(
              Card,
              { title: '已读取的设置（' + keys.length + '）' },
              h(
                'table',
                { className: 'gt-table' },
                h('thead', null, h('tr', null, h('th', null, 'Section'), h('th', null, 'Key'), h('th', null, 'Value'))),
                h(
                  'tbody',
                  null,
                  keys.map(function (key) {
                    var parts = key.split('::');
                    return h('tr', { key: key }, h('td', { className: 'gt-mono' }, parts[0]), h('td', { className: 'gt-mono' }, parts[1]), h('td', { className: 'gt-mono' }, values[key]));
                  }),
                ),
              ),
            )
          : null,
        h(
          'div',
          { className: 'gt-columns' },
          h(
            Card,
            { title: '备份记录' },
            !backups.data || backups.data.backups.length === 0
              ? h('p', { className: 'gt-muted' }, '还没有备份。')
              : h(
                  'ul',
                  { className: 'gt-list' },
                  backups.data.backups.map(function (backup) {
                    return h(
                      'li',
                      { key: backup.id },
                      h('span', { className: 'gt-list-main gt-mono' }, backup.filePath),
                      h('span', { className: 'gt-muted' }, new Date(backup.createdAt).toLocaleString() + '　' + backup.sha256.slice(0, 12)),
                    );
                  }),
                ),
          ),
          h(
            Card,
            { title: '操作日志' },
            !logs.data || logs.data.entries.length === 0
              ? h('p', { className: 'gt-muted' }, '还没有日志。')
              : h(
                  'ul',
                  { className: 'gt-list' },
                  logs.data.entries.map(function (entry) {
                    return h('li', { key: entry.id }, h(Badge, { tone: entry.result === 'ok' ? 'ok' : 'warn' }, entry.action), h('span', { className: 'gt-list-main' }, entry.message), h('span', { className: 'gt-muted' }, new Date(entry.at).toLocaleString()));
                  }),
                ),
          ),
        ),
      );
    }

    /* ---------------------------------------------------------------- */
    /* Performance (v0.3)                                                */
    /* ---------------------------------------------------------------- */

    function Performance() {
      return h(
        Card,
        { title: '性能监控（第二阶段）' },
        h('p', null, '这一版本不采集帧率数据。计划中的 PresentMon 接入会提供平均 FPS、1% Low、Frame Time、CPU Busy 和 GPU Busy。'),
        h('p', { className: 'gt-muted' }, 'PresentMon 的 CPU Busy / GPU Busy 是帧级时间指标，不等同于 GPU 利用率、温度或功耗；温度、功耗需要额外的传感器后端。'),
        h(Notice, { tone: 'info' }, '在接入真实性能采集之前，Game Tuner 不会宣称任何具体 FPS 提升。'),
      );
    }

    /* ---------------------------------------------------------------- */
    /* Learning & trial (desktop app only)                               */
    /* ---------------------------------------------------------------- */

    function LearningPanel(props) {
      var gameId = props.gameId;
      var learningState = useState(null);
      var learning = learningState[0];
      var setLearning = learningState[1];
      var busyState = useState(false);
      var busy = busyState[0];
      var setBusy = busyState[1];
      var noticeState = useState(null);
      var notice = noticeState[0];
      var setNotice = noticeState[1];
      var errorState = useState(null);
      var error = errorState[0];
      var setError = errorState[1];
      var previewState = useState(null);
      var preview = previewState[0];
      var setPreview = previewState[1];
      var resultState = useState(null);
      var verifyResult = resultState[0];
      var setVerifyResult = resultState[1];

      var load = useCallback(function () {
        api('/api/learning?gameId=' + encodeURIComponent(gameId))
          .then(setLearning)
          .catch(function (cause) {
            setError(cause.message);
          });
      }, [gameId]);

      useEffect(function () {
        load();
      }, [load]);

      if (!window.__GAME_TUNER_DESKTOP__) return null;

      var run = function (path, body) {
        setBusy(true);
        setError(null);
        return api(path, { method: 'POST', body: body })
          .catch(function (cause) {
            setError(cause.message);
            throw cause;
          })
          .finally(function () {
            setBusy(false);
          });
      };

      var snapshot = function () {
        if (keys.length > 0 && !window.confirm('重新记录基线会把当前文件当作新基线。已学习的键会保留，但“改设置后尚未对比”的变化会丢失。继续？')) return;
        run('/api/learn', { gameId: gameId, action: 'snapshot' })
          .then(function (data) {
            setNotice('已记录基线（' + data.keys + ' 个键）。去游戏里改一项画质、完全退出，再点「完成学习」。');
            load();
          })
          .catch(function () {});
      };

      var diff = function () {
        run('/api/learn', { gameId: gameId, action: 'diff' })
          .then(function (data) {
            setNotice(
              data.changes.length === 0
                ? '没有检测到变化：请确认已在游戏内修改设置并完全退出游戏。'
                : '学习到 ' + data.changes.length + ' 处变化，其中 ' + data.learned.length + ' 个键已记入可调列表。',
            );
            setPreview(null);
            setVerifyResult(null);
            load();
          })
          .catch(function () {});
      };

      var startTrial = function (preset) {
        run('/api/trial/preview', { gameId: gameId, preset: preset })
          .then(function (data) {
            setPreview(data);
            setNotice(null);
          })
          .catch(function () {});
      };

      var applyTrial = function () {
        if (!preview || !preview.plan) return;
        var summary = preview.changes
          .map(function (change) {
            return change.key + ': ' + (change.before === null ? '（无）' : change.before) + ' → ' + change.after;
          })
          .join('\n');
        if (!window.confirm('将写入以下设置，然后需要启动游戏一次以验证：\n\n' + summary)) return;
        run('/api/trial/apply', { planId: preview.plan.id, confirm: true })
          .then(function (data) {
            if (!data.result || !data.result.ok) {
              setError((data.result && data.result.message) || '试运行写入失败。');
              return;
            }
            setPreview(null);
            setNotice('已写入 ' + data.trial.changes.length + ' 项。请启动游戏、进入设置确认，然后完全退出，再点「验证结果」。');
            load();
          })
          .catch(function () {});
      };

      var verifyTrial = function () {
        run('/api/trial/verify', { gameId: gameId })
          .then(function (data) {
            setVerifyResult(data);
            load();
          })
          .catch(function () {});
      };

      var rollbackTrial = function () {
        var trial = (verifyResult && verifyResult.trial) || (learning && learning.trials && learning.trials[0]);
        if (!trial) return;
        if (!window.confirm('恢复试运行之前的备份？')) return;
        run('/api/trial/rollback', { gameId: gameId, trialId: trial.id, confirm: true })
          .then(function () {
            setNotice('已恢复试运行之前的配置。');
            setVerifyResult(null);
            load();
          })
          .catch(function () {});
      };

      var keys = learning ? Object.values(learning.keys || {}) : [];
      var pending = learning && learning.trials ? learning.trials.find(function (trial) { return trial.state === 'pending'; }) : null;
      var stateLabel = { candidate: '已学习', 'trial-pending': '试运行中', honored: '已验证', rejected: '游戏不支持' };

      return h(
        Card,
        { title: '自动学习 / 试运行' },
        h('p', { className: 'gt-muted' }, '步骤：记录基线 → 在游戏里改一项画质并退出 → 完成学习 → 试运行 → 玩游戏后验证。无需手工维护白名单。'),
        h(
          'div',
          { className: 'gt-toolbar' },
          h(Button, { disabled: busy, onClick: snapshot }, '记录基线'),
          h(Button, { disabled: busy, onClick: diff }, '完成学习（对比变化）'),
          h(Button, { disabled: busy || keys.length === 0, onClick: function () { startTrial('performance'); } }, '试运行：性能'),
          h(Button, { disabled: busy || keys.length === 0, onClick: function () { startTrial('balanced'); } }, '试运行：均衡'),
          h(Button, { disabled: busy || keys.length === 0, onClick: function () { startTrial('quality'); } }, '试运行：画质'),
          pending ? h(Button, { disabled: busy, onClick: verifyTrial }, '验证结果') : null,
          h(Button, { disabled: busy || !pending, onClick: rollbackTrial }, '回滚'),
        ),
        notice ? h(Notice, { tone: 'info' }, notice) : null,
        error ? h(Notice, { tone: 'error' }, error) : null,
        learning && learning.baseline
          ? h('p', { className: 'gt-muted' }, '基线：' + new Date(learning.baseline.at).toLocaleString() + '　路径：' + learning.configPath)
          : null,
        keys.length === 0
          ? h('p', { className: 'gt-muted' }, '还没有学习到任何键。先点「记录基线」，再进游戏改设置。')
          : h(
              'table',
              { className: 'gt-table' },
              h('thead', null, h('tr', null, h('th', null, '键'), h('th', null, '类别'), h('th', null, '状态'), h('th', null, '当前值'))),
              h(
                'tbody',
                null,
                keys.slice(0, 15).map(function (key) {
                  return h(
                    'tr',
                    { key: key.section + key.key },
                    h('td', { className: 'gt-mono' }, key.key),
                    h('td', null, key.category),
                    h('td', null, h(Badge, { tone: key.state === 'honored' ? 'ok' : key.state === 'rejected' ? 'error' : 'warn' }, stateLabel[key.state] || key.state)),
                    h('td', { className: 'gt-mono' }, key.currentValue === null ? '—' : key.currentValue),
                  );
                }),
              ),
            ),
        preview
          ? h(
              'div',
              { className: 'gt-candidates' },
              h(OperationsTable, { operations: preview.changes.map(function (change) { return { section: change.section, key: change.key, before: change.before, after: change.after, reason: '试运行（学习键）' }; }) }),
              h(Button, { primary: true, disabled: busy, onClick: applyTrial }, '确认写入（会备份）'),
            )
          : null,
        verifyResult
          ? h(
              Notice,
              { tone: verifyResult.reverted.length === 0 ? 'info' : 'warn' },
              '验证结果：游戏保留 ' + verifyResult.honored.length + ' 项，回写 ' + verifyResult.reverted.length + ' 项。' +
                (verifyResult.reverted.length > 0 ? ' 已自动恢复备份。' : ''),
            )
          : null,
      );
    }

    /* ---------------------------------------------------------------- */
    /* Panel                                                             */
    /* ---------------------------------------------------------------- */

    var TABS = [
      { id: 'dashboard', label: '仪表盘' },
      { id: 'library', label: '游戏库' },
      { id: 'optimizer', label: '画质优化' },
      { id: 'analysis', label: 'AI 分析' },
      { id: 'config', label: '配置管理' },
      { id: 'performance', label: '性能监控' },
    ];

    function Panel() {
      var open = useOpen();
      var tabState = useState(activeTab);
      var tab = tabState[0];
      var setTab = tabState[1];
      var gameState = useState(activeGameId);
      var gameId = gameState[0];
      var setGameId = gameState[1];

      useEffect(function () {
        if (!open) return undefined;
        var onKey = function (event) {
          if (event.key === 'Escape') store.setOpen(false);
        };
        window.addEventListener('keydown', onKey);
        return function () {
          window.removeEventListener('keydown', onKey);
        };
      }, [open]);

      if (!open) return null;

      var selectGame = function (id) {
        activeGameId = id;
        setGameId(id);
      };
      var setActiveTab = function (id) {
        activeTab = id;
        setTab(id);
      };

      return h(
        'div',
        { className: 'gt-overlay', role: 'dialog', 'aria-label': 'Game Tuner' },
        h('style', null, CSS),
        h(
          'div',
          { className: 'gt-shell' },
          h(
            'header',
            { className: 'gt-header' },
            h('div', { className: 'gt-brand' }, h('span', { className: 'gt-brand-mark' }, '◎'), h('span', null, 'Game Tuner'), h('span', { className: 'gt-version' }, 'v0.1.0')),
            h(
              'nav',
              { className: 'gt-tabs' },
              TABS.map(function (entry) {
                return h(
                  'button',
                  {
                    key: entry.id,
                    type: 'button',
                    className: 'gt-tab' + (tab === entry.id ? ' gt-tab-active' : ''),
                    onClick: function () {
                      setActiveTab(entry.id);
                    },
                  },
                  entry.label,
                );
              }),
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'gt-close',
                'aria-label': '关闭',
                onClick: function () {
                  store.setOpen(false);
                },
              },
              '×',
            ),
          ),
          h(
            'main',
            { className: 'gt-main' },
            tab === 'dashboard' ? h(Dashboard) : null,
            tab === 'library' ? h(Library, { activeGameId: gameId, onSelect: selectGame }) : null,
            tab === 'optimizer' ? h(Optimizer, { gameId: gameId }) : null,
            tab === 'analysis' ? h(Analysis, { gameId: gameId }) : null,
            tab === 'config' ? h(ConfigManager, { gameId: gameId }) : null,
            tab === 'performance' ? h(Performance) : null,
          ),
          h('footer', { className: 'gt-footer' }, 'Game Tuner 默认只读；写入必须经 DSH 审批、备份与哈希校验。'),
        ),
      );
    }

    return {
      inject: ['slots'],
      /** The standalone Vite prototype reuses these components. */
      components: { Panel: Panel, Launcher: Launcher },
      apply: function apply(ctx) {
        ctx.slots.inject('sidebar.footer.action', function () {
          return ctx.slots.register(
            { name: 'sidebar.footer.action', id: 'game-tuner.launcher', order: 20, label: '画质调节' },
            Launcher,
          );
        });
        ctx.slots.inject('shell.overlay', function () {
          return ctx.slots.register(
            { name: 'shell.overlay', id: 'game-tuner.panel', order: 80 },
            Panel,
          );
        });
      },
    };
  }

  var CSS = [
    '.gt-launcher{display:flex;align-items:center;gap:8px;width:100%;padding:8px 10px;border:0;border-radius:8px;background:transparent;color:inherit;font:inherit;cursor:pointer}',
    '.gt-launcher:hover{background:rgba(127,127,127,.16)}',
    '.gt-launcher-compact{justify-content:center;padding:8px}',
    '.gt-launcher-icon{display:inline-grid;place-items:center;width:22px;height:22px;border-radius:6px;background:linear-gradient(135deg,#3b82f6,#8b5cf6);color:#fff;font-size:13px;line-height:1}',
    '.gt-overlay{position:fixed;inset:0;z-index:2000;pointer-events:auto;background:rgba(8,10,16,.55);backdrop-filter:blur(2px);display:flex;align-items:stretch;justify-content:center}',
    '.gt-shell{display:flex;flex-direction:column;width:min(1180px,96vw);height:calc(100vh - 32px);margin:16px auto;background:var(--dsw-alias-bg-layer-1,#16181d);color:var(--dsw-alias-label-primary,#e6e8ee);border:1px solid rgba(127,127,127,.25);border-radius:14px;overflow:hidden;box-shadow:0 24px 64px rgba(0,0,0,.45);font:14px/1.55 system-ui,"Segoe UI","Microsoft YaHei",sans-serif}',
    '.gt-header{display:flex;align-items:center;gap:18px;padding:12px 18px;border-bottom:1px solid rgba(127,127,127,.22);background:var(--dsw-alias-bg-layer-2,#1b1e25);flex-wrap:wrap}',
    '.gt-brand{display:flex;align-items:center;gap:10px;font-weight:650;font-size:15px}',
    '.gt-brand-mark{display:inline-grid;place-items:center;width:26px;height:26px;border-radius:8px;background:linear-gradient(135deg,#3b82f6,#8b5cf6);color:#fff}',
    '.gt-version{color:#8b93a7;font-weight:400;font-size:12px}',
    '.gt-tabs{display:flex;gap:4px;flex:1;flex-wrap:wrap}',
    '.gt-tab{border:0;background:transparent;color:inherit;padding:6px 12px;border-radius:8px;cursor:pointer;font:inherit;opacity:.75}',
    '.gt-tab:hover{background:rgba(127,127,127,.14);opacity:1}',
    '.gt-tab-active{background:rgba(59,130,246,.18);color:#8ab4ff;opacity:1}',
    '.gt-close{border:0;background:transparent;color:inherit;font-size:22px;line-height:1;cursor:pointer;padding:2px 8px;border-radius:6px;opacity:.7}',
    '.gt-close:hover{background:rgba(127,127,127,.18);opacity:1}',
    '.gt-main{flex:1;overflow:auto;padding:18px}',
    '.gt-footer{padding:8px 18px;border-top:1px solid rgba(127,127,127,.18);color:#8b93a7;font-size:12px}',
    '.gt-toolbar{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:12px}',
    '.gt-manual-form{border:1px solid rgba(255,255,255,.1);border-radius:12px;padding:14px 16px;margin-bottom:14px;background:rgba(255,255,255,.02)}',
    '.gt-manual-form h3{margin:0 0 6px;font-size:15px}',
    '.gt-manual-form label{display:grid;grid-template-columns:160px 1fr;gap:10px;align-items:center;margin:8px 0;font-size:12px;color:rgba(255,255,255,.65)}',
    '.gt-manual-form input{width:100%;box-sizing:border-box;padding:7px 10px;border-radius:8px;border:1px solid rgba(255,255,255,.14);background:rgba(0,0,0,.25);color:inherit;font:inherit}',
    '.gt-btn{border:1px solid rgba(127,127,127,.35);background:rgba(127,127,127,.08);color:inherit;border-radius:8px;padding:6px 12px;cursor:pointer;font:inherit}',
    '.gt-btn:hover:not(:disabled){background:rgba(127,127,127,.18)}',
    '.gt-btn:disabled{opacity:.5;cursor:default}',
    '.gt-btn-primary{border-color:#3b82f6;background:#2563eb;color:#fff}',
    '.gt-btn-primary:hover:not(:disabled){background:#1d4ed8}',
    '.gt-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:12px;margin-bottom:16px}',
    '.gt-stat{padding:12px 14px;border:1px solid rgba(127,127,127,.22);border-radius:10px;background:rgba(127,127,127,.06)}',
    '.gt-stat-label{color:#8b93a7;font-size:12px;margin-bottom:4px}',
    '.gt-stat-value{font-weight:600;font-size:15px;word-break:break-word}',
    '.gt-stat-hint{color:#8b93a7;font-size:12px;margin-top:4px}',
    '.gt-card{border:1px solid rgba(127,127,127,.22);border-radius:12px;padding:14px 16px;margin-bottom:16px;background:rgba(127,127,127,.05)}',
    '.gt-card-title{margin:0 0 10px;font-size:14px;font-weight:650}',
    '.gt-columns{display:grid;grid-template-columns:1fr 1fr;gap:16px}',
    '@media(max-width:860px){.gt-columns{grid-template-columns:1fr}}',
    '.gt-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:8px;max-height:320px;overflow:auto}',
    '.gt-list li{display:flex;gap:8px;align-items:baseline;flex-wrap:wrap}',
    '.gt-list-main{flex:1;min-width:120px}',
    '.gt-muted{color:#8b93a7;font-size:12px}',
    '.gt-mono{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;word-break:break-all}',
    '.gt-badge{display:inline-block;padding:1px 8px;border-radius:999px;font-size:11px;border:1px solid rgba(127,127,127,.35);background:rgba(127,127,127,.12)}',
    '.gt-badge-ok{border-color:#2f9e68;background:rgba(47,158,104,.18);color:#6ee7a8}',
    '.gt-badge-warn{border-color:#c08a24;background:rgba(192,138,36,.18);color:#f0c26b}',
    '.gt-badge-error{border-color:#c0392b;background:rgba(192,57,43,.18);color:#ff9c8f}',
    '.gt-notice{border-radius:10px;padding:10px 12px;margin:8px 0;font-size:13px;border:1px solid rgba(127,127,127,.3);background:rgba(127,127,127,.08)}',
    '.gt-notice-warn{border-color:#c08a24;background:rgba(192,138,36,.12)}',
    '.gt-notice-error{border-color:#c0392b;background:rgba(192,57,43,.14)}',
    '.gt-notice-info{border-color:#3b82f6;background:rgba(59,130,246,.12)}',
    '.gt-game-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:12px}',
    '.gt-game{border:1px solid rgba(127,127,127,.22);border-radius:12px;padding:12px 14px;display:flex;flex-direction:column;gap:6px}',
    '.gt-game-active{border-color:#3b82f6;box-shadow:0 0 0 1px rgba(59,130,246,.4) inset}',
    '.gt-game-head{display:flex;gap:8px;align-items:center;flex-wrap:wrap}',
    '.gt-presets{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px;margin-bottom:12px}',
    '.gt-preset{display:flex;flex-direction:column;gap:2px;text-align:left;padding:12px;border-radius:10px;border:1px solid rgba(127,127,127,.3);background:rgba(127,127,127,.06);color:inherit;cursor:pointer;font:inherit}',
    '.gt-preset span{color:#8b93a7;font-size:12px}',
    '.gt-preset-active{border-color:#3b82f6;background:rgba(59,130,246,.14)}',
    '.gt-table{width:100%;border-collapse:collapse;font-size:12px}',
    '.gt-table th,.gt-table td{text-align:left;padding:6px 8px;border-bottom:1px solid rgba(127,127,127,.18);vertical-align:top}',
    '.gt-table th{color:#8b93a7;font-weight:500}',
    '.gt-after{color:#6ee7a8}',
    '.gt-reason{color:#9aa3b8}',
    '.gt-hash{font-size:10px}',
    '.gt-copy-row{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:8px}',
    '.gt-copy{flex:1;min-width:220px;padding:6px 10px;border-radius:8px;background:rgba(127,127,127,.12);font-family:ui-monospace,Consolas,monospace;font-size:11px;word-break:break-all}',
    '.gt-candidates{margin-top:10px;padding-top:8px;border-top:1px dashed rgba(127,127,127,.25)}',
    '.gt-candidate-list{list-style:none;margin:8px 0 0;padding:0;display:flex;flex-direction:column;gap:8px}',
    '.gt-candidate{border:1px solid rgba(127,127,127,.2);border-radius:8px;padding:8px 10px}',
    '.gt-candidate-head{display:flex;gap:8px;align-items:center;flex-wrap:wrap}',
    '.gt-candidate-path{flex:1;min-width:200px}',
    '.gt-overlay *{box-sizing:border-box}',
  ].join('\n');

  global.__GAME_TUNER_UI__ = {
    createGameTunerClient: createGameTunerClient,
    /** Open the panel without a sidebar click; used by the standalone prototype. */
    open: function open() {
      store.setOpen(true);
    },
    /** Observe the panel open state (used by the desktop app shell). */
    isOpen: store.isOpen,
    subscribe: store.subscribe,
  };

  if (global.__ModuleLoader__ && typeof global.__ModuleLoader__.load === 'function') {
    global.__ModuleLoader__.load({
      id: '@game-tuner/dsh-bundle',
      factory: function factory(require) {
        return createGameTunerClient(require('react'));
      },
    });
  }
})(typeof window !== 'undefined' ? window : globalThis);

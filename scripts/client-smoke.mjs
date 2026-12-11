/**
 * Client-half smoke test.
 *
 * Loads `packages/dsh-bundle/client.js` with a fake `window.__ModuleLoader__`,
 * applies it to a fake slot registry, and renders both registered components to
 * static markup. It proves the module parses, registers into the expected slots,
 * and that the components render without throwing — the parts that can be
 * checked without a browser.
 *
 * Run: node scripts/client-smoke.mjs
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

const here = path.dirname(fileURLToPath(import.meta.url));
const clientFile = path.resolve(here, '..', 'packages', 'dsh-bundle', 'client.js');

const loads = [];
const registrations = [];

globalThis.window = {
  __ModuleLoader__: {
    load(definition) {
      loads.push(definition);
    },
  },
  addEventListener() {},
  removeEventListener() {},
  prompt() {},
};

await import(`file://${clientFile.replace(/\\/g, '/')}`);

function assert(condition, message) {
  if (!condition) {
    console.error(`FAIL: ${message}`);
    process.exit(1);
  }
  console.log(`ok - ${message}`);
}

assert(loads.length === 1, 'client registers exactly one module');
assert(loads[0].id === '@game-tuner/dsh-bundle', 'module id equals the package name');
assert(typeof loads[0].factory === 'function', 'module exposes a factory');

const client = loads[0].factory((id) => {
  if (id === 'react') return React;
  throw new Error(`unexpected require: ${id}`);
});
assert(Array.isArray(client.inject) && client.inject.includes('slots'), 'client injects slots');

const fakeCtx = {
  slots: {
    inject(_name, callback) {
      return callback();
    },
    register(options, Component) {
      registrations.push({ options, Component });
      return () => {};
    },
  },
};
client.apply(fakeCtx);

const keys = registrations.map((entry) => entry.options.name);
assert(keys.includes('sidebar.footer.action'), 'registers a sidebar action');
assert(keys.includes('shell.overlay'), 'registers a frame-wide panel');
assert(
  registrations.every((entry) => typeof entry.Component === 'function'),
  'every registration is a component',
);

const launcher = registrations.find((entry) => entry.options.name === 'sidebar.footer.action');
const launcherHtml = renderToStaticMarkup(React.createElement(launcher.Component, { wide: true }));
assert(launcherHtml.includes('画质调节'), 'launcher renders its label');
assert(launcherHtml.includes('gt-launcher-icon'), 'launcher renders its icon');

window.__GAME_TUNER_UI__.open();
const panel = registrations.find((entry) => entry.options.name === 'shell.overlay');
const panelHtml = renderToStaticMarkup(React.createElement(panel.Component));
assert(panelHtml.includes('Game Tuner'), 'panel renders the brand');
assert(panelHtml.includes('gt-tabs'), 'panel renders its tab bar');
for (const label of ['仪表盘', '游戏库', '画质优化', 'AI 分析', '配置管理', '性能监控']) {
  assert(panelHtml.includes(label), `panel renders the "${label}" tab`);
}
assert(panelHtml.includes('默认只读'), 'panel states the read-only default');

console.log('\nclient smoke test passed');

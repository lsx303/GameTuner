import React from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import { Chat } from './chat.jsx';
// Registers window.__GAME_TUNER_UI__; the DSH module loader is absent here.
import '../../../packages/dsh-bundle/client.js';

const ui = window.__GAME_TUNER_UI__;
window.__GAME_TUNER_DESKTOP__ = true;
const panelClient = ui.createGameTunerClient(React);
const Panel = panelClient.components.Panel;

function usePanelOpen() {
  return React.useSyncExternalStore(ui.subscribe, ui.isOpen, ui.isOpen);
}

function App() {
  const [tab, setTab] = React.useState('panel');
  const panelOpen = usePanelOpen();

  return React.createElement(
    'div',
    { className: 'app' },
    React.createElement(
      'header',
      { className: 'app-bar' },
      React.createElement('div', { className: 'app-brand' }, React.createElement('span', { className: 'app-mark' }, '◎'), '画质助手'),
      React.createElement(
        'nav',
        { className: 'app-tabs' },
        React.createElement(
          'button',
          { type: 'button', className: tab === 'panel' ? 'active' : '', onClick: () => { ui.open(); setTab('panel'); } },
          '画质面板',
        ),
        React.createElement('button', { type: 'button', className: tab === 'chat' ? 'active' : '', onClick: () => setTab('chat') }, 'AI 助手'),
      ),
      React.createElement('span', { className: 'app-version' }, 'v0.2'),
    ),
    React.createElement(
      'main',
      { className: 'app-main' },
      React.createElement(
        'div',
        { className: 'app-page', style: { display: tab === 'panel' ? 'block' : 'none' } },
        panelOpen
          ? React.createElement(Panel)
          : React.createElement(
              'div',
              { className: 'placeholder' },
              React.createElement('h2', null, '画质面板已关闭'),
              React.createElement(
                'button',
                {
                  type: 'button',
                  className: 'primary',
                  onClick: () => {
                    ui.open();
                    setTab('panel');
                  },
                },
                '重新打开',
              ),
            ),
      ),
      tab === 'chat' ? React.createElement(Chat) : null,
    ),
  );
}

createRoot(document.getElementById('root')).render(React.createElement(App));

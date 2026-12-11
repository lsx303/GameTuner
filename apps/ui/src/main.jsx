import React from 'react';
import { createRoot } from 'react-dom/client';
import { installMockApi } from './mock-api.js';
// Registers window.__GAME_TUNER_UI__ and the DSH slots (the loader is absent here).
import '../../../packages/dsh-bundle/client.js';

installMockApi();
window.__GAME_TUNER_UI__.open();

const client = window.__GAME_TUNER_UI__.createGameTunerClient(React);
const Panel = client.components.Panel;

const root = createRoot(document.getElementById('root'));
root.render(React.createElement(Panel));

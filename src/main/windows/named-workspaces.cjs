const { navigation, validBounds } = require('./workspace.cjs');

const nameOf = value => typeof value === 'string' && value.length <= 64 ? value.trim() : '';

function layoutBounds(value) {
  if (!validBounds(value)) return;
  const { x, y, width, height, minimum } = value;
  return { x, y, width, height, ...(Number.isInteger(minimum) && minimum > 0 && minimum <= height && { minimum }) };
}

// This is a layout, independent of chat identity, content and privacy settings.
function workspace(value) {
  const name = nameOf(value?.name);
  const bounds = layoutBounds(value?.layout?.bounds);
  if (!name || !bounds?.minimum || !['panel', 'dashboard'].includes(value.visible)) return;
  const { normalPanel, miniPosition, mini } = value.layout;
  const detached = {};
  for (const view of ['chat', 'transcript', 'toolbar', 'notepad']) {
    const rect = layoutBounds(value.detached?.[view]);
    if (rect) detached[view] = rect;
  }
  const position = layoutBounds(miniPosition);
  if (position) {
    if (Number.isInteger(miniPosition.expandedHeight)) position.expandedHeight = miniPosition.expandedHeight;
    position.expanded = miniPosition.expanded === true;
  }
  return {
    name, visible: value.visible, maximized: value.maximized === true,
    dashboardBounds: layoutBounds(value.dashboardBounds), detached,
    panel: navigation('panel', value.panel) || navigation('panel', { page: 'chat' }),
    dashboard: navigation('dashboard', value.dashboard) || navigation('dashboard', { page: 'start' }),
    layout: { bounds, mini: mini === true, normalPanel: layoutBounds(normalPanel), miniPosition: position },
  };
}

function savedWorkspaces(values) {
  return Array.isArray(values) ? values.map(workspace).filter(Boolean).slice(0, 32) : [];
}

function workspaceActions(parts, { recoverySnapshot, restoreWorkspace, detached }) {
  let restoring = false;
  return {
    async 'named-workspace'({ operation, name: input } = {}) {
      const { state } = parts.windows;
      const name = nameOf(input);
      const prefs = parts.settings.state.preferences;
      if (!name || restoring || parts.lifecycle.state.quitting || parts.sessions.active()?.incognito ||
          parts.attachments.state.capturing || state.interactionLocked || parts.recording.state.permissionsOnboarding) return false;
      const entries = prefs.workspaces || [];
      const saved = entries.find(item => item.name === name);
      if (operation === 'apply') {
        if (!saved || parts.answers.state.requestPreview || parts.live.liveStatus()) return false;
        restoring = true;
        try {
          for (const view of detached.tabs.keys()) detached.close(view);
          if (state.dashboard.isMaximized?.() && !saved.maximized) state.dashboard.unmaximize();
          if (!restoreWorkspace(saved)) return false;
          const results = await Promise.all(Object.entries(saved.detached).map(([view, rect]) => detached.detach(view, rect)));
          return results.every(Boolean);
        } finally {
          restoring = false;
          parts.presentation.update();
        }
      }
      const others = entries.filter(item => item !== saved);
      if (operation === 'save' && !saved && others.length < 32) {
        const windows = {};
        for (const [view, { window, hidden }] of detached.tabs) {
          if (!hidden && !window.isDestroyed()) windows[view] = window.getBounds();
        }
        const item = workspace({ ...recoverySnapshot(), name, detached: windows });
        if (!item) return false;
        others.push(item);
      } else if (operation !== 'delete' || !saved) return false;
      prefs.workspaces = others;
      parts.persistence.save();
      parts.presentation.update();
      return true;
    },
  };
}

module.exports = { savedWorkspaces, workspaceActions };

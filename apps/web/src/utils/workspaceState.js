/**
 * @typedef {{ id: string, name: string, path: string, isDirty?: boolean }} WorkspaceTab
 * @typedef {{ fileTree: Array<any>, fileBuffers: Map<string, string>, savedBuffers: Map<string, string>, openTabs: WorkspaceTab[], activeTabPath: string }} WorkspaceEditorState
 */

/** @returns {WorkspaceEditorState} */
export function createEmptyWorkspaceEditorState() {
  return { fileTree: [], fileBuffers: new Map(), savedBuffers: new Map(), openTabs: [], activeTabPath: '' };
}

/**
 * @param {Array<any>} fileTree
 * @param {Array<{path: string, content?: string}>} files
 * @param {WorkspaceTab[]} [openTabs]
 * @param {string} [activeTabPath]
 * @returns {WorkspaceEditorState}
 */
export function createWorkspaceEditorState(fileTree, files, openTabs = [], activeTabPath = '') {
  const fileBuffers = new Map(files.map((file) => [file.path, file.content || '']));
  return {
    fileTree,
    fileBuffers,
    savedBuffers: new Map(fileBuffers),
    openTabs,
    activeTabPath,
  };
}

/** @param {string} workspaceId @param {string} filePath @returns {string} */
export function createEditorModelPath(workspaceId, filePath) {
  const normalizedPath = filePath.startsWith('/') ? filePath : `/${filePath}`;
  return `/${encodeURIComponent(workspaceId)}${normalizedPath}`;
}

/**
 * @param {Map<string, WorkspaceEditorState>} states
 * @param {string} workspaceId
 * @param {(state: WorkspaceEditorState) => WorkspaceEditorState} update
 * @returns {Map<string, WorkspaceEditorState>}
 */
export function updateWorkspaceEditorState(states, workspaceId, update) {
  const next = new Map(states);
  next.set(workspaceId, update(states.get(workspaceId) || createEmptyWorkspaceEditorState()));
  return next;
}

export function openWorkspaceFile(state, workspaceId, path) {
  const isOpen = state.openTabs.some((tab) => tab.path === path);
  const name = path.split('/').pop() || path;

  return {
    ...state,
    openTabs: isOpen
      ? state.openTabs
      : [...state.openTabs, { id: `${workspaceId}:${path}`, name, path }],
    activeTabPath: path,
  };
}

export function closeWorkspaceFile(state, path, confirmDirtyClose = () => true) {
  const closingTab = state.openTabs.find((tab) => tab.path === path);
  if (closingTab?.isDirty && !confirmDirtyClose(path)) {
    return state;
  }

  const openTabs = state.openTabs.filter((tab) => tab.path !== path);
  return {
    ...state,
    openTabs,
    activeTabPath: state.activeTabPath === path
      ? (openTabs[openTabs.length - 1]?.path || '')
      : state.activeTabPath,
  };
}

export function updateWorkspaceFileContent(state, path, content) {
  const savedContent = state.savedBuffers.get(path);
  return {
    ...state,
    fileBuffers: new Map(state.fileBuffers).set(path, content),
    openTabs: state.openTabs.map((tab) =>
      tab.path === path
        ? { ...tab, isDirty: savedContent === undefined || content !== savedContent }
        : tab,
    ),
  };
}

export function markWorkspaceFileSaved(state, path, savedContent) {
  if (!state.fileBuffers.has(path)) return state;

  const fileBuffers = new Map(state.fileBuffers);
  const savedBuffers = new Map(state.savedBuffers).set(path, savedContent);
  const hasNewerEdits = fileBuffers.get(path) !== savedContent;

  return {
    ...state,
    savedBuffers,
    openTabs: state.openTabs.map((tab) =>
      tab.path === path ? { ...tab, isDirty: hasNewerEdits } : tab,
    ),
  };
}

export function addWorkspaceFile(state, workspaceId, file) {
  const item = {
    id: file.id,
    name: file.name,
    path: file.path,
    type: file.type,
    ...(file.type === 'directory' ? { children: [] } : {}),
  };
  const next = { ...state, fileTree: [...state.fileTree, item] };
  if (file.type === 'directory') return next;

  const content = file.content || '';
  return openWorkspaceFile({
    ...next,
    fileBuffers: new Map(state.fileBuffers).set(file.path, content),
    savedBuffers: new Map(state.savedBuffers).set(file.path, content),
  }, workspaceId, file.path);
}

export function findWorkspaceFile(items, path) {
  for (const item of items) {
    if (item.path === path) return item;
    if (item.type === 'directory' && Array.isArray(item.children)) {
      const found = findWorkspaceFile(item.children, path);
      if (found) return found;
    }
  }
  return undefined;
}

export function removeWorkspaceFileState(state, path) {
  const openTabs = state.openTabs.filter((tab) => tab.path !== path);
  const fileBuffers = new Map(state.fileBuffers);
  const savedBuffers = new Map(state.savedBuffers);
  fileBuffers.delete(path);
  savedBuffers.delete(path);

  return {
    ...state,
    fileTree: removeFileTreeItem(state.fileTree, path),
    fileBuffers,
    savedBuffers,
    openTabs,
    activeTabPath: state.activeTabPath === path
      ? (openTabs[openTabs.length - 1]?.path || '')
      : state.activeTabPath,
  };
}

/**
 * Replace server file data while retaining unsaved buffers for this workspace.
 * @param {WorkspaceEditorState} current
 * @param {Array<any>} fileTree
 * @param {Array<{path: string, content?: string}>} files
 * @returns {WorkspaceEditorState}
 */
export function replaceWorkspaceFiles(current, fileTree, files) {
  const buffers = new Map(files.map((file) => [file.path, file.content || '']));
  const savedBuffers = new Map(buffers);
  const dirtyPaths = new Set(current.openTabs.filter((tab) => tab.isDirty).map((tab) => tab.path));

  for (const path of dirtyPaths) {
    if (current.fileBuffers.has(path)) buffers.set(path, current.fileBuffers.get(path) || '');
  }

  const openTabs = current.openTabs.filter((tab) => buffers.has(tab.path));
  const activeTabPath = openTabs.some((tab) => tab.path === current.activeTabPath)
    ? current.activeTabPath
    : (openTabs[0]?.path || '');

  return { fileTree, fileBuffers: buffers, savedBuffers, openTabs, activeTabPath };
}

/** @param {Array<any>} items @param {string} path @returns {Array<any>} */
export function removeFileTreeItem(items, path) {
  return items.flatMap((item) => {
    if (item.path === path) return [];
    if (item.type !== 'directory' || !Array.isArray(item.children)) return [item];
    return [{ ...item, children: removeFileTreeItem(item.children, path) }];
  });
}

import React, { useState, useEffect, useRef } from 'react';
import type { WorkspaceSummary, FileTreeItem, FileNode } from '@cloud-ide/shared';
import {
  mockWorkspaceSummaries,
  mockFileTree,
  mockFileNodes,
} from '@cloud-ide/shared';
import { FileTreeExplorer } from './FileTreeExplorer.js';
import { TabBar } from './TabBar.js';
import { MonacoEditorView } from './MonacoEditorView.js';
import { TerminalView } from './TerminalView.js';
import { ExecutionPanel } from './ExecutionPanel.js';
import { Code2, Play, Save, Terminal as TerminalIcon, Cpu } from 'lucide-react';
import { getLanguageFromPath } from '../utils/language.js';
import { executeWasmFallback } from '../utils/wasmeval.js';
import { executeExecutionRequest } from '../utils/executionApi.js';
import { DEFAULT_REQUEST_TIMEOUT_MS, withRequestTimeout } from '../utils/requestTimeout.js';
import type { ExecutionResult } from '../utils/executionState.js';
import type { ExecutionFlowState, ExecutionRunContext } from '../utils/executionFlow.js';
import {
  beginExecutionFlow,
  createExecutionFlowState,
  failExecutionFlow,
  resolveExecutionFlow,
} from '../utils/executionFlow.js';
import {
  createWorkspaceEditorState,
  closeWorkspaceFile,
  openWorkspaceFile,
  removeFileTreeItem,
  replaceWorkspaceFiles,
  updateWorkspaceFileContent,
  updateWorkspaceEditorState,
} from '../utils/workspaceState.js';

type WorkspaceFileLoadState =
  | { status: 'loading' }
  | { status: 'ready' }
  | { status: 'error'; message: string };

export interface CloudIdeProps {
  /** Optional execution override for embedding and tests. */
  execute?: (context: ExecutionRunContext) => Promise<ExecutionResult>;
}

export const CloudIde: React.FC<CloudIdeProps> = ({ execute = executeExecutionRequest }) => {
  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>(mockWorkspaceSummaries);
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string>(mockWorkspaceSummaries[0]?.id || '');
  const [workspaceEditors, setWorkspaceEditors] = useState(() => new Map([
    [mockWorkspaceSummaries[0]?.id || '', createWorkspaceEditorState(
      mockFileTree,
      mockFileNodes,
      [
        { id: '1', name: 'index.js', path: '/src/index.js' },
        { id: '2', name: 'README.md', path: '/README.md' },
      ],
      '/src/index.js',
    )],
  ]));
  const [fileLoadStates, setFileLoadStates] = useState<Record<string, WorkspaceFileLoadState>>({});
  const [fileLoadAttempt, setFileLoadAttempt] = useState(0);
  const [statusMessage, setStatusMessage] = useState<string>('Ready');
  const [showTerminal, setShowTerminal] = useState<boolean>(true);
  const [showExecutionPanel, setShowExecutionPanel] = useState(false);
  const [executionFlow, setExecutionFlow] = useState<ExecutionFlowState>(createExecutionFlowState);
  const executionFlowRef = useRef(executionFlow);

  // Load workspaces from backend API on mount
  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    const fetchWorkspaces = async () => {
      try {
        const json = await withRequestTimeout(async (signal) => {
          const res = await fetch('/api/v1/workspaces', { signal });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          return res.json();
        }, DEFAULT_REQUEST_TIMEOUT_MS, controller.signal);
        if (!cancelled && json.success && Array.isArray(json.data) && json.data.length > 0) {
          setWorkspaces(json.data);
          setActiveWorkspaceId((currentId) =>
            json.data.some((workspace: WorkspaceSummary) => workspace.id === currentId)
              ? currentId
              : json.data[0].id,
          );
        } else if (!cancelled && (!json.success || !Array.isArray(json.data))) {
          throw new Error(json.message || 'Unexpected workspace response');
        }
      } catch (error) {
        if (cancelled) return;
        const message = error instanceof Error ? error.message : 'Unknown error';
        setStatusMessage(`Workspace request failed; showing sample workspace. ${message}`);
      }
    };
    void fetchWorkspaces();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, []);

  // Load workspace files when active workspace changes
  useEffect(() => {
    if (!activeWorkspaceId) return;
    let cancelled = false;
    const controller = new AbortController();
    const workspaceId = activeWorkspaceId;
    setFileLoadStates((prev) => ({ ...prev, [workspaceId]: { status: 'loading' } }));

    const fetchWorkspaceFiles = async () => {
      try {
        const json = await withRequestTimeout(async (signal) => {
          const res = await fetch(`/api/v1/workspaces/${encodeURIComponent(workspaceId)}/files`, { signal });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          return res.json();
        }, DEFAULT_REQUEST_TIMEOUT_MS, controller.signal);
        if (!json.success || !json.data) {
          const message = typeof json.error?.message === 'string'
            ? json.error.message
            : json.message;
          throw new Error(message || 'Unexpected workspace response');
        }
        if (cancelled) return;
        const files = Array.isArray(json.data.files) ? json.data.files as FileNode[] : [];
        setWorkspaceEditors((prev) => updateWorkspaceEditorState(prev, workspaceId, (state) =>
          replaceWorkspaceFiles(state, Array.isArray(json.data.tree) ? json.data.tree : [], files),
        ));
        setFileLoadStates((prev) => ({ ...prev, [workspaceId]: { status: 'ready' } }));
      } catch (error) {
        if (cancelled) return;
        const message = error instanceof Error ? error.message : 'Unknown error';
        setFileLoadStates((prev) => ({
          ...prev,
          [workspaceId]: { status: 'error', message },
        }));
      }
    };

    void fetchWorkspaceFiles();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [activeWorkspaceId, fileLoadAttempt]);

  const activeEditor = workspaceEditors.get(activeWorkspaceId) || createWorkspaceEditorState([], []);
  const { fileTree, fileBuffers, openTabs, activeTabPath } = activeEditor;
  const fileLoadState = fileLoadStates[activeWorkspaceId];

  const handleSelectFile = (path: string) => {
    setWorkspaceEditors((prev) => updateWorkspaceEditorState(
      prev,
      activeWorkspaceId,
      (state) => openWorkspaceFile(state, activeWorkspaceId, path),
    ));
  };

  const handleCloseTab = (path: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setWorkspaceEditors((prev) => updateWorkspaceEditorState(
      prev,
      activeWorkspaceId,
      (state) => closeWorkspaceFile(state, path),
    ));
  };

  const handleContentChange = (newContent: string) => {
    if (!activeTabPath) return;
    setWorkspaceEditors((prev) => updateWorkspaceEditorState(
      prev,
      activeWorkspaceId,
      (state) => updateWorkspaceFileContent(state, activeTabPath, newContent),
    ));
  };

  const handleSaveActiveFile = () => {
    if (!activeTabPath) return;
    setStatusMessage(`Not saved: ${activeTabPath} is only stored in this browser session.`);
  };

  const handleRunActiveFile = async () => {
    if (!activeTabPath) return;
    const context: ExecutionRunContext = {
      workspaceId: activeWorkspaceId,
      filePath: activeTabPath,
      content: activeContent,
      runtime: activeWorkspace?.runtime || 'node',
    };
    const started = beginExecutionFlow(executionFlowRef.current, {
      workspaceId: context.workspaceId,
      filePath: context.filePath,
    });
    if (started === executionFlowRef.current) return;

    executionFlowRef.current = started;
    setExecutionFlow(started);
    setShowExecutionPanel(true);
    const requestId = started.requestId;

    try {
      const result = await execute(context);
      const next = resolveExecutionFlow(executionFlowRef.current, requestId, result);
      executionFlowRef.current = next;
      setExecutionFlow(next);
    } catch (error) {
      const requestError = error instanceof Error ? error.message : undefined;
      const next = failExecutionFlow(executionFlowRef.current, requestId, requestError);
      executionFlowRef.current = next;
      setExecutionFlow(next);
    }
  };

  const handleCreateFile = (name: string, isDirectory: boolean) => {
    const cleanName = name.trim();
    const path = `/${cleanName}`;
    const newItem: FileTreeItem = {
      id: `file_${Date.now()}`,
      name: cleanName,
      path,
      type: isDirectory ? 'directory' : 'file',
      ...(isDirectory ? { children: [] } : {}),
    };

    setWorkspaceEditors((prev) => updateWorkspaceEditorState(prev, activeWorkspaceId, (state) => ({
      ...state,
      fileTree: [...state.fileTree, newItem],
      fileBuffers: isDirectory ? state.fileBuffers : new Map(state.fileBuffers).set(path, ''),
      openTabs: isDirectory || state.openTabs.some((tab) => tab.path === path)
        ? state.openTabs
        : [...state.openTabs, { id: `${activeWorkspaceId}:${path}`, name: cleanName, path, isDirty: true }],
      activeTabPath: isDirectory ? state.activeTabPath : path,
    })));
    setStatusMessage(`Created ${path} in the local editor state; it was not sent to the backend.`);
  };

  const handleDeleteFile = (path: string) => {
    setWorkspaceEditors((prev) => updateWorkspaceEditorState(prev, activeWorkspaceId, (state) => {
      const openTabs = state.openTabs.filter((tab) => tab.path !== path);
      const fileBuffers = new Map(state.fileBuffers);
      fileBuffers.delete(path);
      return {
        ...state,
        fileTree: removeFileTreeItem(state.fileTree, path),
        fileBuffers,
        openTabs,
        activeTabPath: state.activeTabPath === path
          ? (openTabs[openTabs.length - 1]?.path || '')
          : state.activeTabPath,
      };
    }));
    setStatusMessage(`Removed ${path} from the local editor state; it was not sent to the backend.`);
  };

  const handleWasmOfflineRun = async () => {
    setStatusMessage('Running offline client-side WebAssembly fallback...');
    const result = await executeWasmFallback('square', [12]);
    if (result.success) {
      setStatusMessage(`WASM (square(12)): ${result.result} (${result.durationMs}ms offline)`);
    } else {
      setStatusMessage(result.output);
    }
  };

  const activeWorkspace = workspaces.find((w) => w.id === activeWorkspaceId) || workspaces[0];
  const activeContent = activeTabPath ? fileBuffers.get(activeTabPath) || '' : '';
  const activeLanguage = activeTabPath ? getLanguageFromPath(activeTabPath) : 'plaintext';

  return (
    <div className="ide-layout">
      {/* IDE Top Toolbar */}
      <div className="ide-toolbar">
        <div className="toolbar-left">
          <div className="workspace-selector-wrapper">
            <label className="toolbar-label" htmlFor="workspace-select">Workspace:</label>
            <select
              id="workspace-select"
              className="workspace-select"
              value={activeWorkspaceId}
              onChange={(e) => setActiveWorkspaceId(e.target.value)}
            >
              {workspaces.map((ws) => (
                <option key={ws.id} value={ws.id}>
                  {ws.name} ({ws.runtime})
                </option>
              ))}
            </select>
          </div>
          <span className="runtime-badge">{activeWorkspace?.runtime || 'node'}</span>
        </div>

        <div className="toolbar-center">
          <span className="active-filepath">{activeTabPath || 'No file selected'}</span>
        </div>

        <div className="toolbar-right">
          <button
            className="toolbar-btn primary-btn"
            onClick={handleWasmOfflineRun}
            title="Instant Offline Client-side WebAssembly Execution"
            aria-label="Run WebAssembly offline demo"
          >
            <Cpu size={14} color="#bc8cff" />
            <span>WASM Offline</span>
          </button>
          <button
            className="toolbar-btn primary-btn"
            onClick={() => setShowTerminal((prev) => !prev)}
            title="Toggle Terminal Dock"
            aria-label="Toggle terminal dock"
          >
            <TerminalIcon size={14} />
            <span>Terminal</span>
          </button>
          <button
            className="toolbar-btn primary-btn"
            onClick={() => setShowExecutionPanel((prev) => !prev)}
            title="Show execution status and contract readiness"
            aria-expanded={showExecutionPanel}
            aria-label="Toggle execution panel"
          >
            <Play size={14} />
            <span>Execution</span>
          </button>
          <button
            className="toolbar-btn primary-btn"
            onClick={handleSaveActiveFile}
            disabled={!activeTabPath}
            title="Save Buffer (Ctrl+S / Cmd+S)"
            aria-label="Save active file"
          >
            <Save size={14} />
            <span>Save</span>
          </button>
          <button
            className="toolbar-btn success-btn"
            onClick={handleRunActiveFile}
            title="Run the active file through the execution API"
            disabled={!activeTabPath || executionFlow.status === 'pending' || executionFlow.status === 'running'}
            aria-label="Run active file"
          >
            <Play size={14} />
            <span>Run</span>
          </button>
        </div>
      </div>

      {/* IDE Main Area: Sidebar + Editor */}
      <div className="ide-body">
        {/* Left Sidebar: File Tree Explorer */}
        <aside className="ide-sidebar">
          <FileTreeExplorer
            items={fileTree}
            activeFilePath={activeTabPath}
            isLoading={fileLoadState?.status === 'loading'}
            loadError={fileLoadState?.status === 'error' ? fileLoadState.message : undefined}
            onRetry={() => setFileLoadAttempt((attempt) => attempt + 1)}
            onSelectFile={handleSelectFile}
            onCreateFile={handleCreateFile}
            onDeleteFile={handleDeleteFile}
          />
        </aside>

        {/* Right Editor Area: Tabs + Monaco Editor */}
        <main className="ide-editor-area">
          <TabBar
            tabs={openTabs}
            activeTabPath={activeTabPath}
            onSelectTab={handleSelectFile}
            onCloseTab={handleCloseTab}
          />

          <div className="editor-container">
            <MonacoEditorView
              workspaceId={activeWorkspaceId}
              filePath={activeTabPath}
              content={activeContent}
              onChangeContent={handleContentChange}
            />
          </div>

          {showExecutionPanel && (
            <ExecutionPanel
              status={executionFlow.status}
              result={executionFlow.result}
              requestError={executionFlow.requestError}
              workspaceId={executionFlow.source?.workspaceId || activeWorkspaceId}
              filePath={executionFlow.source?.filePath || activeTabPath || 'No file selected'}
              onRun={handleRunActiveFile}
              onClose={() => setShowExecutionPanel(false)}
            />
          )}

          {/* Docked Interactive Terminal */}
          <TerminalView
            workspaceId={activeWorkspace?.id || 'ws_default'}
            isMinimized={!showTerminal}
            onToggleMinimize={() => setShowTerminal((prev) => !prev)}
          />
        </main>
      </div>

      {/* Bottom Status Bar */}
      <footer className="ide-statusbar" role="status" aria-live="polite">
        <div className="statusbar-left">
          <span className="status-item">
            <Code2 size={13} style={{ marginRight: 4 }} />
            {activeLanguage.toUpperCase()}
          </span>
          <span className="status-item">UTF-8</span>
          <span className="status-item">{statusMessage}</span>
        </div>
        <div className="statusbar-right">
          <span className="status-item">Zaalima Cloud IDE v0.1.0</span>
          <span className="status-item">Execution: API adapter configured</span>
        </div>
      </footer>
    </div>
  );
};

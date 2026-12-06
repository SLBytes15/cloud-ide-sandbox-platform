import React, { useState, useEffect, useRef } from 'react';
import type { WorkspaceSummary, FileNode } from '@cloud-ide/shared';
import { FileTreeExplorer } from './FileTreeExplorer.js';
import { TabBar } from './TabBar.js';
import { MonacoEditorView } from './MonacoEditorView.js';
import { TerminalView } from './TerminalView.js';
import { ExecutionPanel } from './ExecutionPanel.js';
import { Code2, Play, Save, Terminal as TerminalIcon, Cpu } from 'lucide-react';
import { getLanguageFromPath } from '../utils/language.js';
import { executeWasmFallback } from '../utils/wasmeval.js';
import { executeExecutionRequest } from '../utils/executionApi.js';
import { createWorkspaceFile, deleteWorkspaceFile, saveWorkspaceFile } from '../utils/fileApi.js';
import { DEFAULT_REQUEST_TIMEOUT_MS, withRequestTimeout } from '../utils/requestTimeout.js';
import type { ExecutionResult } from '../utils/executionState.js';
import type { ExecutionFlowState, ExecutionRunContext } from '../utils/executionFlow.js';
import type { WorkspaceEditorState } from '../utils/workspaceState.js';
import {
  beginExecutionFlow,
  createExecutionFlowState,
  failExecutionFlow,
  resolveExecutionFlow,
} from '../utils/executionFlow.js';
import {
  addWorkspaceFile,
  createWorkspaceEditorState,
  closeWorkspaceFile,
  findWorkspaceFile,
  markWorkspaceFileSaved,
  openWorkspaceFile,
  removeWorkspaceFileState,
  replaceWorkspaceFiles,
  updateWorkspaceFileContent,
  updateWorkspaceEditorState,
} from '../utils/workspaceState.js';

type WorkspaceLoadState =
  | { status: 'loading' }
  | { status: 'ready' }
  | { status: 'empty' }
  | { status: 'error'; message: string };

type WorkspaceFileLoadState =
  | { status: 'loading' }
  | { status: 'ready' }
  | { status: 'error'; message: string };

async function readApiResponse(response: Response) {
  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new Error(`The API returned an invalid response (HTTP ${response.status}).`);
  }
  if (!response.ok) {
    const message = typeof payload?.error?.message === 'string'
      ? payload.error.message
      : `HTTP ${response.status}`;
    throw new Error(message);
  }
  return payload;
}

export interface CloudIdeProps {
  /** Optional execution override for embedding and tests. */
  execute?: (context: ExecutionRunContext) => Promise<ExecutionResult>;
}

export const CloudIde: React.FC<CloudIdeProps> = ({ execute = executeExecutionRequest }) => {
  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([]);
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string>('');
  const [workspaceEditors, setWorkspaceEditors] = useState<Map<string, WorkspaceEditorState>>(() => new Map());
  const [workspaceLoadState, setWorkspaceLoadState] = useState<WorkspaceLoadState>({ status: 'loading' });
  const [workspaceLoadAttempt, setWorkspaceLoadAttempt] = useState(0);
  const [fileLoadStates, setFileLoadStates] = useState<Record<string, WorkspaceFileLoadState>>({});
  const [fileLoadAttempt, setFileLoadAttempt] = useState(0);
  const [busyFileIds, setBusyFileIds] = useState<Set<string>>(() => new Set());
  const [statusMessage, setStatusMessage] = useState<string>('Ready');
  const [showTerminal, setShowTerminal] = useState<boolean>(true);
  const [showExecutionPanel, setShowExecutionPanel] = useState(false);
  const [executionFlow, setExecutionFlow] = useState<ExecutionFlowState>(createExecutionFlowState);
  const executionFlowRef = useRef(executionFlow);

  // Load workspaces from the backend API.
  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    setWorkspaceLoadState({ status: 'loading' });
    const fetchWorkspaces = async () => {
      try {
        const json = await withRequestTimeout(async (signal) => {
          const res = await fetch('/api/v1/workspaces', { signal });
          return readApiResponse(res);
        }, DEFAULT_REQUEST_TIMEOUT_MS, controller.signal);
        if (!json.success || !Array.isArray(json.data)) {
          const message = typeof json.error?.message === 'string' ? json.error.message : json.message;
          throw new Error(message || 'Unexpected workspace response');
        }
        if (!cancelled) {
          setWorkspaces(json.data);
          setActiveWorkspaceId((currentId) =>
            json.data.some((workspace: WorkspaceSummary) => workspace.id === currentId)
              ? currentId
              : (json.data[0]?.id || ''),
          );
          setWorkspaceLoadState(json.data.length > 0 ? { status: 'ready' } : { status: 'empty' });
        }
      } catch (error) {
        if (cancelled) return;
        const message = error instanceof Error ? error.message : 'Unknown error';
        setWorkspaces([]);
        setActiveWorkspaceId('');
        setWorkspaceLoadState({ status: 'error', message });
      }
    };
    void fetchWorkspaces();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [workspaceLoadAttempt]);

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
          return readApiResponse(res);
        }, DEFAULT_REQUEST_TIMEOUT_MS, controller.signal);
        if (!json.success || !json.data) {
          const message = typeof json.error?.message === 'string'
            ? json.error.message
            : json.message;
          throw new Error(message || 'Unexpected workspace response');
        }
        if (cancelled) return;
        if (!Array.isArray(json.data.files) || !Array.isArray(json.data.tree)) {
          throw new Error('The workspace files API returned an invalid response.');
        }
        const files = json.data.files as FileNode[];
        setWorkspaceEditors((prev) => updateWorkspaceEditorState(prev, workspaceId, (state) =>
          replaceWorkspaceFiles(state, json.data.tree, files),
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
    if (!activeWorkspaceId) return;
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
      (state) => closeWorkspaceFile(
        state,
        path,
        (dirtyPath) => window.confirm(`Discard unsaved changes to ${dirtyPath}?`),
      ),
    ));
  };

  const handleContentChange = (newContent: string) => {
    if (!activeWorkspaceId || !activeTabPath) return;
    setWorkspaceEditors((prev) => updateWorkspaceEditorState(
      prev,
      activeWorkspaceId,
      (state) => updateWorkspaceFileContent(state, activeTabPath, newContent),
    ));
  };

  const handleSaveActiveFile = async () => {
    if (!activeWorkspaceId || !activeTabPath || fileLoadState?.status === 'loading') return;
    const workspaceId = activeWorkspaceId;
    const path = activeTabPath;
    const file = findWorkspaceFile(activeEditor.fileTree, path);
    if (!file || file.type !== 'file') {
      setStatusMessage(`Could not save ${path}: the file is not available in the workspace tree.`);
      return;
    }
    if (busyFileIds.has(file.id)) return;

    const content = activeEditor.fileBuffers.get(path) || '';
    setBusyFileIds((current) => new Set(current).add(file.id));
    setStatusMessage(`Saving ${path}...`);
    try {
      await saveWorkspaceFile(file.id, workspaceId, content);
      setWorkspaceEditors((prev) => updateWorkspaceEditorState(prev, workspaceId, (state) =>
        markWorkspaceFileSaved(state, path, content),
      ));
      setStatusMessage(`Saved ${path}.`);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      setStatusMessage(`Could not save ${path}: ${message}`);
    } finally {
      setBusyFileIds((current) => {
        const next = new Set(current);
        next.delete(file.id);
        return next;
      });
    }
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

  const handleCreateFile = async (name: string, isDirectory: boolean): Promise<boolean> => {
    if (!activeWorkspaceId) {
      setStatusMessage('Could not create a file: select a workspace first.');
      return false;
    }
    if (fileLoadState?.status === 'loading') {
      setStatusMessage('Wait for workspace files to finish loading before creating files.');
      return false;
    }
    const cleanName = name.trim();
    if (!cleanName || cleanName.includes('/') || cleanName.includes('\\')) {
      setStatusMessage('Could not create a file: enter a valid root-level name.');
      return false;
    }
    const path = `/${cleanName}`;
    const workspaceId = activeWorkspaceId;
    setStatusMessage(`Creating ${path}...`);
    try {
      const file = await createWorkspaceFile(workspaceId, {
        name: cleanName,
        path,
        type: isDirectory ? 'directory' : 'file',
        content: '',
      });
      setWorkspaceEditors((prev) => updateWorkspaceEditorState(prev, workspaceId, (state) =>
        addWorkspaceFile(state, workspaceId, file),
      ));
      setStatusMessage(`Created ${path}.`);
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      setStatusMessage(`Could not create ${path}: ${message}`);
      return false;
    }
  };

  const handleDeleteFile = async (path: string) => {
    if (!activeWorkspaceId || fileLoadState?.status === 'loading') return;
    const workspaceId = activeWorkspaceId;
    const file = findWorkspaceFile(activeEditor.fileTree, path);
    if (!file) {
      setStatusMessage(`Could not delete ${path}: the file is not available in the workspace tree.`);
      return;
    }
    if (busyFileIds.has(file.id)) return;

    setBusyFileIds((current) => new Set(current).add(file.id));
    setStatusMessage(`Deleting ${path}...`);
    try {
      await deleteWorkspaceFile(file.id);
      setWorkspaceEditors((prev) => updateWorkspaceEditorState(prev, workspaceId, (state) =>
        removeWorkspaceFileState(state, path),
      ));
      setStatusMessage(`Deleted ${path}.`);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      setStatusMessage(`Could not delete ${path}: ${message}`);
    } finally {
      setBusyFileIds((current) => {
        const next = new Set(current);
        next.delete(file.id);
        return next;
      });
    }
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
  const activeFile = activeTabPath ? findWorkspaceFile(fileTree, activeTabPath) : undefined;
  const isActiveFileBusy = Boolean(activeFile && busyFileIds.has(activeFile.id));
  const handleSaveActiveFileRef = useRef(handleSaveActiveFile);
  handleSaveActiveFileRef.current = handleSaveActiveFile;

  useEffect(() => {
    const handleSaveShortcut = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        void handleSaveActiveFileRef.current();
      }
    };
    window.addEventListener('keydown', handleSaveShortcut);
    return () => window.removeEventListener('keydown', handleSaveShortcut);
  }, []);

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
              disabled={workspaceLoadState.status === 'loading' || workspaces.length === 0}
              onChange={(e) => setActiveWorkspaceId(e.target.value)}
            >
              {workspaces.length === 0 && (
                <option value="">
                  {workspaceLoadState.status === 'loading'
                    ? 'Loading workspaces...'
                    : workspaceLoadState.status === 'error'
                      ? 'Workspaces unavailable'
                      : 'No workspaces available'}
                </option>
              )}
              {workspaces.map((ws) => (
                <option key={ws.id} value={ws.id}>
                  {ws.name} ({ws.runtime})
                </option>
              ))}
            </select>
            {workspaceLoadState.status === 'error' && (
              <span className="workspace-load-notice" role="alert">
                Could not load workspaces ({workspaceLoadState.message}).
                <button type="button" onClick={() => setWorkspaceLoadAttempt((attempt) => attempt + 1)}>
                  Retry
                </button>
              </span>
            )}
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
            disabled={!activeTabPath || isActiveFileBusy || fileLoadState?.status === 'loading'}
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
            emptyMessage={activeWorkspaceId
              ? 'No files in workspace'
              : workspaceLoadState.status === 'loading'
                ? 'Loading workspaces...'
                : workspaceLoadState.status === 'empty'
                  ? 'No workspaces available'
                  : workspaceLoadState.status === 'error'
                    ? 'Workspace files are unavailable.'
                    : 'Select a workspace to view files.'}
            disabled={!activeWorkspaceId || fileLoadState?.status === 'loading'}
            busyFileIds={busyFileIds}
            onRetry={() => setFileLoadAttempt((attempt) => attempt + 1)}
            onSelectFile={handleSelectFile}
            onCreateFile={handleCreateFile}
            onDeleteFile={activeWorkspaceId ? handleDeleteFile : undefined}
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
          {showTerminal && (
            <TerminalView
              workspaceId={activeWorkspace?.id || 'ws_default'}
              onToggleMinimize={() => setShowTerminal(false)}
            />
          )}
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
          <span className="status-item">Execution: backend availability checked on Run</span>
        </div>
      </footer>
    </div>
  );
};

import type { FileNode, FileTreeItem } from '@cloud-ide/shared';

export interface WorkspaceTabState {
  id: string;
  name: string;
  path: string;
  isDirty?: boolean;
}

export interface WorkspaceEditorState {
  fileTree: FileTreeItem[];
  fileBuffers: Map<string, string>;
  savedBuffers: Map<string, string>;
  openTabs: WorkspaceTabState[];
  activeTabPath: string;
}

export function createEmptyWorkspaceEditorState(): WorkspaceEditorState;
export function createEditorModelPath(workspaceId: string, filePath: string): string;
export function createWorkspaceEditorState(
  fileTree: FileTreeItem[],
  files: FileNode[],
  openTabs?: WorkspaceTabState[],
  activeTabPath?: string,
): WorkspaceEditorState;
export function updateWorkspaceEditorState(
  states: Map<string, WorkspaceEditorState>,
  workspaceId: string,
  update: (state: WorkspaceEditorState) => WorkspaceEditorState,
): Map<string, WorkspaceEditorState>;
export function openWorkspaceFile(
  state: WorkspaceEditorState,
  workspaceId: string,
  path: string,
): WorkspaceEditorState;
export function closeWorkspaceFile(
  state: WorkspaceEditorState,
  path: string,
  confirmDirtyClose?: (path: string) => boolean,
): WorkspaceEditorState;
export function updateWorkspaceFileContent(
  state: WorkspaceEditorState,
  path: string,
  content: string,
): WorkspaceEditorState;
export function markWorkspaceFileSaved(
  state: WorkspaceEditorState,
  path: string,
  savedContent: string,
): WorkspaceEditorState;
export function addWorkspaceFile(
  state: WorkspaceEditorState,
  workspaceId: string,
  file: FileNode,
): WorkspaceEditorState;
export function findWorkspaceFile(items: FileTreeItem[], path: string): FileTreeItem | undefined;
export function removeWorkspaceFileState(state: WorkspaceEditorState, path: string): WorkspaceEditorState;
export function replaceWorkspaceFiles(
  current: WorkspaceEditorState,
  fileTree: FileTreeItem[],
  files: FileNode[],
): WorkspaceEditorState;
export function removeFileTreeItem(items: FileTreeItem[], path: string): FileTreeItem[];

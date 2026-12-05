import type { FileNode, FileNodeType } from '@cloud-ide/shared';

export interface CreateWorkspaceFileInput {
  name: string;
  path: string;
  type: FileNodeType;
  content: string;
}

export function createWorkspaceFile(
  workspaceId: string,
  file: CreateWorkspaceFileInput,
  fetcher?: typeof fetch,
  timeoutMs?: number,
): Promise<FileNode>;

export function saveWorkspaceFile(
  fileId: string,
  workspaceId: string,
  content: string,
  fetcher?: typeof fetch,
  timeoutMs?: number,
): Promise<FileNode>;

export function deleteWorkspaceFile(
  fileId: string,
  fetcher?: typeof fetch,
  timeoutMs?: number,
): Promise<void>;

import { Request, Response, NextFunction } from 'express';
import { FileModel } from '../models/file.model.js';
import { NotFoundError, BadRequestError, ConflictError } from '../utils/errors.js';
import { sendSuccess } from '../utils/apiResponse.js';
import { isDatabaseConnected } from '../config/database.js';
import { normalizeAndValidatePath } from '../utils/pathSecurity.js';
import type { FileNode, FileTreeItem } from '@cloud-ide/shared';

// In-memory fallback cache for files
export const inMemoryFiles = new Map<string, FileNode[]>();

export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function extractParam(value: unknown): string {
  const raw = Array.isArray(value) ? value[0] : value;
  return typeof raw === 'string' ? raw.trim() : '';
}

export function deleteFallbackFilesByWorkspace(workspaceId?: string | null): boolean {
  if (!workspaceId || typeof workspaceId !== 'string') {
    return false;
  }
  const cleanId = workspaceId.trim();
  if (!cleanId) return false;
  return inMemoryFiles.delete(cleanId);
}

export function buildFileTree(files: Array<{ id: string; name: string; path: string; type: 'file' | 'directory'; parentId?: string | null }>): FileTreeItem[] {
  const itemMap = new Map<string, FileTreeItem>();
  const rootItems: FileTreeItem[] = [];

  // Create nodes
  for (const f of files) {
    itemMap.set(f.id, {
      id: f.id,
      name: f.name,
      path: f.path,
      type: f.type,
      ...(f.type === 'directory' ? { children: [] } : {}),
    });
  }

  // Nest children avoiding self-references and cyclical dependencies
  for (const f of files) {
    const current = itemMap.get(f.id)!;
    if (f.parentId && f.parentId !== f.id && itemMap.has(f.parentId)) {
      // Check for cycles before attaching to parent
      let isCycle = false;
      let ancestorId: string | null = f.parentId;
      const visited = new Set<string>([f.id]);
      while (ancestorId && itemMap.has(ancestorId)) {
        if (visited.has(ancestorId)) {
          isCycle = true;
          break;
        }
        visited.add(ancestorId);
        const parentNode = files.find((item) => item.id === ancestorId);
        ancestorId = parentNode?.parentId || null;
      }

      if (!isCycle) {
        const parent = itemMap.get(f.parentId)!;
        if (!parent.children) parent.children = [];
        parent.children.push(current);
        continue;
      }
    }
    rootItems.push(current);
  }

  return rootItems;
}

export async function getWorkspaceFiles(req: Request, res: Response, next: NextFunction) {
  try {
    const workspaceId = extractParam(req.params.id);
    if (!workspaceId) {
      throw new BadRequestError('Workspace ID is required');
    }

    if (!isDatabaseConnected()) {
      const files = inMemoryFiles.get(workspaceId) || [];
      const tree = buildFileTree(files);
      return sendSuccess(res, { files, tree }, 'Workspace files retrieved from fallback store');
    }

    const docs = await FileModel.find({ workspaceId }).sort({ path: 1 }).lean();
    const files: FileNode[] = docs.map((doc: any) => ({
      id: doc._id.toString(),
      workspaceId: doc.workspaceId.toString(),
      name: doc.name,
      path: doc.path,
      type: doc.type,
      parentId: doc.parentId ? doc.parentId.toString() : null,
      size: doc.size,
      content: doc.content,
      createdAt: doc.createdAt.toISOString(),
      updatedAt: doc.updatedAt.toISOString(),
    }));

    const tree = buildFileTree(files);
    return sendSuccess(res, { files, tree }, 'Workspace files retrieved successfully');
  } catch (err) {
    return next(err);
  }
}

export async function createFile(req: Request, res: Response, next: NextFunction) {
  try {
    const workspaceId = extractParam(req.params.id);
    if (!workspaceId) throw new BadRequestError('Workspace ID is required');

    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      throw new BadRequestError('Request body must be a valid JSON object');
    }

    const { name, path, type = 'file', parentId = null, content = '' } = req.body;

    const cleanName = typeof name === 'string' ? name.trim() : '';
    if (
      !cleanName ||
      name.includes('\0') ||
      cleanName.includes('/') ||
      cleanName.includes('\\') ||
      cleanName === '.' ||
      cleanName === '..'
    ) {
      throw new BadRequestError('File name is required and must be a valid single path segment');
    }
    if (!path || typeof path !== 'string') throw new BadRequestError('File path is required');
    if (type !== 'file' && type !== 'directory') {
      throw new BadRequestError('Field "type" must be either "file" or "directory"');
    }
    if (typeof content !== 'string') {
      throw new BadRequestError('Field "content" must be a string');
    }

    const pathValidation = normalizeAndValidatePath(path);
    if (!pathValidation.valid) {
      throw new BadRequestError(pathValidation.error, { code: pathValidation.code });
    }

    const cleanPath = pathValidation.path;
    const cleanContent = type === 'directory' ? '' : content;
    const size = Buffer.byteLength(cleanContent, 'utf8');

    if (!isDatabaseConnected()) {
      const existing = inMemoryFiles.get(workspaceId) || [];
      if (existing.some((f) => f.path === cleanPath)) {
        throw new ConflictError(`File or directory at path "${cleanPath}" already exists`);
      }

      const fileId = `file_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
      const newFile: FileNode = {
        id: fileId,
        workspaceId,
        name: name.trim(),
        path: cleanPath,
        type: type === 'directory' ? 'directory' : 'file',
        parentId: parentId || null,
        size,
        content: cleanContent,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      existing.push(newFile);
      inMemoryFiles.set(workspaceId, existing);
      return sendSuccess(res, newFile, 'File created in fallback store', 201);
    }

    // Check duplicate path in workspace
    const existing = await FileModel.findOne({ workspaceId, path: cleanPath });
    if (existing) {
      throw new ConflictError(`File or directory at path "${cleanPath}" already exists`);
    }

    const doc = await FileModel.create({
      workspaceId,
      name: name.trim(),
      path: cleanPath,
      type: type === 'directory' ? 'directory' : 'file',
      parentId: parentId || null,
      size,
      content: cleanContent,
    });

    const fileNode: FileNode = {
      id: doc._id.toString(),
      workspaceId: doc.workspaceId.toString(),
      name: doc.name,
      path: doc.path,
      type: doc.type,
      parentId: doc.parentId ? doc.parentId.toString() : null,
      size: doc.size,
      content: doc.content,
      createdAt: doc.createdAt.toISOString(),
      updatedAt: doc.updatedAt.toISOString(),
    };

    return sendSuccess(res, fileNode, 'File created successfully', 201);
  } catch (err) {
    return next(err);
  }
}

export async function getFileById(req: Request, res: Response, next: NextFunction) {
  try {
    const fileId = extractParam(req.params.fileId);
    if (!fileId) throw new BadRequestError('File ID is required');

    if (!isDatabaseConnected()) {
      for (const list of inMemoryFiles.values()) {
        const found = list.find((f) => f.id === fileId);
        if (found) return sendSuccess(res, found);
      }
      throw new NotFoundError(`File with ID ${fileId} not found`);
    }

    const doc = await FileModel.findById(fileId).lean();
    if (!doc) {
      throw new NotFoundError(`File with ID ${fileId} not found`);
    }

    const fileNode: FileNode = {
      id: (doc as any)._id.toString(),
      workspaceId: (doc as any).workspaceId.toString(),
      name: (doc as any).name,
      path: (doc as any).path,
      type: (doc as any).type,
      parentId: (doc as any).parentId ? (doc as any).parentId.toString() : null,
      size: (doc as any).size,
      content: (doc as any).content,
      createdAt: (doc as any).createdAt.toISOString(),
      updatedAt: (doc as any).updatedAt.toISOString(),
    };

    return sendSuccess(res, fileNode);
  } catch (err) {
    return next(err);
  }
}

export async function updateFileContent(req: Request, res: Response, next: NextFunction) {
  try {
    const fileId = extractParam(req.params.fileId);
    if (!fileId) throw new BadRequestError('File ID is required');

    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      throw new BadRequestError('Request body must be a valid JSON object');
    }

    const { content } = req.body;
    if (typeof content !== 'string') throw new BadRequestError('Content must be a string');

    const size = Buffer.byteLength(content, 'utf8');

    if (!isDatabaseConnected()) {
      for (const list of inMemoryFiles.values()) {
        const found = list.find((f) => f.id === fileId);
        if (found) {
          if (found.type === 'directory') {
            throw new BadRequestError('Cannot update content of a directory node');
          }
          found.content = content;
          found.size = size;
          found.updatedAt = new Date().toISOString();
          return sendSuccess(res, found, 'File updated in fallback store');
        }
      }
      throw new NotFoundError(`File with ID ${fileId} not found`);
    }

    const target = await FileModel.findById(fileId);
    if (!target) {
      throw new NotFoundError(`File with ID ${fileId} not found`);
    }
    if (target.type === 'directory') {
      throw new BadRequestError('Cannot update content of a directory node');
    }

    target.content = content;
    target.size = size;
    await target.save();

    const fileNode: FileNode = {
      id: target._id.toString(),
      workspaceId: target.workspaceId.toString(),
      name: target.name,
      path: target.path,
      type: target.type,
      parentId: target.parentId ? target.parentId.toString() : null,
      size: target.size,
      content: target.content,
      createdAt: target.createdAt.toISOString(),
      updatedAt: target.updatedAt.toISOString(),
    };

    return sendSuccess(res, fileNode, 'File updated successfully');
  } catch (err) {
    return next(err);
  }
}

export async function deleteFile(req: Request, res: Response, next: NextFunction) {
  try {
    const fileId = extractParam(req.params.fileId);
    if (!fileId) throw new BadRequestError('File ID is required');

    if (!isDatabaseConnected()) {
      for (const [wsId, list] of inMemoryFiles.entries()) {
        const target = list.find((f) => f.id === fileId);
        if (target) {
          // If directory, purge target and all descendant files matching prefix or parentId
          const updated = target.type === 'directory'
            ? list.filter((f) => f.id !== fileId && !f.path.startsWith(`${target.path}/`) && f.parentId !== fileId)
            : list.filter((f) => f.id !== fileId);
          inMemoryFiles.set(wsId, updated);
          return sendSuccess(res, { deleted: true, id: fileId }, 'File deleted successfully');
        }
      }
      throw new NotFoundError(`File with ID ${fileId} not found`);
    }

    const target = await FileModel.findById(fileId);
    if (!target) {
      throw new NotFoundError(`File with ID ${fileId} not found`);
    }

    // If directory, delete all descendants whose path starts with directory path
    if (target.type === 'directory') {
      await FileModel.deleteMany({
        workspaceId: target.workspaceId,
        path: new RegExp(`^${escapeRegExp(target.path)}/`),
      });
    }

    await FileModel.findByIdAndDelete(fileId);
    return sendSuccess(res, { deleted: true, id: fileId }, 'File deleted successfully');
  } catch (err) {
    return next(err);
  }
}

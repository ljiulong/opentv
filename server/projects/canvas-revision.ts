import { createHash } from 'node:crypto';
import type { CanvasDocument } from '../../shared/types.ts';
import { transientExecutionKeys } from '../workflows/node-status.ts';

export const CANVAS_REVISION_PATTERN = /^[a-f0-9]{64}$/;

function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeValue);
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) {
        out[key] = canonicalizeValue(v);
      }
    }
    return out;
  }
  return value;
}

export function computeCanvasRevision(
  canvas: Pick<CanvasDocument, 'id' | 'projectId' | 'name' | 'nodes' | 'edges' | 'groups' | 'consistencyLock'>,
): string {
  const payload = canonicalizeValue({
    id: canvas.id,
    projectId: canvas.projectId,
    name: canvas.name,
    nodes: canvas.nodes,
    edges: canvas.edges,
    ...(canvas.groups?.length && { groups: canvas.groups }),
    consistencyLock: canvas.consistencyLock ?? null,
  });
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

export function computeStructuralCanvasRevision(
  canvas: Pick<CanvasDocument, 'id' | 'projectId' | 'name' | 'nodes' | 'edges' | 'groups' | 'consistencyLock'>,
  options?: { ignoreLayout?: boolean },
): string {
  const ignoreLayout = options?.ignoreLayout !== false;
  return computeCanvasRevision({
    id: canvas.id,
    projectId: canvas.projectId,
    name: canvas.name,
    consistencyLock: canvas.consistencyLock,
    edges: canvas.edges,
    // Padding is layout. Canonicalization drops undefined values.
    groups: ignoreLayout ? canvas.groups?.map(group => ({ ...group, padding: undefined })) : canvas.groups,
    nodes: canvas.nodes.map((node) => {
      const cleanedData: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(node.data ?? {})) {
        if (!transientExecutionKeys.has(k)) cleanedData[k] = v;
      }
      if (!ignoreLayout) {
        return { ...node, data: cleanedData as CanvasDocument['nodes'][number]['data'] };
      }
      const rest: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(node)) {
        if (k !== 'position' && k !== 'width' && k !== 'height' && k !== 'data') rest[k] = v;
      }
      return {
        ...rest,
        id: node.id,
        type: node.type,
        position: { x: 0, y: 0 },
        data: cleanedData as CanvasDocument['nodes'][number]['data'],
      };
    }),
  });
}

export class CanvasRevisionConflictError extends Error {
  readonly code = 'CANVAS_REVISION_CONFLICT';
  readonly expectedRevision: string;
  readonly currentRevision: string;
  readonly turnLocked: boolean;

  constructor(expectedRevision: string, currentRevision: string, options?: { turnLocked?: boolean }) {
    const turnLocked = Boolean(options?.turnLocked);
    super(
      turnLocked
        ? `Canvas revision conflict: expected ${expectedRevision}, but current canvas revision is ${currentRevision}. The canvas changed outside this turn; writes are closed for this turn. Stop and ask the user to send a new message.`
        : `Canvas revision conflict: expected ${expectedRevision}, but current canvas revision is ${currentRevision}. Re-read the canvas before writing.`,
    );
    this.name = 'CanvasRevisionConflictError';
    this.expectedRevision = expectedRevision;
    this.currentRevision = currentRevision;
    this.turnLocked = turnLocked;
  }
}

export interface CanvasWriteOptions {
  expectedRevision?: string;
  preserveLipsyncConflicts?: boolean;
  /** Runs synchronously after canvas replacement, before updating project metadata. */
  onCanvasCommit?: () => void;
}

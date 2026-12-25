import { createHash } from 'node:crypto';
import type { CanvasDocument } from '../../shared/types.ts';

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
  canvas: Pick<CanvasDocument, 'id' | 'projectId' | 'name' | 'nodes' | 'edges' | 'consistencyLock'>,
): string {
  const payload = canonicalizeValue({
    id: canvas.id,
    projectId: canvas.projectId,
    name: canvas.name,
    nodes: canvas.nodes,
    edges: canvas.edges,
    consistencyLock: canvas.consistencyLock ?? null,
  });
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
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
}

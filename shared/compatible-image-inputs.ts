import { plannedImagePaths } from './canvas-inputs.ts';
import { canonicalizeVideoMode } from './model-capabilities.ts';
import { connectedImageAssets, normalizeImageMode } from './node-validation.ts';
import type { AssetRef, CanvasDocument, CanvasNode, StoryEntity } from './types.ts';

// With no graph, an empty node may still have upstream inputs. In a new
// graph, infer planned outputs from connected, unrendered images.
export function compatibleImageCount(
  node: Pick<CanvasNode, 'id' | 'type' | 'data'>, canvas?: Pick<CanvasDocument, 'nodes' | 'edges' | 'consistencyLock'>,
  planned?: ReadonlySet<string>, entities?: readonly StoryEntity[],
) {
  if (node.type !== 'image' && !(node.type === 'video' && canonicalizeVideoMode(node.data.mode) === 'reference-to-video')) return;
  const sources = new Set<string>();
  function add(ref: AssetRef) {
    if (ref.kind === 'image') sources.add(JSON.stringify([ref.sourceProjectId, ref.relativePath || ref.id]));
  }
  node.data.inputAssets?.forEach(add);
  if (!canvas) return sources.size || undefined;
  function addSource(source: CanvasNode, assets: AssetRef[]) {
    if (planned?.has(source.id) ?? (source.type === 'image' && !source.data.outputAssets?.length)) {
      for (const path of plannedImagePaths(source)) sources.add(path);
    } else assets.forEach(add);
  }
  for (const edge of canvas.edges) {
    if (edge.target !== node.id) continue;
    const source = canvas.nodes.find(item => item.id === edge.source);
    if (!source) continue;
    const assets = connectedImageAssets(source, node.type, edge.targetHandle?.trim());
    if (!assets) continue;
    addSource(source, assets);
  }
  const lock = canvas.consistencyLock;
  const mode = normalizeImageMode(node.data.mode, node.data.model);
  // Optional consistency references never stand in for a missing edit source.
  if (lock?.locked && entities && (node.type === 'video' || (mode !== 'upscale' && (sources.size || mode === 'text-to-image')))) {
    for (const id of lock.characterIds ?? []) {
      const entity = entities.find(item => item.id === id);
      if (entity?.refAssetPath) sources.add(JSON.stringify([undefined, entity.refAssetPath]));
      if (!entity?.refNodeId) continue;
      const refNode = canvas.nodes.find(item => item.id === entity.refNodeId);
      if (refNode?.type === 'image') addSource(refNode, refNode.data.outputAssets ?? []);
      else refNode?.data.outputAssets?.forEach(add);
    }
  }
  return sources.size;
}

import { useRef } from 'react';
import { Button } from 'open-design-ui/button';
import { maskByteLimit, maskDestination, maskPixelLimit } from '@shared/image-mask';
import { collectConsumedNodeMediaRefs, normalizeImageMode } from '@shared/node-validation';
import type { CanvasNode, ModelDescriptor } from '@shared/types';
import { api } from '@/api/client';
import { useAppStore } from '@/store/useAppStore';
import { useI18n } from '@/store/useI18n';
import { openMediaLightbox } from '@/utils/nodeVisuals';
import { activeVisualTake, unrestoredImageNumbers } from '@/utils/takeSpecs';
import { LazyStyle } from '../common/LazyStyle';
import imageMaskCss from './image-mask.css?inline';

async function validMask(file: File, first: HTMLImageElement | null) {
  if (!first?.naturalWidth || file.size >= maskByteLimit) return false;
  const bytes = await file.slice(0, 24).arrayBuffer();
  if (bytes.byteLength < 24 || new Uint8Array(bytes, 0, 8).join() !== '137,80,78,71,13,10,26,10') return false;
  const header = new DataView(bytes);
  const pixels = header.getUint32(16) * header.getUint32(20);
  if (pixels > maskPixelLimit || pixels !== first.naturalWidth * first.naturalHeight) return false;
  const bitmap = await createImageBitmap(file);
  try {
    const { width, height } = bitmap;
    if (width !== first.naturalWidth || height !== first.naturalHeight) return false;
    const ctx = new OffscreenCanvas(width, height).getContext('2d');
    if (!ctx) return false;
    ctx.drawImage(bitmap, 0, 0);
    const { data } = ctx.getImageData(0, 0, width, height);
    for (let i = 3; i < data.length; i += 4) if (!data[i]) return true;
    return false;
  } finally {
    bitmap.close();
  }
}

export function DockImageMask({ node, model, busy, setBusy }: {
  node: CanvasNode; model?: ModelDescriptor; busy: boolean; setBusy: (value: boolean) => void;
}) {
  const { imageMask: t, imageExpand: expandCopy } = useI18n();
  const projectId = useAppStore(s => s.activeProjectId);
  const canvas = useAppStore(s => s.getActiveCanvas());
  const entities = useAppStore(s => s.getActiveProject()?.entities);
  const provider = useAppStore(s => s.providers.find(p => p.id === node.data.providerId));
  const update = useAppStore(s => s.updateNode);
  const source = useRef<HTMLImageElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const mask = node.data.imageMask;
  const destination = normalizeImageMode(node.data.mode) === 'image-to-image' && node.data.model === model?.id
    ? maskDestination(provider, model) : undefined;
  const take = activeVisualTake(node.data);
  const outputs = take?.outputAssets ?? [];
  const reshaped = take?.originalMissing && (
    <p className="otv-muted" role="status">
      {outputs.length > 1
        ? expandCopy.unrestoredBatch(unrestoredImageNumbers(take, node.data.takeHistory))
        : expandCopy.unrestored}
    </p>
  );
  if (!projectId || !canvas || (!destination && !mask)) return reshaped || null;
  const images = collectConsumedNodeMediaRefs(canvas, node, { entities, editImagesOnly: true });
  const first = images[0];
  const stale = mask && (!destination || mask.route !== destination.route || mask.imageCount !== images.length ||
    mask.source !== first?.relativePath || mask.sourceProjectId !== first?.sourceProjectId);
  const preview = mask && api.getAssetFileUrl(projectId, { relativePath: mask.relativePath });
  const upload = async (file: File) => {
    if (!destination || !first || busy) return;
    const state = useAppStore.getState();
    setBusy(true);
    try {
      let valid: boolean;
      try {
        valid = await validMask(file, source.current);
      } catch {
        return state.pushToast(t.invalid, 'error');
      }
      if (!valid) return state.pushToast(t.invalid + ' ' + t.hint, 'error');
      const asset = await state.uploadAsset(projectId, file, { category: 'image' });
      const current = useAppStore.getState();
      if (current.activeProjectId !== projectId || current.activeCanvasId !== canvas.id ||
          !current.getActiveCanvas()?.nodes.some(n => n.id === node.id)) return;
      update(node.id, { imageMask: {
        relativePath: asset.relativePath, source: first.relativePath, sourceProjectId: first.sourceProjectId,
        imageCount: images.length, route: destination.route,
      } }, true, true);
    } catch {
      state.pushToast('Upload failed', 'error');
    } finally {
      setBusy(false);
    }
  };

  return <div className="otv-image-mask">
    <LazyStyle id="image-mask" css={imageMaskCss} />
    {destination && first && <>
      <img ref={source} src={api.getAssetFileUrl(projectId, first)} alt={t.first} />
      <span>{t.first}</span>
    </>}
    {destination && <>
      <input hidden type="file" ref={fileInput} accept="image/png,.png" onChange={event => {
        const file = event.target.files?.[0];
        event.target.value = '';
        if (file) void upload(file);
      }} />
      <Button type="button" variant="outline" size="xs" disabled={!first || busy} loading={busy} title={t.hint}
        onClick={() => fileInput.current?.click()}>{t.upload}</Button>
    </>}
    {mask && <>
      {destination && preview && <Button type="button" size="xs" variant="plain" aria-label={t.preview}
        onClick={() => openMediaLightbox({ kind: 'image', url: preview, title: t.preview })}>
        <img src={preview} alt={t.preview} />
      </Button>}
      <Button type="button" variant="plain" size="xs" disabled={busy}
        onClick={() => update(node.id, { imageMask: undefined }, true, true)}>{t.clear}</Button>
    </>}
    <span className="otv-mask-summary">{stale || !destination ? t.changed : <>
      <bdi>{destination.name} · {destination.host}</bdi>
      <span>{first ? t.summary(images.length - 1, mask ? 1 : 0) : t.missing}</span>
    </>}</span>
    {reshaped}
  </div>;
}

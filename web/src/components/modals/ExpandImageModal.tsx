import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import RiCloseLine from 'open-design-ui/icons/close-line';
import RiExpandDiagonalLine from 'open-design-ui/icons/expand-diagonal-line';
import { Button } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import { computeNonOverlappingPosition } from '@shared/canvas-graph';
import { dragFrame, fitRatio, planExpansion, type Edge, type Rect } from '@shared/image-expand';
import { maskDestination } from '@shared/image-mask';
import { getAllowedResolutions } from '@shared/model-capabilities';
import { collectConsumedNodeMediaRefs } from '@shared/node-validation';
import type { AspectRatio, CanvasNode, CanvasNodeData } from '@shared/types';
import { readAsset } from '@/api/read-asset';
import { isModelReadyForCurrentAccount, modelSupportsMode, resolveNodeModeSwitchPatch } from '@/components/canvas/nodeModeSelection';
import { focusCanvasNode } from '@/components/drawers/NodeListDrawer';
import { useAppStore } from '@/store/useAppStore';
import { useI18n } from '@/store/useI18n';
import { expandData, expandMask, expandRatios, expandResolution, namedRatios, padPicture } from '@/utils/expandImage';
import { LazyStyle } from '../common/LazyStyle';
import { SelectDropdown } from '../common/SelectDropdown';
import { ModalDialog, ModalTitle } from './ModalDialog';
import expandCss from './expand-image.css?inline';

const mode = 'image-to-image';
const handles: Edge[][] = [
  ['top', 'left'], ['top'], ['top', 'right'], ['right'], ['bottom', 'right'], ['bottom'], ['bottom', 'left'], ['left'],
];
const arrows: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
};
const keyOf = (item: { providerId?: string; id: string }) => JSON.stringify([item.providerId, item.id]);
const percent = (part: number, whole: number) => `${(part / whole) * 100}%`;

function viewStyle({ width, height }: Rect): CSSProperties {
  return { aspectRatio: `${width} / ${height}`, ['--expand-ratio' as string]: width / height };
}

function viewAround(frame: Rect): Rect {
  const margin = Math.max(frame.width, frame.height) * 0.14;
  return { x: frame.x - margin, y: frame.y - margin, width: frame.width + margin * 2, height: frame.height + margin * 2 };
}

function useOriginal(node: CanvasNode | undefined, projectId: string | null) {
  const asset = node?.data.outputAssets?.[0];
  const [original, setOriginal] = useState<{ bitmap: ImageBitmap; url: string }>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!asset || !projectId) return;
    let bitmap: ImageBitmap | undefined;
    let url = '';
    let closed = false;
    const load = async () => {
      const blob = await readAsset(projectId, asset);
      const decoded = await createImageBitmap(blob);
      if (closed) return decoded.close();
      bitmap = decoded;
      url = URL.createObjectURL(blob);
      setOriginal({ bitmap, url });
    };
    load().catch(() => { if (!closed) setFailed(true); });
    return () => {
      closed = true;
      bitmap?.close();
      URL.revokeObjectURL(url);
    };
  }, [asset, projectId]);
  return { original, failed };
}

export function ExpandImageModal({ nodeId }: { nodeId: string }) {
  const t = useI18n();
  const copy = t.imageExpand;
  const closeModal = useAppStore(s => s.closeModal);
  const models = useAppStore(s => s.models);
  const providers = useAppStore(s => s.providers);
  const accountStatus = useAppStore(s => s.accountStatus);
  const defaultModels = useAppStore(s => s.userSettings.defaultModels);
  // The source stays the one that was opened, even if a run replaces it or another canvas opens meanwhile.
  const [{ node, projectId, canvasId }] = useState(() => {
    const state = useAppStore.getState();
    return { node: state.getActiveCanvas()?.nodes.find(n => n.id === nodeId),
      projectId: state.activeProjectId, canvasId: state.activeCanvasId };
  });
  const { original, failed } = useOriginal(node, projectId);
  const picture = original?.bitmap;

  const choices = useMemo(() => models.filter(m => m.modality === 'image' && modelSupportsMode(m, 'image', mode) &&
    providers.some(p => p.id === m.providerId && p.enabled) &&
    isModelReadyForCurrentAccount(m, providers, accountStatus)), [models, providers, accountStatus]);
  const [initialModel] = useState(() => {
    if (!node) return '';
    const patch = resolveNodeModeSwitchPatch({ nodeType: 'image', nodeData: node.data, modeId: mode, models, providers,
      accountStatus, defaultModels });
    return keyOf({ id: patch.model ?? node.data.model ?? '', providerId: patch.providerId ?? node.data.providerId });
  });
  const [modelKey, setModelKey] = useState(initialModel);
  const model = choices.find(m => keyOf(m) === modelKey) ?? choices[0];
  const provider = providers.find(p => p.id === model?.providerId);

  const [dragged, setFrame] = useState<Rect>();
  const [view, setView] = useState<Rect>();
  const [ratio, setRatio] = useState<string>();
  const [pickedResolution, setResolution] = useState<string>();
  const [count, setCount] = useState(1);
  const [prompt, setPrompt] = useState('');
  const [busy, setBusy] = useState(false);
  const stage = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; frame: Rect; scale: number; edges: Edge[] }>(undefined);

  const whole = picture && { x: 0, y: 0, width: picture.width, height: picture.height };
  const frame = dragged ?? whole;
  const shown = view ?? (whole && viewAround(whole));
  const ratios = model ? expandRatios(model, provider, pickedResolution) : [];
  const plan = picture && frame && planExpansion(picture, frame, ratios);
  const tiers = model && plan ? getAllowedResolutions('image', model, plan.aspectRatio, mode) : [];
  const resolution = pickedResolution && tiers.includes(pickedResolution) ? pickedResolution
    : model && plan && expandResolution(model, plan);
  const size = plan && (plan.crop ?? plan.canvas);
  const grown = !!frame && !!whole && (frame.width - whole.width >= 1 || frame.height - whole.height >= 1);

  const show = (next: Rect | undefined, name?: string) => {
    setFrame(next);
    setView(next && viewAround(next));
    setRatio(name);
  };
  const startDrag = (event: PointerEvent<HTMLButtonElement>, edges: Edge[]) => {
    const box = stage.current?.getBoundingClientRect();
    if (!box || !frame || !shown || busy || event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { x: event.clientX, y: event.clientY, frame, edges,
      scale: Math.min(box.width / shown.width, box.height / shown.height) };
    setView(shown);
  };
  const moveDrag = (event: PointerEvent) => {
    const start = drag.current;
    if (!start || !picture) return;
    setFrame(dragFrame(start.frame, picture, start.edges,
      (event.clientX - start.x) / start.scale, (event.clientY - start.y) / start.scale));
    setRatio(undefined);
  };
  const endDrag = () => {
    if (!drag.current) return;
    drag.current = undefined;
    if (frame) setView(viewAround(frame));
  };
  const nudge = (event: KeyboardEvent, edges: Edge[]) => {
    const arrow = arrows[event.key];
    if (!arrow || !frame || !picture || busy) return;
    event.preventDefault();
    const step = Math.max(picture.width, picture.height) * (event.shiftKey ? 0.1 : 0.02);
    show(dragFrame(frame, picture, edges, arrow[0] * step, arrow[1] * step));
  };

  const submit = async () => {
    const state = useAppStore.getState();
    const moved = () => {
      const { activeProjectId, activeCanvasId } = useAppStore.getState();
      return activeProjectId !== projectId || activeCanvasId !== canvasId;
    };
    if (moved()) return closeModal();
    const canvas = state.getActiveCanvas();
    if (!picture || !plan || !model || !node || !projectId || !canvas || !grown) return;
    setBusy(true);
    try {
      const name = (node.data.outputAssets?.[0]?.name ?? 'image').replace(/\.\w+$/, '');
      const padded = await state.uploadAsset(projectId, await padPicture(picture, plan, `${name}-expand.png`), { category: 'image' });
      const destination = maskDestination(provider, model);
      const data: Partial<CanvasNodeData> = {
        label: `${node.data.label} · ${copy.suffix}`,
        mode, model: model.id, providerId: model.providerId,
        aspectRatio: plan.aspectRatio as AspectRatio, resolution, batchCount: count,
        prompt: [copy.instruction, prompt.trim()].filter(Boolean).join('\n\n'),
        inputAssets: [padded],
        imageExpand: expandData(padded.relativePath, plan),
      };
      if (destination) {
        // Locked character sheets join the request, so count what this node will really send.
        const draft: CanvasNode = { id: 'expand-draft', type: 'image', position: node.position,
          data: { ...node.data, ...data, nodeType: 'image', outputAssets: undefined } };
        const images = collectConsumedNodeMediaRefs(canvas, draft, {
          entities: state.getActiveProject()?.entities, editImagesOnly: true });
        const mask = await state.uploadAsset(projectId, await expandMask(plan, `${name}-expand-mask.png`), { category: 'image' });
        data.imageMask = { relativePath: mask.relativePath, source: padded.relativePath, imageCount: images.length,
          route: destination.route };
      }
      const current = useAppStore.getState();
      if (moved()) return closeModal();
      const nodes = current.getActiveCanvas()?.nodes ?? [];
      const beside = nodes.find(n => n.id === nodeId)?.position ?? node.position;
      const added = current.addNode('image', { data, position: computeNonOverlappingPosition(
        nodes, { x: beside.x + 1, y: beside.y }, 'image', {}, data.aspectRatio) });
      current.closeModal();
      if (added) {
        requestAnimationFrame(() => focusCanvasNode(added.id));
        void current.runNode(added.id);
      }
    } catch {
      state.pushToast(copy.failed, 'error');
    } finally {
      setBusy(false);
    }
  };

  const place = (rect: Rect) => shown && {
    left: percent(rect.x - shown.x, shown.width), top: percent(rect.y - shown.y, shown.height),
    width: percent(rect.width, shown.width), height: percent(rect.height, shown.height),
  };

  return (
    <ModalDialog onDismiss={closeModal} busy={busy} className="otv-modal otv-expand" testId="expand-image-modal">
      <LazyStyle id="expand-image" css={expandCss} />
      <div className="otv-modal-header">
        <ModalTitle className="otv-modal-title">{copy.action}</ModalTitle>
        <IconButton type="button" variant="ghost" size="xs" aria-label={t.app.close} disabled={busy}
          icon={<RiCloseLine size={16} aria-hidden="true" />} onClick={closeModal} />
      </div>
      <div className="otv-modal-body otv-expand-body">
        <div className="otv-expand-main">
          <div className="otv-expand-stage" role="group" aria-label={copy.stage}>
            {failed && <p role="alert">{copy.failed}</p>}
            {original && frame && whole && shown && (
              <div ref={stage} className="otv-expand-view" style={viewStyle(shown)}>
                <div className="otv-expand-frame" style={place(frame)} data-testid="expand-frame">
                  {handles.map(edges => (
                    <Button key={edges.join('-')} type="button" variant="plain" className="otv-expand-handle" data-edge={edges.join('-')}
                      aria-label={copy.edge(edges.map(edge => copy.edges[edge]).join(' '))} disabled={busy}
                      onPointerDown={event => startDrag(event, edges)} onPointerMove={moveDrag}
                      onPointerUp={endDrag} onPointerCancel={endDrag} onKeyDown={event => nudge(event, edges)} />
                  ))}
                </div>
                <img src={original.url} alt="" draggable={false} style={place(whole)} />
              </div>
            )}
          </div>
          <p className="otv-muted otv-expand-hint">{copy.hint}</p>
        </div>
        <div className="otv-expand-options">
          <div className="otv-form-stack">
            <span className="otv-expand-label">{copy.ratio}</span>
            <div className="otv-expand-ratios" role="group" aria-label={copy.ratio}>
              <Button type="button" size="xs" variant={grown && !ratio ? 'secondary' : 'outline'} disabled={busy || !whole}
                aria-pressed={!ratio} onClick={() => setRatio(undefined)}>{copy.free}</Button>
              {namedRatios(ratios).map(({ aspectRatio, value }) => (
                <Button key={aspectRatio} type="button" size="xs" variant={ratio === aspectRatio ? 'secondary' : 'outline'}
                  disabled={busy || !whole} aria-pressed={ratio === aspectRatio}
                  onClick={() => whole && show(fitRatio(whole, value), aspectRatio)}>{aspectRatio}</Button>
              ))}
            </div>
          </div>
          <div className="otv-form-stack">
            <label className="otv-expand-label" htmlFor="expand-prompt">{copy.prompt}</label>
            <textarea id="expand-prompt" className="otv-textarea" rows={3} value={prompt} disabled={busy}
              placeholder={copy.promptHint} onChange={event => setPrompt(event.target.value)} />
          </div>
          <div className="otv-form-stack">
            <span className="otv-expand-label">{copy.model}</span>
            {model ? <SelectDropdown value={keyOf(model)} ariaLabel={copy.model} testId="expand-model" disabled={busy}
              options={choices.map(m => ({ value: keyOf(m), label: m.displayName }))}
              onValueChange={value => { setModelKey(value); setResolution(undefined); setRatio(undefined); }} />
              : <p className="otv-muted" role="status">{copy.noModel}</p>}
          </div>
          <div className="otv-expand-pair">
            {!!tiers.length && resolution && <div className="otv-form-stack">
              <span className="otv-expand-label">{copy.resolution}</span>
              <SelectDropdown value={resolution} ariaLabel={copy.resolution} testId="expand-resolution" disabled={busy}
                options={tiers.map(value => ({ value, label: value }))} onValueChange={setResolution} />
            </div>}
            <div className="otv-form-stack">
              <span className="otv-expand-label">{copy.count}</span>
              <SelectDropdown value={String(count)} ariaLabel={copy.count} testId="expand-count" disabled={busy}
                options={['1', '2', '3', '4'].map(value => ({ value, label: value }))}
                onValueChange={value => setCount(Number(value))} />
            </div>
          </div>
        </div>
      </div>
      <div className="otv-modal-footer">
        {size && <span className="otv-muted otv-expand-size" data-testid="expand-size">{size.width} × {size.height}</span>}
        <Button type="button" variant="secondary" size="sm" disabled={busy || !grown} onClick={() => show(undefined)}>{copy.reset}</Button>
        <Button type="button" variant="primary" size="sm" loading={busy} disabled={busy || !grown || !model}
          icon={<RiExpandDiagonalLine size={14} aria-hidden="true" />} data-testid="expand-run"
          onClick={() => void submit()}>{copy.run}</Button>
      </div>
    </ModalDialog>
  );
}

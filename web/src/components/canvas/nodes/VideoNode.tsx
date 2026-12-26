import { useInlineVideo } from '@/components/common/InlineVideo';
import { MediaThumbnail } from '@/components/common/MediaThumbnail';
import React, { useCallback, useLayoutEffect, useState } from 'react';
import type { NodeProps } from '@xyflow/react';
import RiArrowRightSLine from 'open-design-ui/icons/arrow-right-s-line';
import RiPauseLine from 'open-design-ui/icons/pause-line';
import RiPlayFill from 'open-design-ui/icons/play-fill';
import RiPlayLine from 'open-design-ui/icons/play-line';
import RiVolumeMuteLine from 'open-design-ui/icons/volume-mute-line';
import RiVolumeUpLine from 'open-design-ui/icons/volume-up-line';
import { Button } from 'open-design-ui/button';
import { Slider } from 'open-design-ui/slider';
import { compatibleVideoModel } from '@shared/media-model';
import { resolveCanvasVideoMode } from '@shared/node-validation';
import { isVideoEditOrder, outstandingVideoOrder, videoOrderInputsChanged } from '@shared/video-order-inputs';
import type { CanvasNodeData } from '@shared/types';
import { useMediaScrubber } from '@/components/common/useMediaScrubber';
import { GenerationModeIcon } from '../GenerationModeIcon';
import {
  buildModeSwitchAutoModelToast,
  countNodeMediaInputs,
  findCurrentModelForNode,
  resolveNodeModeSwitchPatch,
} from '@/components/canvas/nodeModeSelection';
import { pendingOrderNotice, videoOrders } from '@/i18n/video-orders';
import { canvasKey, useAppStore } from '@/store/useAppStore';
import { formatMediaTime } from '@/utils/mediaPlayback';
import {
  formatShortModelName,
  getEmptyMediaNodeLayout,
  openMediaLightbox,
  resolveMediaStageLayout,
} from '@/utils/nodeVisuals';
import { useMediaPreviewUrl } from './RecoverableMedia';
import { NodeFrame } from './NodeFrame';
import { activeVisualTake, measuredSpecs, outputDuration } from '@/utils/takeSpecs';

interface VideoTransportHudProps {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  videoUrl: string;
  ensurePlayer: () => void;
  duration: number;
  muted: boolean;
  isZh: boolean;
  onTogglePlay: (e: React.MouseEvent) => void;
  onToggleMute: (e: React.MouseEvent) => void;
}

const VideoTransportHud: React.FC<VideoTransportHudProps> = ({
  videoRef,
  videoUrl,
  ensurePlayer,
  duration,
  muted,
  isZh,
  onTogglePlay,
  onToggleMute,
}) => {
  const { playing, currentTime, scrubberStep, onSeekPreview, onSeekCommit, onSeekEnd } =
    useMediaScrubber({
      mediaRef: videoRef,
      mediaKey: videoUrl,
      duration,
    });
  const maxDuration = duration > 0 ? duration : 1;

  return (
    <div className="otv-video-hud nodrag" onClick={(e) => e.stopPropagation()}>
      <Button
        type="button"
        variant="plain"
        className="otv-video-hud-btn"
        onClick={onTogglePlay}
        aria-label={playing ? (isZh ? '暂停' : 'Pause') : (isZh ? '播放' : 'Play')}
      >
        {playing ? <RiPauseLine size={12} aria-hidden="true" /> : <RiPlayLine size={12} aria-hidden="true" />}
      </Button>
      <span className="otv-video-hud-time">{formatMediaTime(currentTime, duration)}</span>
      <Slider
        label="Seek video"
        className="otv-video-hud-scrubber"
        min={0}
        max={maxDuration}
        step={scrubberStep}
        value={Math.min(currentTime, maxDuration)}
        onPreview={value => { ensurePlayer(); onSeekPreview(value); }}
        onCommit={value => { ensurePlayer(); onSeekCommit(value); }}
        onTrack={onSeekEnd}
      />
      <span className="otv-video-hud-time">{formatMediaTime(duration, duration)}</span>
      <Button
        type="button"
        variant="plain"
        className="otv-video-hud-btn"
        onClick={onToggleMute}
        aria-label={muted ? (isZh ? '取消静音' : 'Unmute') : (isZh ? '静音' : 'Mute')}
      >
        {muted ? <RiVolumeMuteLine size={12} aria-hidden="true" /> : <RiVolumeUpLine size={12} aria-hidden="true" />}
      </Button>
    </div>
  );
};

export const VideoNode: React.FC<NodeProps> = ({ id, data, selected }) => {
  const nodeData = data as CanvasNodeData;
  const locale = useAppStore((s) => s.locale);
  const activeProjectId = useAppStore((s) => s.activeProjectId);
  const models = useAppStore((s) => s.models);
  const providers = useAppStore((s) => s.providers);
  const accountStatus = useAppStore((s) => s.accountStatus);
  const defaultModels = useAppStore((s) => s.userSettings.defaultModels);
  const updateNode = useAppStore((s) => s.updateNode);
  const selectNode = useAppStore((s) => s.selectNode);
  const pushToast = useAppStore((s) => s.pushToast);
  const isZh = locale === 'zh-CN';

  const order = useAppStore(s => s.getActiveProject()?.videoOrders?.findLast(o =>
    o.canvasId === s.activeCanvasId && o.nodeId === id && !('multiOutput' in o) && (o.waitTimedOut || isVideoEditOrder(o)) &&
    (o.status === 'pending' || o.status === 'succeeded')));
  // An unconfirmed order for other settings: nothing was submitted for the current ones.
  const switchedOrder = useAppStore(s => {
    const project = s.getActiveProject();
    if (!project || !s.activeCanvasId) return undefined;
    const open = outstandingVideoOrder(project, s.activeCanvasId, id);
    if (open?.status !== 'pending' || 'multiOutput' in open) return undefined;
    const canvas = s.canvases[canvasKey(project.id, s.activeCanvasId)];
    const node = canvas?.nodes.find(n => n.id === id);
    return node && videoOrderInputsChanged(open, project, canvas, node, s.models) ? open : undefined;
  });
  const recoverVideoOrder = useAppStore(s => s.recoverVideoOrder);
  const runNode = useAppStore(s => s.runNode);
  const canvas = useAppStore(s =>
    s.activeProjectId && s.activeCanvasId
      ? s.canvases[canvasKey(s.activeProjectId, s.activeCanvasId)]
      : undefined,
  );
  const completeCatalog = useAppStore(s =>
    s.modelsStatus === 'ready' &&
    s.modelsLoaded &&
    !s.modelWarnings.some(w => !w.modality || w.modality === 'video'),
  );
  const [checking, setChecking] = useState(false);
  const copy = videoOrders[locale];
  const editOrder = isVideoEditOrder(switchedOrder);
  const take = activeVisualTake(nodeData);
  const output = nodeData.outputAssets?.[0];
  const { url: videoUrl, retryPreview } = useMediaPreviewUrl(activeProjectId, id, nodeData);
  const { videoRef, mounted, togglePlay, ensurePlayer } = useInlineVideo(videoUrl);
  const fileDuration = outputDuration(nodeData) ?? 0;

  const [muted, setMuted] = useState(false);
  const [duration, setDuration] = useState(fileDuration);
  const [naturalDims, setNaturalDims] = useState<{ url: string; width: number; height: number } | null>(null);

  const eyebrowRight =
    output?.width && output?.height
      ? `${output.width} × ${output.height}`
      : duration > 0
        ? formatMediaTime(duration, duration)
        : undefined;

  const syncNaturalDimensions = useCallback((el: HTMLVideoElement | null, url: string) => {
    if (!el || !url) return;
    const width = el.videoWidth;
    const height = el.videoHeight;
    if (width > 0 && height > 0) {
      setNaturalDims((prev) =>
        prev && prev.url === url && prev.width === width && prev.height === height
          ? prev
          : { url, width, height },
      );
    }
  }, []);

  useLayoutEffect(() => {
    setDuration(fileDuration);
    const el = videoRef.current;
    if (el && videoUrl && el.readyState >= 1) {
      syncNaturalDimensions(el, videoUrl);
      if (Number.isFinite(el.duration) && el.duration > 0) setDuration(el.duration);
    }
  }, [videoUrl, fileDuration, syncNaturalDimensions, videoRef]);

  const onLoadedMetadata = (e: React.SyntheticEvent<HTMLVideoElement>) => {
    syncNaturalDimensions(e.currentTarget, videoUrl);
    const d = e.currentTarget.duration;
    if (Number.isFinite(d) && d > 0) setDuration(d);
  };

  const activeNatural = naturalDims?.url === videoUrl ? naturalDims : null;
  const { width, cssAspect, mediaWidth, mediaHeight } = videoUrl
    ? resolveMediaStageLayout({
        aspectRatio: take?.aspectRatio ?? nodeData.aspectRatio,
        asset: output,
        natural: activeNatural,
      })
    : getEmptyMediaNodeLayout('video');
  const previewSubtitle = [
    formatShortModelName(take?.modelId, models),
    measuredSpecs('video', isZh, mediaWidth, mediaHeight, duration),
    take && [isZh ? '提交规格' : 'Submitted', take.resolution?.toUpperCase(),
      take.durationSec ? take.durationSec + 's' : undefined].filter(Boolean).join(' · '),
  ]
    .filter(Boolean)
    .join(' · ');

  const toggleMute = (e: React.MouseEvent) => {
    e.stopPropagation();
    setMuted(value => !value);
  };

  const preview = () => {
    videoRef.current?.pause();
    openMediaLightbox({ kind: 'video', url: videoUrl, title: nodeData.label, subtitle: previewSubtitle });
  };

  const applyQuickMode = (
    mode: 'image-to-video' | 'first-last-frame' | 'reference-to-video',
  ) => {
    const previousModel = findCurrentModelForNode('video', nodeData, models);
    const patch = resolveNodeModeSwitchPatch({
      nodeType: 'video',
      nodeData,
      modeId: mode,
      models,
      providers,
      accountStatus,
      defaultModels,
    });
    updateNode(id, patch);
    const autoSwitchToast = buildModeSwitchAutoModelToast({
      nodeType: 'video',
      modeId: patch.mode ?? mode,
      previousModelId: nodeData.model,
      previousModel,
      nextModelId: patch.model,
      nextProviderId: patch.providerId,
      models,
      isZh,
    });
    if (autoSwitchToast) {
      pushToast(autoSwitchToast, 'info');
    }
    selectNode(id);
  };

  const quickTryItems: Array<{
    mode: 'image-to-video' | 'first-last-frame' | 'reference-to-video';
    label: string;
  }> = [
    {
      mode: 'first-last-frame',
      label: isZh ? '首尾帧生成视频' : 'First & Last Frame',
    },
    {
      mode: 'image-to-video',
      label: isZh ? '首帧生成视频' : 'First Frame to Video',
    },
    {
      mode: 'reference-to-video',
      label: isZh ? '参考图生视频' : 'Reference to Video',
    },
  ];
  const currentNode = canvas?.nodes.find((n) => n.id === id) ?? {
    id,
    type: 'video' as const,
    position: { x: 0, y: 0 },
    data: nodeData,
  };
  const videoMediaInputs = countNodeMediaInputs(canvas, currentNode);
  const resolvedVideoModel = compatibleVideoModel(models, nodeData.model, nodeData.providerId);
  const activeVideoMode = resolveCanvasVideoMode(
    canvas,
    currentNode,
    videoMediaInputs.imageCount > 0,
    resolvedVideoModel,
    videoMediaInputs.videoCount > 0,
    completeCatalog ? models : undefined,
  );

  return (
    <NodeFrame
      id={id}
      nodeType="video"
      retryPreview={retryPreview}
      data={nodeData}
      selected={selected}
      onPreview={videoUrl ? preview : undefined}
      mediaFrameless
      widthOverride={width}
      eyebrowRight={eyebrowRight}
      layoutSignature={`${width}:${cssAspect}`}
    >
      {switchedOrder && nodeData.status !== 'running' && nodeData.status !== 'queued' ? (
        <div role="status" className="nodrag" data-testid="video-order-switched"
          style={{ padding: 'var(--od-space-12)', overflowWrap: 'anywhere', fontSize: 'var(--od-text-sm)' }}>
          <div>{(editOrder ? copy.switchedEdit : copy.switchedPending)(switchedOrder.taskId)}</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--od-space-8)', marginTop: 'var(--od-space-8)' }}>
            <Button type="button" size="sm" variant="secondary" disabled={checking}
              data-testid="check-original-video-order"
              onClick={async e => {
                e.stopPropagation();
                setChecking(true);
                try { await recoverVideoOrder(switchedOrder.id); } finally { setChecking(false); }
              }}>
              {copy.checkOriginal}
            </Button>
            <Button type="button" size="sm" variant="ghost" disabled={checking}
              data-testid="confirm-new-video-order"
              onClick={async e => {
                e.stopPropagation();
                setChecking(true);
                try { await runNode(id, undefined, switchedOrder.id); } finally { setChecking(false); }
              }}>
              {editOrder ? copy.newEdit : copy.confirmNewOnce}
            </Button>
          </div>
        </div>
      ) : order && nodeData.status !== 'running' && (
        <div role="status" className="nodrag" style={{ padding: 'var(--od-space-12)', overflowWrap: 'anywhere', fontSize: 'var(--od-text-sm)' }}>
          <div>{order.status === 'pending' ? pendingOrderNotice(copy, order.waitTimedOut) : copy.ready}</div>
          <div className="otv-muted">{order.taskId}</div>
          {order.supersededBy && <div className="otv-muted">{copy.superseded}</div>}
          <Button type="button" size="sm" variant="secondary" disabled={checking}
            data-testid="check-video-task"
            onClick={async e => {
              e.stopPropagation();
              setChecking(true);
              try { await recoverVideoOrder(order.id); } finally { setChecking(false); }
            }}>
            {order.status === 'pending' ? copy.query : copy.recover}
          </Button>
        </div>
      )}
      {videoUrl ? (
        <div
          className="otv-media-stage otv-video-stage"
          style={{ aspectRatio: cssAspect }}
          onDoubleClick={(e) => {
            e.stopPropagation();
            preview();
          }}
        >
          {mounted ? (
            <video
              key={videoUrl}
              ref={videoRef}
              src={videoUrl}
              muted={muted}
              playsInline
              loop
              onLoadedMetadata={onLoadedMetadata}
              onClick={togglePlay}
            />
          ) : (
            // RecoverableMedia starts its timeout when this node mounts.
            <MediaThumbnail src={videoUrl} kind="video" loading="eager" onLoadedMetadata={onLoadedMetadata} onClick={togglePlay} />
          )}

          {/* LibTV-style overlaid minimal transport bar */}
          <VideoTransportHud
            videoRef={videoRef}
            videoUrl={mounted ? videoUrl : ''}
            ensurePlayer={ensurePlayer}
            duration={duration}
            muted={muted}
            isZh={isZh}
            onTogglePlay={togglePlay}
            onToggleMute={toggleMute}
          />
        </div>
      ) : (
        <div className="otv-media-empty otv-media-empty-rich" style={{ aspectRatio: cssAspect }}>
          <div className="otv-empty-stage-center">
            <span className="otv-empty-stage-glyph" aria-hidden="true">
              <RiPlayFill size={46} />
            </span>
          </div>

          <div className="otv-empty-try-section nodrag">
            <span className="otv-empty-try-kicker">{isZh ? '尝试：' : 'Try:'}</span>
            <div className="otv-empty-try-list">
              {quickTryItems.map((item) => (
                <Button
                  key={item.mode}
                  type="button"
                  variant="plain"
                  size="xs"
                  className="otv-empty-try-row"
                  data-active={activeVideoMode === item.mode ? 'true' : 'false'}
                  onClick={(e) => {
                    e.stopPropagation();
                    applyQuickMode(item.mode);
                  }}
                >
                  <GenerationModeIcon mode={item.mode} />
                  <span className="otv-empty-try-label">{item.label}</span>
                  <RiArrowRightSLine size={12} className="otv-empty-try-arrow" aria-hidden="true" />
                </Button>
              ))}
            </div>
          </div>
        </div>
      )}
    </NodeFrame>
  );
};

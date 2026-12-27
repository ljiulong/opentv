import { useMediaRetry } from '../MediaRetryActions';
import { failureGuide, localizeWorkflowSummary, warningCount } from '@/i18n/workflow-failure';
import { editRecoveryId } from '../editRecovery';
import { LoginButton } from '../../common/LoginButton';
import { mediaLimitMessage, sanitizeUserErrorMessage } from '@shared/media-limit';
import { displayNodeLabel } from '@/utils/nodeVisuals';
import { animateSpinner } from '@/utils/animateSpinner';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Handle, Position, useStore, useUpdateNodeInternals } from '@xyflow/react';
import RiArrowRightUpLine from 'open-design-ui/icons/arrow-right-up-line';
import RiErrorWarningLine from 'open-design-ui/icons/error-warning-line';
import RiKey2Line from 'open-design-ui/icons/key-2-line';
import RiLoader4Line from 'open-design-ui/icons/loader-4-line';
import RiLoginBoxLine from 'open-design-ui/icons/login-box-line';
import RiTimeLine from 'open-design-ui/icons/time-line';
import { Button } from 'open-design-ui/button';
import { cn } from 'open-design-ui/cn';
import {
  canNodesConnect,
  canvasPortMode,
  getNodeInputPorts,
  getNodeOutputPorts,
} from '@shared/canvas-ports';
import { validateCanvasNodeMediaHealth } from '@shared/node-validation';
import { isOpenDesignVideoDownloadError } from '@shared/video-download-error';
import type { CanvasNodeData, NodeType } from '@shared/types';
import { localMediaMessage } from '@/i18n/local-media';
import { membership } from '@/i18n/membership';
import { isPaidMultimodalPlan, nodeErrorHookId } from '@/utils/monetization';
import { planLabel, useAppStore } from '@/store/useAppStore';
import { useI18n } from '@/store/useI18n';
import { imagineArtFailure, formatUserError, isContentSafetyError } from '@/utils/errorDisplay';
import { AttributedOutboundLink } from '../../common/AttributedOutboundLink';
import { createTrackingEntryId, trackUiClick } from '@/tracking/tracert';
import { useElementViewed } from '@/tracking/useElementViewed';
import { NodeGenerationOverlay } from '../../common/LoadingStates';
import { focusCanvasNode, getNodeTypeIcon } from '../../drawers/NodeListDrawer';
import { useCanvasInteraction } from '../CanvasInteractionContext';
import { useNodeRunAvailability } from '../useMissingAccountModel';
import { NodeBalanceCost } from '../NodeBalanceCost';
import { NodeActions } from './NodeActions';
import { RecoverableMedia } from './RecoverableMedia';

interface NodeFrameProps {
  id: string;
  nodeType: NodeType;
  data: CanvasNodeData;
  selected?: boolean;
  wide?: boolean;
  mediaFrameless?: boolean;
  widthOverride?: number;
  layoutSignature?: string;
  eyebrowRight?: string;
  onPreview?: () => void;
  onExpand?: () => void;
  retryPreview?: () => void;
  children: React.ReactNode;
}

export const NodeFrame: React.FC<NodeFrameProps> = ({
  id,
  nodeType,
  data,
  selected,
  wide,
  mediaFrameless = false,
  widthOverride,
  layoutSignature,
  eyebrowRight,
  onPreview,
  onExpand,
  retryPreview,
  children,
}) => {
  const displayLabel = displayNodeLabel(data);
  const errorNumber = useAppStore(s => s.workflowErrors?.numbers.get(id));
  const locale = useAppStore((s) => s.locale);
  const activeProjectId = useAppStore((s) => s.activeProjectId);
  const activeCanvas = useAppStore((s) =>
    s.activeProjectId && s.activeCanvasId
      ? s.canvases[`${s.activeProjectId}:${s.activeCanvasId}`]
      : undefined,
  );
  const activeEntities = useAppStore((s) =>
    s.activeProjectId
      ? s.projects.find((p) => p.id === s.activeProjectId)?.entities
      : undefined,
  );
  const canvasMediaHealth = useAppStore((s) =>
    s.activeProjectId && s.activeCanvasId
      ? s.canvasMediaHealth[`${s.activeProjectId}:${s.activeCanvasId}`]
      : undefined,
  );
  const openSettings = useAppStore((s) => s.openSettings);
  const canLogin = useAppStore(s => s.canLogin);
  const t = useI18n();
  const loginOpenDesign = useAppStore((s) => s.loginOpenDesign);
  const [hovered, setHovered] = useState(false);
  const [readyPreview, setReadyPreview] = useState('');
  const asset = retryPreview ? data.outputAssets?.[0] : undefined;
  const previewKey = asset && activeCanvas ? JSON.stringify([
    activeCanvas.projectId, activeCanvas.id, asset.id, asset.relativePath, asset.sourceProjectId, asset.url,
    data.takeHistory?.at(data.activeTakeIndex ?? -1)?.id,
  ]) : '';
  const isMultiSelect = useAppStore((s) => s.selectedNodeIds.length > 1);
  const active = useAppStore((s) => s.selectedNodeIds.length === 1 && s.selectedNodeId === id);
  const runNode = useAppStore((s) => s.runNode);
  const { groupSelected, activeConnect, pendingConnect, directorBranches, onPortQuickAdd } = useCanvasInteraction();
  const updateNodeInternals = useUpdateNodeInternals();
  const nodeRootRef = useRef<HTMLDivElement | null>(null);
  const leftHandleRef = useRef<HTMLDivElement | null>(null);
  const rightHandleRef = useRef<HTMLDivElement | null>(null);
  const leftZoneRef = useRef<HTMLDivElement | null>(null);
  const rightZoneRef = useRef<HTMLDivElement | null>(null);
  const handleDownRef = useRef<{ x: number; y: number; dragged: boolean; side: 'left' | 'right' } | null>(null);
  const cleanupDragListenersRef = useRef<(() => void) | null>(null);
  const isZh = locale === 'zh-CN';
  const branchLabel = directorBranches?.other.size && directorBranches.current.has(id)
    ? (isZh ? '当前' : 'Current')
    : directorBranches?.other.has(id) ? (isZh ? '其他分支' : 'Other branch') : undefined;
  const title = branchLabel ? `${branchLabel} · ${displayLabel}` : displayLabel;

  useEffect(() => {
    return () => {
      cleanupDragListenersRef.current?.();
    };
  }, []);

  const isActive = data.status === 'running';
  const isQueued = data.status === 'queued';
  const isBusy = isActive || isQueued;
  const isUploading = data.uploadState === 'uploading';
  const isError = data.status === 'error';
  const mediaBatches = useAppStore(s => s.health?.mediaBatches);
  const batchWarning = isError && data.batchWarning && warningCount(data.batchCount);
  const pricingEnabled = useAppStore(s => s.runtimeConfig.featureFlags.pricingPageEnabled);
  const isVideoDownloadFailure = isOpenDesignVideoDownloadError(data.errorMessage);
  const errorHookId = nodeErrorHookId(data.errorCode, isVideoDownloadFailure);
  const [errorEntryId, setErrorEntryId] = useState<string>(() => createTrackingEntryId());
  useElementViewed(
    Boolean(isError && errorHookId) && (pricingEnabled || data.errorCode === 'auth_expired'),
    isError && errorHookId ? `node_err:${id}:${errorHookId}` : null,
    'canvas_node_error',
    data.errorCode === 'auth_expired' ? 'signin_cta' : 'paywall_cta',
    errorHookId
      ? {
          hook_id: errorHookId,
          entry_id: errorEntryId,
          node_type: nodeType,
          ...(activeProjectId ? { work_id: activeProjectId } : {}),
        }
      : undefined,
  );
  const tierFailure = data.errorCode === 'tier_limit_exceeded';
  const currentPlan = useAppStore(s => tierFailure && s.accountStatus?.signedIn ? planLabel(s) : undefined);
  const showTierUpgrade = currentPlan && !isPaidMultimodalPlan(currentPlan);
  const errorMessage = tierFailure && !isVideoDownloadFailure
    ? membership[locale].tierFailure
    : isVideoDownloadFailure
      ? sanitizeUserErrorMessage(data.errorMessage, isZh)
      : mediaLimitMessage(data.errorCode, isZh) ?? localMediaMessage(data.errorMessage, locale) ?? sanitizeUserErrorMessage(data.errorMessage, isZh);
  const rejectedInput = isError && (!data.errorCode || data.errorCode === 'input_image_rejected') && (nodeType === 'video' || nodeType === 'image') &&
    !!errorMessage && isContentSafetyError(errorMessage);
  const hasOpenOrder = useAppStore(s => rejectedInput && nodeType === 'video' &&
    s.getActiveProject()?.videoOrders?.some(order => order.canvasId === s.activeCanvasId &&
      order.nodeId === id && (order.status === 'pending' || order.status === 'succeeded')));
  const errorSummary = data.errorCode === 'auth_expired'
    ? isZh ? 'OpenDesign 登录已过期，提示词已保留' : 'OpenDesign session expired (prompt preserved)'
    : errorMessage || (isZh ? '生成失败，请重试' : 'Generation failed. Try again.');
  const isStale = data.status === 'completed' && data.stale === true;
  const nodeSnapshot = useMemo(
    () => ({ id, type: nodeType, position: { x: 0, y: 0 }, data }),
    [id, nodeType, data],
  );
  const { retry } = useMediaRetry(nodeSnapshot, activeCanvas, !isError);
  const retryState = retry === 'error' ? 'check' : retry?.state;
  const orderMessage = retryState === 'lookup' ? t.mediaRetry.canCheck
    : retryState === 'retry' || retryState === 'expired' || retryState === 'check' ? t.mediaRetry.unconfirmed
    : retryState === 'charged' ? t.mediaRetry.charged : undefined;
  const models = useAppStore(s => s.models);
  const modelAvailability = useNodeRunAvailability(nodeSnapshot);
  const mediaIssue = useMemo(
    () =>
      validateCanvasNodeMediaHealth(activeCanvas, nodeSnapshot, {
        locale,
        entities: activeEntities,
        models, mediaHealth: canvasMediaHealth,
      }),
    [activeCanvas, nodeSnapshot, locale, activeEntities, models, canvasMediaHealth],
  );
  const recoverEdit = useAppStore(s => editRecoveryId(s, nodeSnapshot));
  const runDisabledReason = recoverEdit ? undefined : !modelAvailability.ready
    ? modelAvailability.reason
    : mediaIssue?.message;

  const portMode = canvasPortMode(nodeSnapshot);
  const inputPorts = useMemo(
    () => getNodeInputPorts(nodeType, portMode),
    [nodeType, portMode],
  );
  const outputPorts = useMemo(() => getNodeOutputPorts(nodeType), [nodeType]);

  const hasInput = inputPorts.length > 0;
  const hasOutput = outputPorts.length > 0;
  const primaryOutput = outputPorts[0];

  useLayoutEffect(() => {
    updateNodeInternals(id);
  }, [id, hasInput, hasOutput, widthOverride, layoutSignature, updateNodeInternals]);

  const getPortCompatClass = (
    direction: 'target' | 'source',
  ): 'compatible' | 'incompatible' | '' => {
    if (!activeConnect) return '';
    if (activeConnect.nodeId === id) return '';
    if (activeConnect.handleType === direction) return 'incompatible';
    if (direction === 'target' && activeConnect.handleType === 'source') {
      return canNodesConnect(activeConnect.nodeType, nodeType, portMode)
        ? 'compatible'
        : 'incompatible';
    }
    if (direction === 'source' && activeConnect.handleType === 'target') {
      return canNodesConnect(nodeType, activeConnect.nodeType, activeConnect.nodeMode)
        ? 'compatible'
        : 'incompatible';
    }
    return '';
  };

  const isPortPending = (direction: 'downstream' | 'upstream'): boolean =>
    Boolean(
      pendingConnect &&
        pendingConnect.nodeId === id &&
        pendingConnect.direction === direction,
    );

  const isConnectDropTarget = Boolean(
    activeConnect &&
      activeConnect.nodeId !== id &&
      (activeConnect.handleType === 'source'
        ? canNodesConnect(activeConnect.nodeType, nodeType, portMode)
        : canNodesConnect(nodeType, activeConnect.nodeType, activeConnect.nodeMode)),
  );
  const isConnectTargetHovered = isConnectDropTarget && hovered;
  const connectTargetSide = isConnectTargetHovered
    ? activeConnect?.handleType === 'source'
      ? 'left'
      : 'right'
    : undefined;

  const nodesConnectable = useStore((s) => s.nodesConnectable);

  const resetMagneticHandle = useCallback((side: 'left' | 'right') => {
    const handleEl = side === 'left' ? leftHandleRef.current : rightHandleRef.current;
    if (!handleEl) return;
    delete handleEl.dataset.magnetic;
    handleEl.style.setProperty('--otv-mag-x', '0px');
    handleEl.style.setProperty('--otv-mag-y', '0px');
  }, []);

  // Unmounting the magnetic zones skips mouseleave; clear any active handle offset explicitly.
  useEffect(() => {
    if (!nodesConnectable) {
      resetMagneticHandle('left');
      resetMagneticHandle('right');
    }
  }, [nodesConnectable, resetMagneticHandle]);

  const updateMagneticHandle = (side: 'left' | 'right', clientX: number, clientY: number) => {
    if (!nodesConnectable) {
      resetMagneticHandle(side);
      return;
    }
    if (handleDownRef.current || activeConnect) return;
    const nodeEl = nodeRootRef.current;
    const handleEl = side === 'left' ? leftHandleRef.current : rightHandleRef.current;
    if (!nodeEl || !handleEl) return;

    const rect = nodeEl.getBoundingClientRect();
    const nodeW = nodeEl.offsetWidth;
    const nodeH = nodeEl.offsetHeight;
    if (!nodeW || !nodeH || !rect.width || !rect.height) return;

    const zoom = rect.height / nodeH;
    const localX = (clientX - rect.left) / zoom;
    const localY = (clientY - rect.top) / zoom;

    const restX = side === 'left' ? -13 : nodeW + 13;
    const targetX =
      side === 'left'
        ? Math.min(-10, Math.max(-52, localX))
        : Math.max(nodeW + 10, Math.min(nodeW + 52, localX));
    const minY = Math.min(16, nodeH / 2);
    const maxY = Math.max(minY, nodeH - 16);
    const targetY = Math.min(maxY, Math.max(minY, localY));

    const dx = targetX - restX;
    const dy = targetY - nodeH / 2;
    handleEl.style.setProperty('--otv-mag-x', `${dx.toFixed(1)}px`);
    handleEl.style.setProperty('--otv-mag-y', `${dy.toFixed(1)}px`);
    handleEl.dataset.magnetic = 'true';
  };

  const handleMagneticLeave = (side: 'left' | 'right', relatedTarget: EventTarget | null) => {
    if (handleDownRef.current?.side === side) return;
    const zoneEl = side === 'left' ? leftZoneRef.current : rightZoneRef.current;
    const handleEl = side === 'left' ? leftHandleRef.current : rightHandleRef.current;
    const related = relatedTarget instanceof Node ? relatedTarget : null;
    if (related && (zoneEl?.contains(related) || handleEl?.contains(related))) {
      return;
    }
    resetMagneticHandle(side);
  };

  const handlePortMouseDown = (e: React.MouseEvent, side: 'left' | 'right') => {
    if (!nodesConnectable || e.button !== 0) return;
    cleanupDragListenersRef.current?.();
    const startX = e.clientX;
    const startY = e.clientY;
    handleDownRef.current = { x: startX, y: startY, dragged: false, side };
    const onMove = (ev: MouseEvent) => {
      if (handleDownRef.current && Math.hypot(ev.clientX - startX, ev.clientY - startY) > 5) {
        handleDownRef.current.dragged = true;
      }
    };
    const cleanup = () => {
      window.removeEventListener('mousemove', onMove, true);
      window.removeEventListener('mouseup', cleanup, true);
      window.removeEventListener('blur', cleanup);
      if (cleanupDragListenersRef.current === cleanup) {
        cleanupDragListenersRef.current = null;
      }
      resetMagneticHandle(side);
    };
    cleanupDragListenersRef.current = cleanup;
    window.addEventListener('mousemove', onMove, true);
    window.addEventListener('mouseup', cleanup, true);
    window.addEventListener('blur', cleanup);
  };

  const handlePortClick = (
    e: React.MouseEvent,
    direction: 'downstream' | 'upstream',
    handleId: string,
  ) => {
    if (!nodesConnectable) return;
    e.stopPropagation();
    const down = handleDownRef.current;
    handleDownRef.current = null;
    if (down && (down.dragged || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5)) {
      return;
    }
    onPortQuickAdd({
      nodeId: id,
      nodeType,
      nodeLabel: displayLabel,
      nodeMode: portMode,
      direction,
      handleId,
      clientX: e.clientX,
      clientY: e.clientY,
    });
  };

  return (
    <div
      ref={nodeRootRef}
      className={cn(
        'otv-node',
        mediaFrameless && 'otv-node-frameless',
        wide && 'wide',
        selected && !groupSelected && 'selected',
        isActive && 'running',
        isQueued && 'queued',
        isError && 'error',
        isStale && 'stale',
        errorNumber && 'preflight-error',
      )}
      data-connect-target={isConnectTargetHovered ? 'true' : undefined}
      data-connect-side={connectTargetSide}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={widthOverride ? { width: widthOverride } : undefined}
    >
      {/* LibTV-style Floating Eyebrow Header outside the card */}
      <div className="otv-node-eyebrow">
        <div className="otv-node-eyebrow-left">
          <span className="otv-node-eyebrow-icon">
            {isActive || isUploading ? (
              <RiLoader4Line ref={animateSpinner} size={12} className="otv-spin" />
            ) : isQueued ? (
              <RiTimeLine size={12} aria-hidden="true" />
            ) : (
              getNodeTypeIcon(nodeType)
            )}
          </span>
          <span className="otv-node-eyebrow-title" title={title}>
            {errorNumber && `#${errorNumber} `}{title}
          </span>
        </div>

        <div className="otv-node-eyebrow-right">
          {isStale && (
            <Button
              type="button"
              variant="plain"
              className="otv-badge otv-badge-stale otv-node-stale-pill nodrag"
              disabled={Boolean(runDisabledReason)}
              title={runDisabledReason ?? t.workspace.regenerateNodeHint(data.staleReason)}
              onClick={(e) => {
                e.stopPropagation();
                if (runDisabledReason) return;
                trackUiClick('canvas_run', 'run_stale', {
                  ...(activeProjectId ? { work_id: activeProjectId } : {}),
                });
                void runNode(id);
              }}
            >
              <span>{t.workspace.regenerate}</span>
            </Button>
          )}
          {eyebrowRight && <span className="otv-node-eyebrow-meta">{eyebrowRight}</span>}
        </div>
      </div>

      {!activeConnect && !groupSelected && !isMultiSelect && (hovered || active) && (
        <NodeActions
          id={id}
          hovered={hovered}
          busy={isBusy || isUploading}
          queued={isQueued}
          runDisabledReason={runDisabledReason}
          onPreview={previewKey && readyPreview !== previewKey ? undefined : onPreview}
          onExpand={previewKey && readyPreview !== previewKey ? undefined : onExpand}
        />
      )}

      {hasInput && (
        <>
          {nodesConnectable && (
            <div
              ref={leftZoneRef}
              className="otv-handle-zone otv-handle-zone-left nodrag"
              aria-hidden="true"
              onMouseMove={(e) => updateMagneticHandle('left', e.clientX, e.clientY)}
              onMouseDown={(e) => updateMagneticHandle('left', e.clientX, e.clientY)}
              onMouseLeave={(e) => handleMagneticLeave('left', e.relatedTarget)}
            />
          )}
          <Handle
            ref={leftHandleRef}
            type="target"
            position={Position.Left}
            id="in"
            isConnectable={nodesConnectable}
            isConnectableStart={nodesConnectable}
            isConnectableEnd={nodesConnectable}
            style={{ top: '50%' }}
            className={cn(
              'otv-handle otv-handle-left otv-handle-port',
              getPortCompatClass('target'),
              isPortPending('upstream') && 'otv-handle-pending',
            )}
            title={
              isZh
                ? '连接上游参考（点击添加上游节点，或拖线连接）'
                : 'Connect upstream reference (Click to add upstream or drag to connect)'
            }
            onMouseMove={(e) => updateMagneticHandle('left', e.clientX, e.clientY)}
            onMouseLeave={(e) => handleMagneticLeave('left', e.relatedTarget)}
            onMouseDown={(e) => handlePortMouseDown(e, 'left')}
            onClick={(e) => handlePortClick(e, 'upstream', 'in')}
          >
            +
            <span className="otv-handle-tooltip">{isZh ? '输入参考' : 'Input'}</span>
          </Handle>
        </>
      )}

      {/* Main Immersive Card Surface */}
      <div className={cn('otv-node-surface', mediaFrameless && 'frameless')}>
        {retryPreview && asset && activeCanvas ? (
          <RecoverableMedia key={previewKey} previewKey={previewKey} onReady={setReadyPreview} retryPreview={retryPreview}
            projectId={activeCanvas.projectId} canvasId={activeCanvas.id} asset={asset}>
            {children}
          </RecoverableMedia>
        ) : children}

        {isBusy && (
          <NodeGenerationOverlay
            nodeId={id}
            nodeType={nodeType}
            status={data.status}
            isZh={isZh}
          />
        )}

        {!isBusy && isUploading && (
          <div role="status" className="otv-node-uploading-badge">
            <RiLoader4Line ref={animateSpinner} size={12} className="otv-spin" aria-hidden="true" />
            <span>{isZh ? '上传中…' : 'Uploading…'}</span>
          </div>
        )}
      </div>

      {isError && (() => {
        const isOtherWorkspaceTierFailure =
          data.errorCode === 'tier_limit_exceeded' && !showTierUpgrade && Boolean(errorMessage);
        const mediaLimitErr = isOtherWorkspaceTierFailure ? undefined : mediaLimitMessage(data.errorCode, isZh);
        const wrapError = !!orderMessage || data.errorCode === 'input_image_rejected' || !!imagineArtFailure(errorMessage || errorSummary) || !!localMediaMessage(data.errorMessage, locale);
        const displayError = orderMessage ?? (
          data.errorCode === 'auth_expired'
            ? errorSummary
            : isVideoDownloadFailure
              ? formatUserError(errorMessage || errorSummary, locale, { context: 'node' })
            : isOtherWorkspaceTierFailure
              ? errorMessage
              : mediaLimitErr ??
                formatUserError(errorMessage || errorSummary, locale, {
                  errorCode: data.errorCode, batchWarning: !!batchWarning,
                  context: 'node',
                }));
        return (
        <div role="alert" className="otv-node-error-strip nodrag" title={wrapError ? displayError : localizeWorkflowSummary(errorMessage || errorSummary, locale)}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--od-space-6)', minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: 'var(--od-space-6)' }}>
              <RiErrorWarningLine size={12} className="otv-node-error-icon" />
              <span className="otv-node-error-summary" data-wrap={wrapError || undefined}>{displayError}</span>
            </div>
            {!!batchWarning && <span className="otv-batch-warning">{mediaBatches ? t.mediaRetry.hint : failureGuide[locale].batch(batchWarning)}</span>}
            {errorHookId === 'node_402_topup' && <NodeBalanceCost node={nodeSnapshot} />}
            {rejectedInput && !hasOpenOrder && (
              <Button
                type="button"
                size="xs"
                variant="secondary"
                style={{ alignSelf: 'flex-start' }}
                data-testid="node-edit-rejected-input"
                onClick={event => {
                  event.stopPropagation();
                  useAppStore.getState().selectNode(id);
                  focusCanvasNode(id);
                  requestAnimationFrame(() => {
                    nodeRootRef.current?.closest('.otv-flow-wrap')?.querySelector<HTMLElement>(
                      `.otv-param-dock-wrap[data-node-id="${CSS.escape(id)}"] .otv-dock-prompt-rich`,
                    )?.focus({ preventScroll: true });
                  });
                }}
              >
                {t.workspace.editRejectedInput}
              </Button>
            )}
            {((data.errorCode === 'insufficient_balance' && !isVideoDownloadFailure) ||
              (showTierUpgrade && !isVideoDownloadFailure) ||
              data.errorCode === 'auth_expired') && (
              <div
                style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--od-space-6)' }}
                data-testid={`node-error-cta-${data.errorCode}`}
              >
                {data.errorCode === 'insufficient_balance' && (
                  <AttributedOutboundLink
                    targetKind="billing_recharge"
                    hookId="node_402_topup"
                    entryId={errorEntryId}
                    onEntryIdRotated={setErrorEntryId}
                    area="canvas_node_error"
                    element="node_402_topup"
                    nodeType={nodeType}
                    variant="primary"
                    size="sm"
                    icon={<RiArrowRightUpLine size={11} aria-hidden="true" />}
                  >
                    <span>{isZh ? '充值 / 升级' : 'Top up / Upgrade'}</span>
                  </AttributedOutboundLink>
                )}
                {showTierUpgrade && (
                  <AttributedOutboundLink
                    targetKind="billing_plan"
                    hookId="node_403_upgrade"
                    entryId={errorEntryId}
                    onEntryIdRotated={setErrorEntryId}
                    area="canvas_node_error"
                    element="node_403_upgrade"
                    nodeType={nodeType}
                    recommendedPlan="plus"
                    variant="primary"
                    size="sm"
                    icon={<RiArrowRightUpLine size={11} aria-hidden="true" />}
                  >
                    <span>{isZh ? '升级 Plus 解锁' : 'Upgrade to Plus'}</span>
                  </AttributedOutboundLink>
                )}
                {data.errorCode === 'auth_expired' && (
                  <LoginButton
                    type="button"
                    variant="primary"
                    size="sm"
                    disabled={!canLogin}
                    title={canLogin ? undefined : t.app.hostSignInUnavailable}
                    icon={<RiLoginBoxLine size={11} aria-hidden="true" />}
                    onClick={() => void loginOpenDesign({ hookId: 'session_expired_401', entryId: errorEntryId })}
                  >
                    <span>{isZh ? '重新登录' : 'Sign in again'}</span>
                  </LoginButton>
                )}
                {data.errorCode !== 'auth_expired' && (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    icon={<RiKey2Line size={11} aria-hidden="true" />}
                    onClick={() => {
                      if (errorHookId) {
                        trackUiClick('canvas_node_error', 'open_byok', {
                          hook_id: errorHookId,
                          entry_id: errorEntryId,
                          node_type: nodeType,
                          ...(activeProjectId ? { work_id: activeProjectId } : {}),
                        });
                      }
                      openSettings('providers');
                    }}
                  >
                    <span>{isZh ? '配置密钥' : 'Use Own Key'}</span>
                  </Button>
                )}
              </div>
            )}
          </div>
        </div>
        );
      })()}

      {hasOutput && primaryOutput && (
        <>
          {nodesConnectable && (
            <div
              ref={rightZoneRef}
              className="otv-handle-zone otv-handle-zone-right nodrag"
              aria-hidden="true"
              onMouseMove={(e) => updateMagneticHandle('right', e.clientX, e.clientY)}
              onMouseDown={(e) => updateMagneticHandle('right', e.clientX, e.clientY)}
              onMouseLeave={(e) => handleMagneticLeave('right', e.relatedTarget)}
            />
          )}
          <Handle
            ref={rightHandleRef}
            type="source"
            position={Position.Right}
            id="out"
            isConnectable={nodesConnectable}
            isConnectableStart={nodesConnectable}
            isConnectableEnd={nodesConnectable}
            style={{ top: '50%' }}
            className={cn(
              'otv-handle otv-handle-right otv-handle-port',
              `otv-port-ch-${primaryOutput.channel}`,
              getPortCompatClass('source'),
              isPortPending('downstream') && 'otv-handle-pending',
              isUploading && 'otv-handle-disabled',
            )}
            title={
              isZh
                ? '引用此节点输出（点击添加下游节点，或拖线连接）'
                : 'Reference this output (Click to spawn downstream or drag to connect)'
            }
            onMouseMove={(e) => updateMagneticHandle('right', e.clientX, e.clientY)}
            onMouseLeave={(e) => handleMagneticLeave('right', e.relatedTarget)}
            onMouseDown={(e) => handlePortMouseDown(e, 'right')}
            onClick={(e) => handlePortClick(e, 'downstream', 'out')}
          >
            +
            <span className="otv-handle-tooltip">
              {isZh ? primaryOutput.labelZh : primaryOutput.labelEn}
            </span>
          </Handle>
        </>
      )}
    </div>
  );
};

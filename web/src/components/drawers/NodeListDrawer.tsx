import { useI18n } from '@/store/useI18n';
import { PortalContainer } from '@/productRoot';
import { Dropdown, DropdownContent, DropdownItem, DropdownTrigger } from 'open-design-ui/dropdown';
import Locate from 'open-design-ui/icons/send-plane-line';
import Grid from 'open-design-ui/icons/grid-line';
import Down from 'open-design-ui/icons/arrow-down-s-line';
import Right from 'open-design-ui/icons/arrow-right-s-line';
import { normalizeGroups } from '@shared/canvas-groups';
import { MediaThumbnail } from '@/components/common/MediaThumbnail';
import React, { useMemo, useState } from 'react';
import RiFileList3Line from 'open-design-ui/icons/file-list-3-line';
import RiListView from 'open-design-ui/icons/list-view';
import RiBox3Line from 'open-design-ui/icons/box-3-line';
import RiDeleteBinLine from 'open-design-ui/icons/delete-bin-line';
import RiFileTextLine from 'open-design-ui/icons/file-text-line';
import RiFilmLine from 'open-design-ui/icons/film-line';
import RiImageLine from 'open-design-ui/icons/image-line';
import RiListUnordered from 'open-design-ui/icons/list-unordered';
import RiLoader4Line from 'open-design-ui/icons/loader-4-line';
import RiMusic2Line from 'open-design-ui/icons/music-2-line';
import RiPlayLine from 'open-design-ui/icons/play-line';
import RiSearchLine from 'open-design-ui/icons/search-line';
import RiMegaphoneLine from 'open-design-ui/icons/megaphone-line';
import RiStackLine from 'open-design-ui/icons/stack-line';
import RiTimelineView from 'open-design-ui/icons/timeline-view';
import { DuplicateIcon } from '@/components/common/ToolIcons';
import { Button } from 'open-design-ui/button';
import { cn } from 'open-design-ui/cn';
import { IconButton } from 'open-design-ui/icon-button';
import type { CanvasNode, NodeType } from '@shared/types';
import { displayNodeLabel } from '@/utils/nodeVisuals';
import { api } from '@/api/client';
import { useAppStore } from '@/store/useAppStore';
import { FloatingDrawerShell } from './FloatingDrawerShell';

const NODE_TYPE_LABELS_ZH: Record<NodeType, string> = {
  text: '文本',
  script: '脚本',
  image: '图片',
  video: '视频',
  director: '导演台',
  editor: '剪辑器',
  audio: '音频',
  stage3d: '3D 片场',
};

const NODE_TYPE_LABELS_EN: Record<NodeType, string> = {
  text: 'Text',
  script: 'Script',
  image: 'Image',
  video: 'Video',
  director: 'Director',
  editor: 'Editor',
  audio: 'Audio',
  stage3d: '3D Stage',
};

export function getNodeTypeIcon(nodeType: NodeType) {
  switch (nodeType) {
    case 'text':
      return <RiFileTextLine size={13} aria-hidden="true" />;
    case 'script':
      return <RiFileList3Line size={13} aria-hidden="true" />;
    case 'image':
      return <RiImageLine size={13} aria-hidden="true" />;
    case 'video':
      return <RiFilmLine size={13} aria-hidden="true" />;
    case 'director':
      return <RiMegaphoneLine size={13} aria-hidden="true" />;
    case 'editor':
      return <RiTimelineView size={13} aria-hidden="true" />;
    case 'audio':
      return <RiMusic2Line size={13} aria-hidden="true" />;
    case 'stage3d':
      return <RiBox3Line size={13} aria-hidden="true" />;
  }
}

export function focusCanvasNode(nodeId: string) {
  useAppStore.getState().uiEvents.dispatchEvent(new CustomEvent('opentv:focus-node', { detail: { nodeId } }));
}

interface NodeListDrawerProps {
  folded: Set<string>;
  setFolded: (ids: Set<string>) => void;
  grids: Set<string>;
  setGrids: (ids: Set<string>) => void;
}

export const NodeListDrawer: React.FC<NodeListDrawerProps> = ({ folded, setFolded, grids, setGrids }) => {
  const { canvasGroup: t } = useI18n();
  const portal = React.use(PortalContainer);
  const locale = useAppStore((s) => s.locale);
  const activeProjectId = useAppStore((s) => s.activeProjectId);
  const canvas = useAppStore((s) => s.getActiveCanvas());
  const selectedNodeId = useAppStore((s) => s.selectedNodeId);
  const selectNode = useAppStore((s) => s.selectNode);
  const runNode = useAppStore((s) => s.runNode);
  const duplicateNode = useAppStore((s) => s.duplicateNode);
  const deleteNode = useAppStore((s) => s.deleteNode);

  const [query, setQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState<'all' | NodeType>('all');
  const [searchOpen, setSearchOpen] = useState(true);
  const [compact, setCompact] = useState(false);

  const isZh = locale === 'zh-CN';
  const typeLabels = isZh ? NODE_TYPE_LABELS_ZH : NODE_TYPE_LABELS_EN;
  const nodes = useMemo(() => canvas?.nodes ?? [], [canvas?.nodes]);

  const groups = useMemo(() => normalizeGroups(canvas?.groups, nodes), [canvas?.groups, nodes]);
  const owners = useMemo(() => new Map(groups.flatMap(g => g.nodeIds.map(id => [id, g] as const))), [groups]);
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return nodes.filter((n) => {
      if (typeFilter !== 'all' && n.type !== typeFilter) return false;
      if (!q) return true;
      return (
        owners.get(n.id)?.name.toLowerCase().includes(q) ||
        displayNodeLabel(n.data).toLowerCase().includes(q) ||
        n.type.toLowerCase().includes(q) ||
        (n.data.prompt ?? '').toLowerCase().includes(q) ||
        (n.data.model ?? '').toLowerCase().includes(q)
      );
    });
  }, [nodes, owners, query, typeFilter]);

  const statusIndicator = (status: CanvasNode['data']['status']) => {
    if (status === 'running' || status === 'queued') {
      return <RiLoader4Line size={11} className="otv-spin otv-cyan" aria-label={isZh ? '运行中' : 'Running'} />;
    }
    if (status === 'completed') {
      return <span className="otv-status-dot otv-status-dot--completed" aria-hidden="true" />;
    }
    if (status === 'error') {
      return <span className="otv-status-dot otv-status-dot--error" aria-hidden="true" />;
    }
    return <span className="otv-status-dot" aria-hidden="true" />;
  };

  const statusBadge = (status: CanvasNode['data']['status']) => {
    if (status === 'completed') return <span className="otv-badge otv-badge-success">{isZh ? '完成' : 'Done'}</span>;
    if (status === 'running' || status === 'queued') {
      return <span className="otv-badge otv-badge-cyan">{isZh ? '运行中' : 'Running'}</span>;
    }
    if (status === 'error') return <span className="otv-badge otv-badge-danger">{isZh ? '失败' : 'Error'}</span>;
    return null;
  };

  const matching = new Map(filtered.map(n => [n.id, n]));
  const rendered = new Set<string>();
  const renderNode = (node: CanvasNode, grid = false) => {
    const active = selectedNodeId === node.id;
    const firstAsset = node.data.outputAssets?.[0];
    const thumbUrl =
      firstAsset && (firstAsset.kind === 'image' || firstAsset.kind === 'video') && activeProjectId
        ? api.getAssetFileUrl(activeProjectId, firstAsset)
        : '';

    const thumbnail = thumbUrl && firstAsset?.kind === 'image' ? (
      <MediaThumbnail src={thumbUrl} alt="" />
    ) : thumbUrl && firstAsset?.kind === 'video' ? (
      <MediaThumbnail src={thumbUrl} kind="video" />
    ) : (
      getNodeTypeIcon(node.type)
    );
    function locate() {
      selectNode(node.id);
      focusCanvasNode(node.id);
    }
    if (grid) return (
      <Button key={node.id} variant="plain" className="otv-grid-member" onClick={locate} title={displayNodeLabel(node.data)}>
        <span className="otv-node-thumb">{thumbnail}</span>
        <span className="otv-node-row-label">{displayNodeLabel(node.data)}</span>
      </Button>
    );

    return (
      <div key={node.id} className={cn('otv-list-row', compact && 'otv-list-row-compact', active && 'active')} onClick={locate}>
        <div className="otv-node-row-lead">
          <span className={cn('otv-node-thumb', compact && 'otv-node-thumb-compact')}>
            {thumbnail}
          </span>

          <div className="otv-node-row-meta">
            <div className="otv-node-row-title-line">
              {statusIndicator(node.data.status)}
              <span className="otv-node-row-label">{displayNodeLabel(node.data)}</span>
              {!compact && statusBadge(node.data.status)}
            </div>
            {!compact && (
              <span className="otv-subtle otv-node-row-sub">
                {typeLabels[node.type]}
                {node.data.model ? ` · ${node.data.model.split('/').pop()}` : ''}
              </span>
            )}
          </div>
        </div>

        <div className="otv-list-row-actions" onClick={(e) => e.stopPropagation()}>
          <IconButton
            type="button"
            variant="ghost"
            size="xs"
            aria-label={isZh ? '运行节点' : 'Run node'}
            title={isZh ? '运行节点' : 'Run node'}
            icon={<RiPlayLine size={12} aria-hidden="true" />}
            onClick={() => void runNode(node.id)}
          />
          <IconButton
            type="button"
            variant="ghost"
            size="xs"
            aria-label={isZh ? '复制节点' : 'Duplicate node'}
            title={isZh ? '复制节点' : 'Duplicate node'}
            icon={<DuplicateIcon size={12} aria-hidden="true" />}
            onClick={() => duplicateNode(node.id)}
          />
          <IconButton
            type="button"
            variant="ghost"
            size="xs"
            aria-label={isZh ? '删除节点' : 'Delete node'}
            title={isZh ? '删除节点' : 'Delete node'}
            icon={<RiDeleteBinLine size={12} aria-hidden="true" />}
            onClick={() => deleteNode(node.id)}
          />
        </div>
      </div>
    );
  };

  const headerActions = (
    <>
      {groups.length > 0 && <Dropdown>
        <DropdownTrigger render={<IconButton type="button" variant="ghost" size="xs" aria-label={t.toggle} title={t.toggle}
          icon={<RiStackLine size={14} />} />} />
        <DropdownContent container={portal} placement="bottom-end" className="otv-select-menu" positionerClassName="otv-od-positioner">
          <DropdownItem onClick={() => setFolded(new Set())}>{t.expand}</DropdownItem>
          <DropdownItem onClick={() => setFolded(new Set(groups.map(g => g.id)))}>{t.collapse}</DropdownItem>
        </DropdownContent>
      </Dropdown>}
      <IconButton
        type="button"
        variant="ghost"
        className="otv-editor-toggle"
        size="xs"
        aria-label={isZh ? '切换搜索栏' : 'Toggle search'}
        title={isZh ? '搜索节点' : 'Search nodes'}
        aria-pressed={searchOpen}
        icon={<RiSearchLine size={14} aria-hidden="true" />}
        onClick={() => setSearchOpen((v) => !v)}
      />
      <IconButton
        type="button"
        variant="ghost"
        className="otv-editor-toggle"
        size="xs"
        aria-label={compact ? (isZh ? '详细模式' : 'Detailed view') : isZh ? '紧凑模式' : 'Compact view'}
        title={compact ? (isZh ? '切换详细模式' : 'Switch to detail view') : isZh ? '切换紧凑模式' : 'Switch to compact view'}
        aria-pressed={compact}
        icon={compact ? <RiListUnordered size={14} aria-hidden="true" /> : <RiListView size={14} aria-hidden="true" />}
        onClick={() => setCompact((v) => !v)}
      />
    </>
  );

  return (
    <FloatingDrawerShell
      ariaLabel={isZh ? '节点列表' : 'Node List'}
      title={isZh ? '节点列表' : 'Node List'}
      count={nodes.length}
      headerActions={headerActions}
    >
      {searchOpen && (
        <div className="otv-search-wrap">
          <RiSearchLine size={14} className="otv-subtle" aria-hidden="true" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t.search}
          />
        </div>
      )}

      <div className="otv-chip-rail">
        <Button
          type="button"
          variant="plain"
          className={cn('otv-chip', typeFilter === 'all' && 'active')}
          onClick={() => setTypeFilter('all')}
        >
          <RiStackLine size={12} aria-hidden="true" />
          <span>{isZh ? '全部' : 'All'}</span>
        </Button>
        {(Object.keys(typeLabels) as NodeType[]).map((t) => (
          <Button
            key={t}
            type="button"
            variant="plain"
            className={cn('otv-chip', typeFilter === t && 'active')}
            onClick={() => setTypeFilter(t)}
          >
            {getNodeTypeIcon(t)}
            <span>{typeLabels[t]}</span>
          </Button>
        ))}
      </div>

      {filtered.length === 0 ? (
        <div className="otv-muted otv-drawer-empty">
          {nodes.length === 0
            ? isZh
              ? '当前画布暂无节点，点击左侧“添加节点”或双击画布创建。'
              : 'No nodes on canvas yet. Double-click the canvas to create one.'
            : isZh
              ? '没有匹配的节点。'
              : 'No matching nodes.'}
        </div>
      ) : (
        <div className={compact ? 'otv-drawer-stack-xs' : 'otv-drawer-stack-sm'}>
          {filtered.map(node => {
            const group = owners.get(node.id);
            if (!group) return renderNode(node);
            if (rendered.has(group.id)) return null;
            rendered.add(group.id);
            const open = !folded.has(group.id);
            const Arrow = open ? Down : Right;
            const grid = grids.has(group.id);
            const toggle = () => {
              const next = new Set(folded);
              if (open) next.add(group.id);
              else next.delete(group.id);
              setFolded(next);
            };
            return <React.Fragment key={group.id}>
              <div className="otv-list-group">
                <IconButton size="xs" variant="ghost" aria-label={t.toggle + ' ' + group.name} aria-expanded={open}
                  icon={<Arrow size={14} />} onClick={toggle} />
                <IconButton size="sm" variant="ghost" className="otv-group-preview" aria-pressed={grid}
                  aria-label={t.preview + ' ' + group.name} title={t.preview} icon={grid ? <Grid size={15} /> : <span className="otv-group-glyph" aria-hidden="true" />} onClick={() => {
                    const next = new Set(grids);
                    if (grid) next.delete(group.id);
                    else next.add(group.id);
                    setGrids(next);
                    if (!open) toggle();
                  }} />
                <Button variant="plain" size="sm" className="otv-group-name" aria-expanded={open} title={group.name} onClick={toggle}>
                  <span>{group.name}</span>
                </Button>
                <IconButton variant="ghost" size="xs" className="otv-group-locate" icon={<Locate size={15} />}
                  title={t.locate} aria-label={t.locate + ' ' + group.name} onClick={() => {
                    const state = useAppStore.getState();
                    state.setSelectedEdgeIds([]);
                    state.setSelectedNodeIds(group.nodeIds, 'group');
                    focusCanvasNode(group.id);
                  }} />
              </div>
              {open && <div className={grid ? 'otv-list-grid' : 'otv-list-members'}>{group.nodeIds.map(id => {
                const member = matching.get(id);
                return member && renderNode(member, grid);
              })}</div>}
            </React.Fragment>;
          })}
        </div>
      )}
    </FloatingDrawerShell>
  );
};

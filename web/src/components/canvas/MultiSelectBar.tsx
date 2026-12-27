import type { useCanvasGroups } from './useCanvasGroups';
import Grid from 'open-design-ui/icons/grid-fill';
import Horizontal from 'open-design-ui/icons/layout-column-line';
import Vertical from 'open-design-ui/icons/layout-row-line';
import Down from 'open-design-ui/icons/arrow-down-s-line';
import { groupColors } from './groupPalette';
import { PortalContainer } from '@/productRoot';
import { Dropdown, DropdownContent, DropdownItem, DropdownTrigger } from 'open-design-ui/dropdown';
import { useI18n } from '@/store/useI18n';
import React from 'react';
import RiCarouselView from 'open-design-ui/icons/carousel-view';
import RiAlignItemLeftLine from 'open-design-ui/icons/align-item-left-line';
import RiAlignItemTopLine from 'open-design-ui/icons/align-item-top-line';
import RiAlignItemVerticalCenterLine from 'open-design-ui/icons/align-item-vertical-center-line';
import RiCloseLine from 'open-design-ui/icons/close-line';
import RiDeleteBinLine from 'open-design-ui/icons/delete-bin-line';
import RiPlayLine from 'open-design-ui/icons/play-line';
import { DuplicateIcon } from '@/components/common/ToolIcons';
import { Button } from 'open-design-ui/button';
import { Divider } from 'open-design-ui/divider';
import { IconButton } from 'open-design-ui/icon-button';
import type { AlignMode } from '@shared/canvas-graph';

export interface MultiSelectBarProps {
  selectedCount: number;
  grouping?: ReturnType<typeof useCanvasGroups>;
  style?: React.CSSProperties;
  isZh: boolean;
  runDisabledReason?: string;
  onAlign: (mode: AlignMode) => void;
  onRunSelected: () => void;
  onDuplicateSelected: () => void;
  onDeleteSelected: () => void;
  onClearSelection: () => void;
}

export const MultiSelectBar: React.FC<MultiSelectBarProps> = ({
  selectedCount,
  grouping, style,
  isZh,
  runDisabledReason,
  onAlign,
  onRunSelected,
  onDuplicateSelected,
  onDeleteSelected,
  onClearSelection,
}) => {
  const { canvasGroup } = useI18n();
  const portal = React.use(PortalContainer);
  const group = grouping?.selected;
  if (group && grouping) {
    const preset = group.color.toLowerCase();
    const choices = [['grid', Grid], ['horizontal', Horizontal], ['vertical', Vertical]] as const;
    return (
      <div className="otv-multiselect-bar otv-group-bar nowheel" style={style} role="toolbar" aria-label={canvasGroup.actions}>
        <Dropdown>
          <DropdownTrigger render={<IconButton size="sm" variant="ghost" aria-label={canvasGroup.color} title={canvasGroup.color}
            icon={<span className="otv-group-swatch" style={{ background: group.color }} />} />} />
          <DropdownContent container={portal} placement="bottom-start" positionerClassName="otv-od-positioner" className="otv-group-palette">
            {groupColors.map(color => (
              <DropdownItem key={color} aria-label={color} onClick={() => grouping.color(color)}>
                <span className="otv-group-swatch" style={{ background: color }} data-active={preset === color} />
              </DropdownItem>
            ))}
          </DropdownContent>
        </Dropdown>
        <Dropdown>
          <DropdownTrigger render={<Button size="sm" variant="plain" aria-label={canvasGroup.grid} title={canvasGroup.grid}>
            <span className="otv-grid-glyph" aria-hidden="true" /><Down size={13} />
          </Button>} />
          <DropdownContent container={portal} placement="bottom-start" positionerClassName="otv-od-positioner">
            {choices.map(([mode, Icon]) => (
              <DropdownItem key={mode} onClick={() => grouping.arrange(mode)}><Icon size={16} />{canvasGroup[mode]}</DropdownItem>
            ))}
          </DropdownContent>
        </Dropdown>
        <Divider orientation="vertical" hairline="subtle" className="h-4" />
        <Button size="sm" variant="plain" icon={<RiPlayLine size={16} />} disabled={Boolean(runDisabledReason)}
          title={runDisabledReason ?? canvasGroup.run} onClick={onRunSelected}>{canvasGroup.run}</Button>
        <Button size="sm" variant="plain" icon={<span className="otv-frame-glyph otv-ungroup-glyph" aria-hidden="true" />} onClick={grouping.ungroup}>{canvasGroup.remove}</Button>
      </div>
    );
  }
  if (selectedCount <= 1) return null;
  if (grouping?.multiBounds) {
    return (
      <div className="otv-multiselect-bar otv-group-bar nowheel" style={style} role="toolbar" aria-label={canvasGroup.actions}>
        <Button size="sm" variant="plain" icon={<RiPlayLine size={16} />} disabled={Boolean(runDisabledReason)}
          title={runDisabledReason ?? canvasGroup.runSelected} onClick={onRunSelected}>{canvasGroup.runSelected}</Button>
        <Button size="sm" variant="plain" icon={<DuplicateIcon size={16} />} onClick={onDuplicateSelected}>
          {canvasGroup.duplicate}
        </Button>
        <Divider orientation="vertical" hairline="subtle" className="h-4" />
        <Button size="sm" variant="plain" icon={<span className="otv-frame-glyph" aria-hidden="true" />} onClick={grouping.create}>{canvasGroup.create}</Button>
      </div>
    );
  }

  return (
    <div
      className="otv-multiselect-bar nowheel" style={style}
      role="toolbar"
      aria-label={isZh ? '多选节点操作栏' : 'Multi-select node actions'}
    >
      {grouping?.create && <Button size="sm" variant="plain" onClick={grouping.create}>{canvasGroup.create}</Button>}
      <span className="otv-multiselect-badge">
        {isZh ? `已选 ${selectedCount} 个节点` : `${selectedCount} selected`}
      </span>

      <Divider
        orientation="vertical"
        hairline="subtle"
        className="h-4"
        style={{ margin: '0 var(--od-space-2)' }}
      />

      <IconButton
        type="button"
        variant="ghost"
        size="xs"
        title={isZh ? '左对齐' : 'Align Left'}
        aria-label={isZh ? '左对齐' : 'Align Left'}
        icon={<RiAlignItemLeftLine size={14} aria-hidden="true" />}
        onClick={() => onAlign('left')}
      />
      <IconButton
        type="button"
        variant="ghost"
        size="xs"
        title={isZh ? '顶对齐' : 'Align Top'}
        aria-label={isZh ? '顶对齐' : 'Align Top'}
        icon={<RiAlignItemTopLine size={14} aria-hidden="true" />}
        onClick={() => onAlign('top')}
      />
      <IconButton
        type="button"
        variant="ghost"
        size="xs"
        title={isZh ? '垂直居中对齐' : 'Center Vertically'}
        aria-label={isZh ? '垂直居中对齐' : 'Center Vertically'}
        icon={<RiAlignItemVerticalCenterLine size={14} aria-hidden="true" />}
        onClick={() => onAlign('center-y')}
      />
      <IconButton
        type="button"
        variant="ghost"
        size="xs"
        title={isZh ? '水平等距分布' : 'Distribute Horizontally'}
        aria-label={isZh ? '水平等距分布' : 'Distribute Horizontally'}
        icon={<RiCarouselView size={14} aria-hidden="true" />}
        onClick={() => onAlign('distribute-x')}
      />

      <Divider
        orientation="vertical"
        hairline="subtle"
        className="h-4"
        style={{ margin: '0 var(--od-space-2)' }}
      />

      <Button
        type="button"
        variant="primary"
        size="xs"
        icon={<RiPlayLine size={12} aria-hidden="true" />}
        disabled={Boolean(runDisabledReason)}
        onClick={onRunSelected}
        title={runDisabledReason ?? (isZh ? '按顺序批量运行所选节点' : 'Run selected nodes in order')}
      >
        <span>{isZh ? '批量运行' : 'Run Selected'}</span>
      </Button>

      <IconButton
        type="button"
        variant="ghost"
        size="xs"
        title={isZh ? '复制所选节点 (⌘D)' : 'Duplicate Selected (⌘D)'}
        aria-label={isZh ? '复制所选节点' : 'Duplicate Selected'}
        icon={<DuplicateIcon size={14} aria-hidden="true" />}
        onClick={onDuplicateSelected}
      />

      <IconButton
        type="button"
        variant="ghost"
        size="xs"
        className="otv-multiselect-danger"
        title={isZh ? '删除所选节点 (Del)' : 'Delete Selected (Del)'}
        aria-label={isZh ? '删除所选节点' : 'Delete Selected'}
        icon={<RiDeleteBinLine size={14} aria-hidden="true" />}
        onClick={onDeleteSelected}
      />

      <Divider
        orientation="vertical"
        hairline="subtle"
        className="h-4"
        style={{ margin: '0 var(--od-space-2)' }}
      />

      <IconButton
        type="button"
        variant="ghost"
        size="xs"
        title={isZh ? '取消多选' : 'Clear Selection'}
        aria-label={isZh ? '取消多选' : 'Clear Selection'}
        icon={<RiCloseLine size={14} aria-hidden="true" />}
        onClick={onClearSelection}
      />
    </div>
  );
};

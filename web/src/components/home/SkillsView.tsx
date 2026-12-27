import { use, useEffect, useMemo, useRef, useState } from 'react';
import RiCheckLine from 'open-design-ui/icons/check-line';
import RiCloseLine from 'open-design-ui/icons/close-line';
import RiDownload2Line from 'open-design-ui/icons/download-2-line';
import RiFileCopyLine from 'open-design-ui/icons/file-copy-line';
import RiLoader4Line from 'open-design-ui/icons/loader-4-line';
import RiMoreLine from 'open-design-ui/icons/more-line';
import RiRefreshLine from 'open-design-ui/icons/refresh-line';
import RiSearchLine from 'open-design-ui/icons/search-line';
import { Button, buttonClasses, buttonSizes } from 'open-design-ui/button';
import { Dropdown, DropdownContent, DropdownItem, DropdownTrigger } from 'open-design-ui/dropdown';
import { IconButton } from 'open-design-ui/icon-button';
import { CreateSkillDialog } from './CreateSkillDialog';
import { useSkillInstall } from './useSkillInstall';
import { useNavigate } from 'react-router';
import {
  isSkillRasterImagePath, isSkillTextFilePath,
  publicSkillTrackingId,
  type SkillCategory,
  type SkillDetail,
  type SkillExecutionBoundary,
  type SkillRecord,
} from '@shared/skill-catalog';
import { LazyStyle } from '@/components/common/LazyStyle';
import { getSkillDetail, getSkillFile, resolveSkillAssetUrl, skillImageUrl } from '../../api/skills';
import { PortalContainer } from '../../productRoot';
import { homeTabToPath } from '../../router/paths';
import { useAppStore } from '../../store/useAppStore';
import { useSkillsStore } from '../../store/useSkillsStore';
import { useI18n } from '../../store/useI18n';
import { SelectDropdown } from '../common/SelectDropdown';
import { SkillMarkdownView } from '../common/SkillMarkdownView';
import skillsViewCss from './skills-view.css?inline';

type FilterGroupId = 'all' | 'film' | 'short-drama' | 'comic' | 'commercial' | 'game-mv' | 'ops';

const FILTER_GROUPS: ReadonlyArray<{
  id: FilterGroupId;
  zh: string;
  en: string;
  categories?: readonly SkillCategory[];
}> = [
  { id: 'all', zh: '全部', en: 'All' },
  { id: 'film', zh: '影视', en: 'Film', categories: ['film-directing'] },
  { id: 'short-drama', zh: '短剧', en: 'Short Drama', categories: ['short-drama'] },
  { id: 'comic', zh: '漫剧', en: 'Anime', categories: ['comic-anime'] },
  { id: 'commercial', zh: '广告', en: 'Ads', categories: ['commercial'] },
  { id: 'game-mv', zh: '游戏 MV', en: 'Game & MV', categories: ['gaming-pv', 'music-mv'] },
  { id: 'ops', zh: '效率', en: 'Workflow', categories: ['workflow-ops'] },
];

const CATEGORY_SHORT_LABELS: Record<SkillCategory, { zh: string; en: string }> = {
  'film-directing': { zh: '影视', en: 'Film' },
  'short-drama': { zh: '短剧', en: 'Short Drama' },
  'comic-anime': { zh: '漫剧', en: 'Anime' },
  commercial: { zh: '广告', en: 'Ads' },
  'gaming-pv': { zh: '游戏 PV', en: 'Gaming' },
  'music-mv': { zh: '音乐 MV', en: 'MV' },
  'workflow-ops': { zh: '效率', en: 'Workflow' },
};

function boundaryShortLabel(boundary: SkillExecutionBoundary, isZh: boolean): string {
  switch (boundary) {
    case 'plan-only':
      return isZh ? '仅规划（0 消耗）' : 'Plan only (free)';
    case 'canvas-confirm':
      return isZh ? '先搭画布，确认后生成' : 'Wire first, confirm spend';
    case 'full-pipeline-confirm':
    default:
      return isZh ? '全流程，确认后生成' : 'Full flow, confirm spend';
  }
}

function formatTabFileLabel(relPath: string, isZh: boolean): string {
  if (relPath === 'SKILL.md') return isZh ? '技能说明' : 'Guide';
  const base = relPath.split('/').pop() ?? relPath;
  return base.replace(/\.md$/i, '');
}

function boundaryOutcomeStep(boundary: SkillExecutionBoundary, isZh: boolean): string {
  switch (boundary) {
    case 'plan-only':
      return isZh
        ? '直接获得完整方案与可执行结果，全程不消耗生成积分'
        : 'Receive a complete plan and ready-to-use prompts with zero generation spend';
    case 'canvas-confirm':
      return isZh
        ? '先在画布中搭好节点并给出费用预估，等你确认后再开始生成'
        : 'Review the wired canvas nodes and cost estimate before confirming generation';
    case 'full-pipeline-confirm':
    default:
      return isZh
        ? '先拆解并搭好完整工作流与预算清单，你确认后再执行生成与合成'
        : 'Review the full workflow graph and budget first, then confirm to generate and stitch';
  }
}

function trimSentence(text: string): string {
  return text.trim().replace(/[。；;]+$/, '');
}

export function SkillsView() {
  const portalContainer = use(PortalContainer);
  const t = useI18n();
  const navigate = useNavigate();
  const locale = useAppStore((s) => s.locale);
  const standalone = useAppStore((s) => s.standalone);
  const isZh = locale === 'zh-CN';

  const skills = useSkillsStore((s) => s.skills);
  const skillsLoaded = useSkillsStore((s) => s.skillsLoaded);
  const skillsLoading = useSkillsStore((s) => s.skillsLoading);
  const skillsError = useSkillsStore((s) => s.skillsError);
  const refreshSkills = useSkillsStore((s) => s.refreshSkills);
  const syncSkills = useSkillsStore((s) => s.syncSkills);
  const toggleSkillEnabled = useSkillsStore((s) => s.toggleSkillEnabled);
  const installAllSkills = useSkillsStore((s) => s.installAllSkills);
  const importCustomSkill = useSkillsStore((s) => s.importCustomSkill);
  const deleteCustomSkill = useSkillsStore((s) => s.deleteCustomSkill);
  const mountSkillForComposer = useSkillsStore((s) => s.mountSkillForComposer);
  const trackSkillMarketplaceAction = useSkillsStore((s) => s.trackSkillMarketplaceAction);
  const pushToast = useAppStore((s) => s.pushToast);

  const [group, setGroup] = useState<FilterGroupId>('all');
  const [search, setSearch] = useState('');
  const [failedCovers, setFailedCovers] = useState<Record<string, true>>({});
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Detail modal
  const detailDialogRef = useRef<HTMLDialogElement | null>(null);
  const detailReqSeqRef = useRef(0);
  const fileReqSeqRef = useRef(0);
  const [detailOpen, setDetailOpen] = useState(false);
  const [detailSkill, setDetailSkill] = useState<SkillDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [activeFilePath, setActiveFilePath] = useState('SKILL.md');
  const [activeFileContent, setActiveFileContent] = useState('');
  const [fileLoading, setFileLoading] = useState(false);
  const [rawMode, setRawMode] = useState(false);

  // Import modal
  const importDialogRef = useRef<HTMLDialogElement | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [importDir, setImportDir] = useState('');
  const [importCategory, setImportCategory] = useState<SkillCategory>('workflow-ops');
  const [importing, setImporting] = useState(false);

  useEffect(() => {
    if (!skillsLoaded && !skillsLoading && !skillsError) {
      void refreshSkills();
    }
  }, [skillsLoaded, skillsLoading, skillsError, refreshSkills]);

  useEffect(() => {
    const el = detailDialogRef.current;
    if (!el) return;
    if (detailOpen && !el.open) el.showModal();
    else if (!detailOpen && el.open) el.close();
  }, [detailOpen]);

  useEffect(() => {
    const el = importDialogRef.current;
    if (!el) return;
    if (importOpen && !el.open) el.showModal();
    else if (!importOpen && el.open) el.close();
  }, [importOpen]);

  const filteredSkills = useMemo(() => {
    const categories = FILTER_GROUPS.find(g => g.id === group)?.categories;
    const q = search.trim().toLowerCase();
    return skills.filter(skill => (!categories || categories.includes(skill.category)) &&
      (!q || [skill.titleZh, skill.titleEn, skill.summaryZh, skill.summaryEn, skill.slashCommand, skill.id, ...skill.tags]
        .some(text => text.toLowerCase().includes(q))));
  }, [skills, group, search]);

  const closeDetail = () => {
    detailReqSeqRef.current += 1;
    fileReqSeqRef.current += 1;
    setDetailOpen(false);
    setDetailLoading(false);
    setFileLoading(false);
    setDetailSkill(null);
    setRawMode(false);
  };

  const openDetail = async (skill: SkillRecord) => {
    const reqSeq = ++detailReqSeqRef.current;
    fileReqSeqRef.current += 1;
    trackSkillMarketplaceAction('view_detail', {
      skill_id: publicSkillTrackingId(skill),
      category: skill.category,
      origin: skill.origin,
    });
    setDetailOpen(true);
    setDetailLoading(true);
    setFileLoading(false);
    setDetailSkill(null);
    setRawMode(false);
    try {
      const detail = await getSkillDetail(skill.id, skill.entryFile || 'SKILL.md');
      if (detailReqSeqRef.current !== reqSeq) return;
      setDetailSkill(detail);
      setActiveFilePath(detail.activeFilePath);
      setActiveFileContent(detail.fileContents?.[detail.activeFilePath] ?? detail.markdown);
    } catch (err) {
      if (detailReqSeqRef.current !== reqSeq) return;
      pushToast(err instanceof Error ? err.message : 'Failed to load skill', 'error');
      setDetailOpen(false);
    } finally {
      if (detailReqSeqRef.current === reqSeq) setDetailLoading(false);
    }
  };

  const selectDetailFile = async (relPath: string) => {
    if (!detailSkill) return;
    const targetSkillId = detailSkill.id;
    const fileSeq = ++fileReqSeqRef.current;
    setActiveFilePath(relPath);
    setRawMode(false);
    if (detailSkill.fileContents?.[relPath] !== undefined) {
      setFileLoading(false);
      setActiveFileContent(detailSkill.fileContents[relPath]);
      return;
    }
    setFileLoading(true);
    try {
      const res = await getSkillFile(targetSkillId, relPath);
      setDetailSkill((prev) =>
        prev && prev.id === targetSkillId
          ? { ...prev, fileContents: { ...(prev.fileContents ?? {}), [relPath]: res.content } }
          : prev,
      );
      if (fileReqSeqRef.current !== fileSeq) return;
      setActiveFileContent(res.content);
    } catch (err) {
      if (fileReqSeqRef.current !== fileSeq) return;
      pushToast(err instanceof Error ? err.message : 'Failed to read file', 'error');
    } finally {
      if (fileReqSeqRef.current === fileSeq) setFileLoading(false);
    }
  };

  const handleUseSkill = (skill: SkillRecord) => {
    mountSkillForComposer(skill.id, 'marketplace');
    closeDetail();
    void navigate(homeTabToPath('home'));
  };

  const { confirmation, installingId, handleInstallOne } = useSkillInstall(setDetailSkill);

  const handleToggleEnabled = async (skill: SkillRecord) => {
    const updated = await toggleSkillEnabled(skill.id, !skill.enabled);
    if (updated && detailSkill?.id === skill.id) {
      setDetailSkill((prev) => (prev ? { ...prev, enabled: updated.enabled } : prev));
    }
  };

  const handleDeleteCustom = async (skill: SkillRecord) => {
    const ok = await deleteCustomSkill(skill.id);
    if (ok) closeDetail();
  };

  const handleCopy = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1600);
    } catch {
      pushToast(isZh ? '复制失败' : 'Copy failed', 'error');
    }
  };

  const handleImportSubmit = async () => {
    const dir = importDir.trim();
    if (!dir || importing) return;
    setImporting(true);
    try {
      const imported = await importCustomSkill({ sourceDir: dir, category: importCategory });
      if (imported) {
        setImportOpen(false);
        setImportDir('');
        void openDetail(imported);
      }
    } finally {
      setImporting(false);
    }
  };

  const detailTextFiles = detailSkill?.files.filter(f => detailSkill.origin === 'community' || isSkillTextFilePath(f.path)) ?? [];

  const detailCoverSrc = detailSkill ? resolveSkillAssetUrl(detailSkill.coverUrl) : undefined;
  const community = detailSkill?.origin === 'community';
  const isDetailInstalled = Boolean(detailSkill && detailSkill.installedHosts.length > 0);
  const categoryOptions = useMemo(
    () =>
      (Object.entries(CATEGORY_SHORT_LABELS) as Array<[SkillCategory, { zh: string; en: string }]>).map(
        ([value, label]) => ({ value, label: isZh ? label.zh : label.en }),
      ),
    [isZh],
  );

  return (
    <div className="otv-skills-page" data-testid="skills-view">
      <LazyStyle id="otv-skills-view" css={skillsViewCss} />

      <header className="otv-skills-header">
        <h1 className="otv-skills-title">{t.app.skills}</h1>
        <div className="otv-skills-actions">
          <div className="otv-skills-search">
            <RiSearchLine size={14} aria-hidden="true" />
            <input
              type="text"
              className="otv-skills-search-input"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={isZh ? '搜索技能' : 'Search skills'}
              aria-label={isZh ? '搜索技能' : 'Search skills'}
              data-testid="skills-search-input"
            />
            {search && (
              <IconButton
                type="button"
                variant="ghost"
                size="xs"
                aria-label={isZh ? '清除搜索' : 'Clear search'}
                icon={<RiCloseLine size={12} aria-hidden="true" />}
                onClick={() => setSearch('')}
              />
            )}
          </div>

          {standalone ? (
            <>
              <CreateSkillDialog categories={categoryOptions} onCreated={openDetail} />
              <Button
                type="button"
                variant="secondary"
                size="md"
                onClick={() => setImportOpen(true)} data-testid="skills-import-btn"
              >{isZh ? '导入' : 'Import'}</Button>
              <Dropdown>
                <DropdownTrigger
                  render={
                    <IconButton
                      type="button"
                      variant="ghost"
                      size="md"
                      aria-label={isZh ? '更多操作' : 'More actions'}
                      data-testid="skills-more-menu"
                      icon={<RiMoreLine size={16} aria-hidden="true" />}
                    />
                  }
                />
                <DropdownContent
                  container={portalContainer}
                  placement="bottom-end"
                  positionerClassName="otv-od-positioner"
                >
                  <DropdownItem onClick={() => void installAllSkills('agents')}>
                    <RiDownload2Line size={14} aria-hidden="true" />
                    {isZh ? '同步全部到本机 Agent' : 'Sync all to local Agent'}
                  </DropdownItem>
                  <DropdownItem onClick={() => void installAllSkills('claude')}>
                    <RiDownload2Line size={14} aria-hidden="true" />
                    {isZh ? '同步全部到 Claude Code' : 'Sync all to Claude Code'}
                  </DropdownItem>
                  <DropdownItem onClick={() => void syncSkills()}>
                    <RiRefreshLine size={14} aria-hidden="true" />
                    {isZh ? '刷新技能目录' : 'Refresh catalog'}
                  </DropdownItem>
                </DropdownContent>
              </Dropdown>
            </>
          ) : (
            <IconButton
              type="button"
              variant="ghost"
              size="md"
              aria-label={t.app.refresh}
              icon={<RiRefreshLine size={15} aria-hidden="true" />}
              onClick={() => void refreshSkills()}
            />
          )}
        </div>
      </header>

      <div className="otv-featured-tabs" role="group" aria-label={isZh ? '技能分类' : 'Skill categories'}>
        {FILTER_GROUPS.map((item) => (
          <Button
            key={item.id}
            type="button"
            variant="plain"
            className="otv-skills-pill-btn"
            data-testid={`skills-cat-${item.id}`}
            data-active={group === item.id ? 'true' : undefined}
            aria-pressed={group === item.id}
            onClick={() => {
              setGroup(item.id);
              trackSkillMarketplaceAction('filter_category', { category: item.id });
            }}
          >
            {isZh ? item.zh : item.en}
          </Button>
        ))}
      </div>

      {skillsError && skills.length === 0 ? (
        <div className="otv-skills-empty">
          <span>{isZh ? '暂时无法加载技能目录' : 'Unable to load skills right now'}</span>
          <Button type="button" variant="secondary" size="sm" onClick={() => void refreshSkills()}>
            {isZh ? '重试' : 'Retry'}
          </Button>
        </div>
      ) : skillsLoading && !skillsLoaded ? (
        <div className="otv-skills-loading" aria-live="polite">
          <RiLoader4Line size={20} className="otv-spin" aria-hidden="true" />
        </div>
      ) : filteredSkills.length === 0 ? (
        <div className="otv-skills-empty">
          <span>{isZh ? '没有匹配的技能' : 'No matching skills'}</span>
          {(group !== 'all' || search) && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => {
                setGroup('all');
                setSearch('');
              }}
            >
              {isZh ? '查看全部' : 'Show all'}
            </Button>
          )}
        </div>
      ) : (
        <section className="otv-skills-grid" data-testid="skills-grid">
          {filteredSkills.map((skill) => {
            const title = isZh ? skill.titleZh : skill.titleEn;
            const summary = trimSentence(isZh ? skill.summaryZh : skill.summaryEn);
            const coverSrc = resolveSkillAssetUrl(skill.coverUrl);
            const showImg = Boolean(coverSrc && !failedCovers[skill.id]);

            return (
              <article
                key={skill.id}
                className="otv-skills-card"
                data-testid={`skill-card-${skill.id}`}
                data-skill-id={skill.id}
                data-disabled={skill.enabled || skill.origin === 'community' ? undefined : 'true'}
              >
                <div className="otv-skills-cover" data-testid={`skill-cover-${skill.id}`}>
                  {showImg && coverSrc ? (
                    <img
                      src={coverSrc}
                      alt={title}
                      className="otv-skills-cover-img"
                      loading="lazy"
                      decoding="async"
                      onError={() =>
                        setFailedCovers((prev) => ({ ...prev, [skill.id]: true }))
                      }
                    />
                  ) : (
                    <div className="otv-skills-cover-fallback">{title}</div>
                  )}
                  <Button
                    type="button"
                    variant="plain"
                    className="otv-skills-cover-hit"
                    aria-label={title}
                    data-testid={`skill-detail-btn-${skill.id}`}
                    onClick={() => void openDetail(skill)}
                  />
                  {skill.enabled && (
                    <Button
                      type="button"
                      variant="plain"
                      className="otv-skills-cover-cta"
                      aria-label={isZh ? `使用 ${title}` : `Use ${title}`}
                      data-testid={`skill-use-btn-${skill.id}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleUseSkill(skill);
                      }}
                    >
                      <span className={buttonClasses('primary', buttonSizes.sm)}>
                        {isZh ? '使用' : 'Use'}
                      </span>
                    </Button>
                  )}
                </div>

                <div className="otv-skills-copy">
                  <div className="otv-skills-copy-head">
                    <h2 className="otv-skills-card-title" title={title}>
                      <Button
                        type="button"
                        variant="plain"
                        className="otv-skills-title-btn"
                        onClick={() => void openDetail(skill)}
                      >
                        {title}
                      </Button>
                    </h2>
                    {skill.origin === 'community' ? (
                      <span className="otv-skills-state-quiet">{t.skillCatalog.community} · {skill.author?.name}</span>
                    ) : !skill.enabled ? (
                      <span className="otv-skills-state-quiet">{isZh ? '已停用' : 'Off'}</span>
                    ) : skill.origin === 'custom' ? (
                      <span className="otv-skills-state-quiet">{isZh ? '自定义' : 'Custom'}</span>
                    ) : (
                      <span className="otv-skills-slash-quiet">{skill.slashCommand}</span>
                    )}
                  </div>
                  {skill.updateState && <span className="otv-skills-state-quiet">{t.skillCatalog[skill.updateState]}</span>}
                  <p className="otv-skills-card-desc" title={summary}>
                    {summary}
                  </p>
                </div>
              </article>
            );
          })}
        </section>
      )}

      {/* Detail Dialog */}
      <dialog
        ref={detailDialogRef}
        className="otv-skills-dialog"
        aria-labelledby="skill-detail-dialog-title"
        data-testid="skill-detail-modal"
        onClose={closeDetail}
        onClick={(e) => {
          if (e.target === e.currentTarget) closeDetail();
        }}
      >
        <div className="otv-skills-dialog-header">
          <span className="otv-skills-dialog-header-title">
            {detailSkill ? (isZh ? detailSkill.titleZh : detailSkill.titleEn) : ''}
          </span>
          <IconButton
            type="button"
            variant="ghost"
            size="sm"
            aria-label={isZh ? '关闭' : 'Close'}
            icon={<RiCloseLine size={16} aria-hidden="true" />}
            onClick={closeDetail}
          />
        </div>

        {detailLoading && !detailSkill ? (
          <div className="otv-skills-loading" id="skill-detail-dialog-title">
            <RiLoader4Line size={20} className="otv-spin" aria-hidden="true" />
          </div>
        ) : (
          detailSkill && (
            <div className="otv-skills-dialog-body">
              <div className="otv-skills-detail-main">
                <div className="otv-skills-detail-cover" data-testid="skill-detail-cover">
                  {detailCoverSrc && !failedCovers[detailSkill.id] ? (
                    <img
                      src={detailCoverSrc}
                      alt={isZh ? detailSkill.titleZh : detailSkill.titleEn}
                      className="otv-skills-cover-img"
                    />
                  ) : (
                    <div className="otv-skills-cover-fallback">
                      {isZh ? detailSkill.titleZh : detailSkill.titleEn}
                    </div>
                  )}
                </div>

                <div className="otv-skills-guide" data-testid="skill-guide">
                  {community && isDetailInstalled && <p>{t.skillCatalog.local}</p>}
                  {detailSkill.updateState && <p>{t.skillCatalog[detailSkill.updateState]}</p>}
                  {community && (
                    <section className="otv-skills-guide-section">
                      <h3 className="otv-skills-guide-heading">{t.skillCatalog.community} · {detailSkill.author?.name}</h3>
                      <p>{t.skillCatalog.offline}</p>
                    </section>
                  )}
                  {((isZh
                    ? detailSkill.applicableScenariosZh
                    : detailSkill.applicableScenariosEn) ?? []).length > 0 && (
                    <section className="otv-skills-guide-section">
                      <h3 className="otv-skills-guide-heading">
                        {isZh ? '能帮你做什么' : 'What it helps with'}
                      </h3>
                      <ul className="otv-skills-guide-list">
                        {(isZh
                          ? detailSkill.applicableScenariosZh
                          : detailSkill.applicableScenariosEn
                        ).map((item) => (
                          <li key={item}>{item}</li>
                        ))}
                      </ul>
                    </section>
                  )}

                  <section className="otv-skills-guide-section">
                    <h3 className="otv-skills-guide-heading">
                      {isZh ? '怎么用' : 'How to use'}
                    </h3>
                    <ol className="otv-skills-steps">
                      <li>
                        <span className="otv-skills-step-num" aria-hidden="true">01</span>
                        <span>
                          {isZh ? (
                            <>
                              点击右侧「在对话中使用」，或在输入框输入{' '}
                              <code className="otv-skills-inline-code">{detailSkill.slashCommand}</code>{' '}
                              调用
                            </>
                          ) : (
                            <>
                              Click &ldquo;Use in chat&rdquo;, or type{' '}
                              <code className="otv-skills-inline-code">{detailSkill.slashCommand}</code>{' '}
                              in the composer
                            </>
                          )}
                        </span>
                      </li>
                      <li>
                        <span className="otv-skills-step-num" aria-hidden="true">02</span>
                        <span>
                          {isZh
                            ? '描述你的想法、剧本或附上参考素材，也可以直接复制下方示例发送'
                            : 'Share your idea, script, or reference assets, or copy the starter prompt below'}
                        </span>
                      </li>
                      <li>
                        <span className="otv-skills-step-num" aria-hidden="true">03</span>
                        <span>{boundaryOutcomeStep(detailSkill.executionBoundary, isZh)}</span>
                      </li>
                    </ol>
                  </section>

                  {(isZh ? detailSkill.starterPromptZh : detailSkill.starterPromptEn)?.trim() && (
                    <section className="otv-skills-guide-section">
                      <h3 className="otv-skills-guide-heading">
                        {isZh ? '试试这样说' : 'Try saying'}
                      </h3>
                      <div className="otv-skills-starter">
                        <p className="otv-skills-starter-text">
                          {isZh ? detailSkill.starterPromptZh : detailSkill.starterPromptEn}
                        </p>
                        <IconButton
                          type="button"
                          variant="ghost"
                          size="xs"
                          className="otv-skills-starter-copy"
                          aria-label={isZh ? '复制示例话术' : 'Copy starter prompt'}
                          icon={
                            copiedKey === 'starter' ? (
                              <RiCheckLine size={13} aria-hidden="true" />
                            ) : (
                              <RiFileCopyLine size={13} aria-hidden="true" />
                            )
                          }
                          onClick={() =>
                            void handleCopy(
                              'starter',
                              isZh ? detailSkill.starterPromptZh : detailSkill.starterPromptEn,
                            )
                          }
                        />
                      </div>
                    </section>
                  )}
                </div>

                <details
                  key={detailSkill.id}
                  className="otv-skills-source-details"
                  data-testid="skill-source-details"
                  onToggle={(e) => {
                    if (e.currentTarget.open) {
                      e.currentTarget.scrollIntoView({ behavior: 'smooth', block: 'start' });
                    }
                  }}
                >
                  <summary className="otv-skills-dev-summary">
                    {isZh
                      ? `查看原始提示词与文件（${detailTextFiles.length} 个文件）`
                      : `View prompt & source files (${detailTextFiles.length})`}
                  </summary>
                  <div className="otv-skills-source-body">
                    <div className="otv-skills-detail-tabs">
                      <div className="otv-skills-detail-tab-list" role="tablist">
                        {detailTextFiles.map((file) => {
                          const active = !rawMode && activeFilePath === file.path;
                          return (
                            <Button
                              key={file.path}
                              type="button"
                              variant="plain"
                              role="tab"
                              aria-selected={active}
                              className="otv-skills-detail-tab"
                              data-testid={`skill-file-tab-${file.path}`}
                              data-active={active ? 'true' : undefined}
                              onClick={() => void selectDetailFile(file.path)}
                            >
                              {formatTabFileLabel(file.path, isZh)}
                            </Button>
                          );
                        })}
                        <Button
                          type="button"
                          variant="plain"
                          role="tab"
                          aria-selected={rawMode}
                          className="otv-skills-detail-tab"
                          data-testid="skill-view-mode-raw"
                          data-active={rawMode ? 'true' : undefined}
                          onClick={() => setRawMode(true)}
                        >
                          {isZh ? '源码' : 'Source'}
                        </Button>
                      </div>
                      <div className="otv-skills-detail-tab-tools">
                        <IconButton
                          type="button"
                          variant="ghost"
                          size="xs"
                          aria-label={isZh ? '复制内容' : 'Copy content'}
                          icon={
                            copiedKey === 'file' ? (
                              <RiCheckLine size={13} aria-hidden="true" />
                            ) : (
                              <RiFileCopyLine size={13} aria-hidden="true" />
                            )
                          }
                          onClick={() => void handleCopy('file', activeFileContent)}
                        />
                      </div>
                    </div>

                    {fileLoading ? (
                      <div className="otv-skills-loading">
                        <RiLoader4Line size={18} className="otv-spin" aria-hidden="true" />
                      </div>
                    ) : community && isSkillRasterImagePath(activeFilePath) ? (
                      <img src={skillImageUrl(detailSkill.id, activeFilePath)} alt={activeFilePath} className="otv-skills-cover-img" />
                    ) : rawMode || activeFilePath.endsWith('.svg') ? (
                      <pre className="otv-code-block otv-skill-source-pre" data-testid="skill-source-code">{activeFileContent}</pre>
                    ) : (
                      <SkillMarkdownView content={activeFileContent} filePath={activeFilePath} />
                    )}
                  </div>
                </details>
              </div>

              <aside className="otv-skills-detail-side">
                <div className="otv-skills-detail-side-scroll">
                  <div className="otv-skills-eyebrow">
                    {isZh
                      ? CATEGORY_SHORT_LABELS[detailSkill.category].zh
                      : CATEGORY_SHORT_LABELS[detailSkill.category].en}{' '}
                    · {boundaryShortLabel(detailSkill.executionBoundary, isZh)}
                  </div>
                  <h2 className="otv-skills-detail-title" id="skill-detail-dialog-title">
                    {isZh ? detailSkill.titleZh : detailSkill.titleEn}
                  </h2>
                  <p className="otv-skills-detail-summary">
                    {isZh ? detailSkill.summaryZh : detailSkill.summaryEn}
                  </p>

                  <div className="otv-skills-divider" />

                  <div className="otv-skills-io">
                    <div>
                      <div className="otv-skills-io-label">{isZh ? '需要准备' : 'What to provide'}</div>
                      <div className="otv-skills-io-value">
                        {(isZh
                          ? detailSkill.requiredInputsZh
                          : detailSkill.requiredInputsEn
                        )
                          .slice(0, 2)
                          .join(isZh ? '；' : '; ') || '—'}
                      </div>
                    </div>
                    <div>
                      <div className="otv-skills-io-label">{isZh ? '你会得到' : 'What you get'}</div>
                      <div className="otv-skills-io-value">
                        {(isZh
                          ? detailSkill.expectedDeliverablesZh
                          : detailSkill.expectedDeliverablesEn
                        )
                          .slice(0, 2)
                          .join(isZh ? '；' : '; ') || '—'}
                      </div>
                    </div>
                  </div>
                </div>

                <div className="otv-skills-detail-actions">
                  <div className="otv-skills-detail-actions-row">
                    <Button
                      type="button"
                      variant="primary"
                      size="lg"
                      className="otv-skills-cta-primary"
                      disabled={!detailSkill.enabled}
                      onClick={() => handleUseSkill(detailSkill)}
                      data-testid="skill-detail-use-btn"
                    >
                      {isZh ? '在对话中使用' : 'Use in chat'}
                    </Button>
                    {standalone && (
                      <Dropdown>
                        <DropdownTrigger
                          render={
                            <IconButton
                              type="button"
                              variant="secondary"
                              size="lg"
                              aria-label={isZh ? '更多操作' : 'More options'}
                              data-testid="skill-detail-more-menu"
                              icon={<RiMoreLine size={16} aria-hidden="true" />}
                            />
                          }
                        />
                        <DropdownContent
                          container={detailDialogRef}
                          placement="bottom-end" positionMethod="fixed"
                          positionerClassName="otv-od-positioner"
                        >
                          <DropdownItem
                            disabled={installingId === `${detailSkill.id}:claude`}
                            onClick={() => void handleInstallOne(detailSkill, 'claude')}
                          >
                            {isZh ? '安装到 Claude Code' : 'Install to Claude Code'}
                          </DropdownItem>
                          <DropdownItem disabled={community && !detailSkill.enabled && !detailSkill.currentInstall} onClick={() => void handleToggleEnabled(detailSkill)}>
                            {detailSkill.enabled
                              ? isZh
                                ? '停用此技能'
                                : 'Disable skill'
                              : isZh
                                ? '重新启用'
                                : 'Enable skill'}
                          </DropdownItem>
                          {detailSkill.origin === 'custom' && (
                            <DropdownItem
                              onClick={() => void handleDeleteCustom(detailSkill)}
                            >
                              {isZh ? '删除自定义技能' : 'Delete custom skill'}
                            </DropdownItem>
                          )}
                        </DropdownContent>
                      </Dropdown>
                    )}
                  </div>
                  {standalone && (
                    <Button
                      type="button"
                      variant="secondary"
                      size="lg"
                      data-testid="skill-install"
                      loading={installingId === `${detailSkill.id}:agents`}
                      onClick={() => void handleInstallOne(detailSkill, 'agents')}
                    >
                      {detailSkill.overwriteHosts?.includes('agents') ? t.skillCatalog.overwrite
                        : community && !isDetailInstalled ? t.skillCatalog.install : isDetailInstalled
                        ? isZh
                          ? '重新同步到本机 Agent'
                          : 'Re-sync to local Agent'
                        : isZh
                          ? '安装到本机 Agent'
                          : 'Install to local Agent'}
                    </Button>
                  )}
                </div>
              </aside>
            </div>
          )
        )}
      </dialog>

      {confirmation}
      {/* Import Dialog */}
      {standalone && (
        <dialog
          ref={importDialogRef}
          className="otv-skills-dialog otv-skills-dialog--sm"
          aria-labelledby="skill-import-dialog-title"
          onClose={() => setImportOpen(false)}
          onClick={(e) => {
            if (e.target === e.currentTarget) setImportOpen(false);
          }}
        >
          <div className="otv-skills-import-body">
            <h2 className="otv-skills-import-title" id="skill-import-dialog-title">
              {isZh ? '导入本地技能' : 'Import local skill'}
            </h2>
            <div className="otv-skills-field">
              <label className="otv-skills-field-label" htmlFor="skill-import-dir">
                {isZh ? '包含 SKILL.md 的目录绝对路径' : 'Absolute directory path containing SKILL.md'}
              </label>
              <input
                id="skill-import-dir"
                type="text"
                className="otv-input"
                value={importDir}
                onChange={(e) => setImportDir(e.target.value)}
                placeholder="/Users/you/.agents/skills/my-skill"
              />
            </div>
            <div className="otv-skills-field">
              <span className="otv-skills-field-label">{isZh ? '分类' : 'Category'}</span>
              <SelectDropdown
                value={importCategory} options={categoryOptions}
                ariaLabel={isZh ? '分类' : 'Category'}
                menuStyle={{ minWidth: 'var(--anchor-width)', maxWidth: 'var(--anchor-width)' }}
                onValueChange={(v) => setImportCategory(v as SkillCategory)}
              />
            </div>
            <div className="otv-skills-import-footer">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setImportOpen(false)}
              >
                {isZh ? '取消' : 'Cancel'}
              </Button>
              <Button
                type="button"
                variant="primary"
                size="sm"
                disabled={!importDir.trim()}
                loading={importing}
                onClick={() => void handleImportSubmit()}
              >
                {isZh ? '导入' : 'Import'}
              </Button>
            </div>
          </div>
        </dialog>
      )}
    </div>
  );
}

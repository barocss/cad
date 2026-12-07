import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react';
import { createPortal } from 'react-dom';
import { prefixDoc, type StudioDoc } from '@barocss/cad-model/engine/doc';
import type { FriendlyError } from '@barocss/cad-model/engine/errors';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { ToolIconButton } from '@/components/ui/tool-button';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Icon } from './atoms';
import {
  ASSEMBLY_TEMPLATES,
  BUILT_IN,
  PARAMETRIC_TEMPLATES,
  fontTemplateProblem,
  removeTemplate,
  saveTemplate,
  savedTemplates,
  type StudioTemplateEntry,
} from '../app/templates';
import { ROBOT_SAMPLES, robotSampleFile, type RobotSample } from '../app/samples';
import { useExclusivePopover } from '../app/popoverBus';
import {
  TEMPLATE_CATEGORY_TABS,
  countTemplateCategories,
  filterTemplateGalleryItems,
  templateMetaForEntry,
  templateMetaForRobot,
  type TemplateGalleryCardMeta,
  type TemplateGalleryCategory,
} from './templateGalleryCatalog';
import { TemplatePreviewArtwork } from './TemplatePreviewArtwork';

interface TemplatePickerProps {
  inOverflow?: boolean;
  onCloseOverflow?: () => void;
  doc: StudioDoc;
  state: {
    templatesOpen: boolean;
    setTemplatesOpen: Dispatch<SetStateAction<boolean>>;
    templateName: string;
    setTemplateName: Dispatch<SetStateAction<string>>;
  };
  onTemplate(doc: StudioDoc, focus: HTMLElement | null, title?: string): void;
  open(file: File): Promise<boolean | void>;
  onNotice(notice: FriendlyError): void;
}

type GalleryActionItem = TemplateGalleryCardMeta & (
  | { kind: 'lazy'; entry: StudioTemplateEntry }
  | { kind: 'saved'; savedDoc: StudioDoc }
  | { kind: 'robot'; sample: RobotSample }
);

function finalizeTemplateDoc(doc: StudioDoc): StudioDoc {
  const hasExplicitOutputs = Object.keys(doc.outputs ?? {}).length > 0;
  return hasExplicitOutputs ? doc : { ...doc, outputs: prefixDoc(doc, doc.nodes.length).outputs };
}

export function TemplatePicker({
  doc,
  state,
  onTemplate,
  open,
  onNotice: setToast,
  inOverflow,
  onCloseOverflow,
}: TemplatePickerProps) {
  const { templatesOpen, setTemplatesOpen, templateName, setTemplateName } = state;
  const [category, setCategory] = useState<TemplateGalleryCategory>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [savedRevision, setSavedRevision] = useState(0);

  const originFocus = useRef<HTMLElement | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const focusOnOpen = useRef(false);

  useExclusivePopover('templates', templatesOpen && !inOverflow, () => setTemplatesOpen(false));

  useEffect(() => {
    if (inOverflow) return () => setTemplatesOpen(false);
  }, [inOverflow, setTemplatesOpen]);

  // Reset search & category whenever the gallery opens fresh so users always start with the full catalog.
  useEffect(() => {
    if (templatesOpen) {
      setCategory('all');
      setSearchQuery('');
      setSavedRevision(v => v + 1);
    }
  }, [templatesOpen]);

  useLayoutEffect(() => {
    if (!templatesOpen) return;
    if (focusOnOpen.current) {
      focusOnOpen.current = false;
      panel.current?.querySelector<HTMLElement>('button[role="menuitem"]:not([disabled])')?.focus();
      return;
    }
    if (!inOverflow) {
      searchInput.current?.focus();
    }
  }, [templatesOpen, inOverflow]);

  const closeGallery = (restoreFocus = false) => {
    setTemplatesOpen(false);
    if (restoreFocus && !inOverflow) {
      queueMicrotask(() => originFocus.current?.focus());
    }
  };

  const openLazyTemplate = (entry: StudioTemplateEntry) => {
    const built = finalizeTemplateDoc(entry.doc());
    onTemplate(built, originFocus.current, entry.name);
    setTemplatesOpen(false);
    onCloseOverflow?.();
  };

  const openSavedTemplate = (name: string, savedDoc: StudioDoc) => {
    onTemplate(finalizeTemplateDoc(savedDoc), originFocus.current, name);
    setTemplatesOpen(false);
    onCloseOverflow?.();
  };

  const openRobotSample = (sample: RobotSample) => {
    setTemplatesOpen(false);
    onCloseOverflow?.();
    void robotSampleFile(sample).then(open, e => setToast({
      title: 'Could not open the sample',
      hint: e instanceof Error ? e.message : String(e),
      detail: '',
    }));
  };

  const allItems = useMemo<readonly GalleryActionItem[]>(() => {
    void savedRevision;
    const parametric: GalleryActionItem[] = PARAMETRIC_TEMPLATES.map(entry => ({
      ...templateMetaForEntry(entry.name, entry.description, 'parametric'),
      kind: 'lazy',
      entry,
    }));
    const assemblies: GalleryActionItem[] = ASSEMBLY_TEMPLATES.map(entry => ({
      ...templateMetaForEntry(entry.name, entry.description, 'assemblies'),
      kind: 'lazy',
      entry,
    }));
    const robots: GalleryActionItem[] = ROBOT_SAMPLES.map(sample => ({
      ...templateMetaForRobot(sample.id, sample.title, sample.about),
      kind: 'robot',
      sample,
    }));
    const builtIn: GalleryActionItem[] = BUILT_IN.map(entry => ({
      ...templateMetaForEntry(entry.name, entry.description, 'starters'),
      kind: 'lazy',
      entry,
    }));
    const saved: GalleryActionItem[] = savedTemplates().map(entry => ({
      ...templateMetaForEntry(entry.name, 'Saved locally in this browser', 'starters'),
      id: `saved:${entry.name}`,
      kind: 'saved',
      savedDoc: entry.doc,
    }));
    return [...parametric, ...assemblies, ...robots, ...builtIn, ...saved];
  }, [savedRevision, templatesOpen]);

  const categoryCounts = useMemo(() => countTemplateCategories(allItems), [allItems]);
  const filteredItems = useMemo(
    () => filterTemplateGalleryItems(allItems, category, searchQuery),
    [allItems, category, searchQuery],
  );

  const button = (
    <ToolIconButton
      state={templatesOpen ? 'on' : 'idle'}
      className={inOverflow ? undefined : 'tool-labeled'}
      aria-label="New from a template"
      aria-haspopup="menu"
      aria-expanded={templatesOpen}
      data-tip="Templates"
      data-tip-desc="Browse visual gallery of parametric parts, engineering assemblies, robots, and saved templates"
      onPointerDown={() => { originFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; }}
      onClick={event => {
        focusOnOpen.current = event.detail === 0;
        if (event.detail === 0) originFocus.current = event.currentTarget;
        setTemplatesOpen(value => !value);
      }}
    >
      <Icon name="library_add" />
      {!inOverflow && <span className="tool-label">Templates</span>}
    </ToolIconButton>
  );

  const galleryModal = templatesOpen ? (
    <div
      className="tpl-gallery-backdrop"
      onMouseDown={event => {
        if (event.target === event.currentTarget) closeGallery(true);
      }}
      onKeyDown={event => {
        if (event.key === 'Escape') {
          if (inOverflow) {
            setTemplatesOpen(false);
            return;
          }
          event.stopPropagation();
          closeGallery(true);
          return;
        }
        if (inOverflow) event.stopPropagation();
      }}
    >
      <div
        ref={panel}
        className="card tpl-gallery-dialog"
        role="menu"
        aria-label="Templates"
        aria-modal="true"
      >
        <div className="tpl-gallery-head">
          <div className="tpl-gallery-title-group">
            <span className="tpl-gallery-icon">
              <Icon name="library_add" small />
            </span>
            <div>
              <h2 className="tpl-gallery-title">Templates</h2>
              <p className="tpl-gallery-sub">
                Choose a parametric part, engineering assembly, or robot mechanism to start modeling.
              </p>
            </div>
          </div>

          <div className="tpl-gallery-head-right">
            <div className="tpl-gallery-search">
              <Icon name="search" small />
              <input
                ref={searchInput}
                type="text"
                className="tpl-gallery-search-input"
                aria-label="Search templates"
                placeholder="Search flange, piping, robot…"
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Escape' && searchQuery) {
                    e.stopPropagation();
                    setSearchQuery('');
                    return;
                  }
                  if (e.key !== 'Escape') e.stopPropagation();
                }}
              />
              {searchQuery && (
                <button
                  type="button"
                  className="tpl-gallery-search-clear"
                  aria-label="Clear template search"
                  onClick={() => {
                    setSearchQuery('');
                    searchInput.current?.focus();
                  }}
                >
                  <Icon name="close" small />
                </button>
              )}
            </div>
            <button
              type="button"
              className="tool tiny tpl-gallery-close"
              aria-label="Close templates"
              title="Close (Esc)"
              onClick={() => closeGallery(true)}
            >
              <Icon name="close" small />
            </button>
          </div>
        </div>

        <div className="tpl-gallery-tabs" role="tablist" aria-label="Template categories">
          {TEMPLATE_CATEGORY_TABS.map(tab => {
            const active = category === tab.id;
            const count = categoryCounts[tab.id];
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                className={'tpl-gallery-tab' + (active ? ' active' : '')}
                onClick={() => setCategory(tab.id)}
              >
                <span>{tab.label}</span>
                <span className="tpl-gallery-tab-count">{count}</span>
              </button>
            );
          })}
        </div>

        <div className="tpl-gallery-body">
          {filteredItems.length === 0 ? (
            <div className="tpl-gallery-empty">
              <p>No templates match “{searchQuery.trim()}”.</p>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setSearchQuery('');
                  setCategory('all');
                  searchInput.current?.focus();
                }}
              >
                Show all templates
              </Button>
            </div>
          ) : (
            <div className="tpl-gallery-grid">
              {filteredItems.map(item => {
                const actionLabel = item.kind === 'robot'
                  ? `Open sample ${item.name}`
                  : `New from ${item.name}`;
                const handleOpen = () => {
                  if (item.kind === 'lazy') openLazyTemplate(item.entry);
                  else if (item.kind === 'saved') openSavedTemplate(item.name, item.savedDoc);
                  else openRobotSample(item.sample);
                };
                return (
                  <div key={item.id} className="tpl-card">
                    <button
                      type="button"
                      role="menuitem"
                      className="tpl-card-btn"
                      aria-label={actionLabel}
                      title={item.description || item.name}
                      onClick={handleOpen}
                    >
                      <div className="tpl-card-thumb">
                        <TemplatePreviewArtwork kind={item.previewKind} />
                        <span className="tpl-card-badge">{item.primaryBadge}</span>
                      </div>
                      <div className="tpl-card-meta">
                        <div className="tpl-card-head">
                          <span className="tpl-card-name">{item.name}</span>
                        </div>
                        <p className="tpl-card-desc">{item.description}</p>
                        {item.secondaryBadge && (
                          <span className="tpl-card-tag">{item.secondaryBadge}</span>
                        )}
                      </div>
                    </button>
                    {item.kind === 'saved' && (
                      <ToolIconButton
                        size="tiny"
                        className="tpl-card-remove"
                        aria-label={`Remove template ${item.name}`}
                        title={`Remove ${item.name}`}
                        onClick={event => {
                          event.stopPropagation();
                          removeTemplate(item.name);
                          setSavedRevision(v => v + 1);
                          setTemplatesOpen(false);
                        }}
                      >
                        <Icon name="close" small />
                      </ToolIconButton>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="tpl-gallery-footer">
          <span className="tpl-gallery-footer-label">Save current part as template</span>
          <div className="tpl-gallery-save-form">
            <Input
              className="kv-input"
              aria-label="Template name"
              placeholder="Keep this part as…"
              value={templateName}
              onChange={e => setTemplateName(e.target.value)}
              onKeyDown={e => {
                if (e.key !== 'Escape') e.stopPropagation();
              }}
            />
            <Button
              variant="ghost"
              size="sm"
              aria-label="Save as a template"
              disabled={!templateName.trim()}
              onClick={() => {
                if (saveTemplate(templateName.trim(), doc)) {
                  setToast({ title: 'Template saved', hint: `“${templateName.trim()}” is in Templates, in this browser.`, detail: '' });
                } else {
                  setToast({ title: 'Could not save the template', hint: fontTemplateProblem(doc) ?? 'This browser would not keep it (private mode or no room).', detail: '' });
                }
                setTemplateName('');
                setSavedRevision(v => v + 1);
                setTemplatesOpen(false);
              }}
            >
              Save template
            </Button>
          </div>
        </div>
      </div>
    </div>
  ) : null;

  return (
    <span className="tpl-anchor">
      {inOverflow ? (
        <DropdownMenuItem asChild className="p-0" textValue="New from a template" onSelect={event => event.preventDefault()}>
          {button}
        </DropdownMenuItem>
      ) : button}
      {galleryModal && (typeof document !== 'undefined'
        ? createPortal(galleryModal, document.body)
        : galleryModal)}
    </span>
  );
}

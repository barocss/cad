import { useEffect, useLayoutEffect, useRef, type Dispatch, type SetStateAction } from 'react';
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
import { ROBOT_SAMPLES, robotSampleFile } from '../app/samples';
import { useExclusivePopover } from '../app/popoverBus';

interface TemplatePickerProps {
  inOverflow?: boolean;
  doc: StudioDoc;
  state: { templatesOpen: boolean; setTemplatesOpen: Dispatch<SetStateAction<boolean>>; templateName: string; setTemplateName: Dispatch<SetStateAction<string>> };
  onTemplate(doc: StudioDoc, focus: HTMLElement | null, title?: string): void;
  open(file: File): Promise<void>;
  onNotice(notice: FriendlyError): void;
}

function finalizeTemplateDoc(doc: StudioDoc): StudioDoc {
  const hasExplicitOutputs = Object.keys(doc.outputs ?? {}).length > 0;
  return hasExplicitOutputs ? doc : { ...doc, outputs: prefixDoc(doc, doc.nodes.length).outputs };
}

export function TemplatePicker({ doc, state, onTemplate, open, onNotice: setToast, inOverflow }: TemplatePickerProps) {
  const { templatesOpen, setTemplatesOpen, templateName, setTemplateName } = state;
  const originFocus = useRef<HTMLElement | null>(null);
  const panel = useRef<HTMLDivElement>(null), focusOnOpen = useRef(false);
  useExclusivePopover('templates', templatesOpen && !inOverflow, () => setTemplatesOpen(false));

  useEffect(() => {
    if (inOverflow) return () => setTemplatesOpen(false);
  }, [inOverflow, setTemplatesOpen]);

  useLayoutEffect(() => {
    if (templatesOpen && inOverflow && focusOnOpen.current) {
      focusOnOpen.current = false;
      panel.current?.querySelector<HTMLElement>('button[role="menuitem"]:not([disabled])')?.focus();
    }
  }, [templatesOpen, inOverflow]);

  const openLazyTemplate = (entry: StudioTemplateEntry) => {
    const built = finalizeTemplateDoc(entry.doc());
    onTemplate(built, originFocus.current, entry.name);
    setTemplatesOpen(false);
  };

  const button = (
    <ToolIconButton
      className={inOverflow ? undefined : 'tool-labeled'}
      state={templatesOpen ? 'on' : 'idle'}
      aria-label="New from a template"
      aria-haspopup="menu"
      aria-expanded={templatesOpen}
      data-tip="Templates"
      data-tip-desc="Start from parametric parts, engineering assemblies, or saved templates"
      onPointerDown={() => { originFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; }}
      onClick={event => {
        focusOnOpen.current = event.detail === 0;
        if (event.detail === 0) originFocus.current = event.currentTarget;
        setTemplatesOpen(value => !value);
      }}
    >
      <Icon name="library_add" small={!inOverflow} />
      {!inOverflow && <span>Templates</span>}
    </ToolIconButton>
  );

  return (
    <span className="tpl-anchor">
      {inOverflow ? (
        <DropdownMenuItem asChild className="p-0" textValue="New from a template" onSelect={event => event.preventDefault()}>
          {button}
        </DropdownMenuItem>
      ) : button}
      {templatesOpen && (
        <div
          ref={panel}
          className="card templates"
          role="menu"
          aria-label="Templates"
          style={{ maxHeight: '72vh', overflowY: 'auto', minWidth: 268 }}
          onKeyDown={inOverflow ? event => event.stopPropagation() : undefined}
        >
          <div className="card-title">NEW FROM A TEMPLATE</div>
          {BUILT_IN.map(t => (
            <div key={t.name} className="tpl-row">
              <Button
                variant="ghost"
                size="sm"
                className="justify-start"
                role="menuitem"
                aria-label={`New from ${t.name}`}
                title={t.description}
                onClick={() => openLazyTemplate(t)}
              >
                {t.name}
              </Button>
            </div>
          ))}
          {savedTemplates().map(t => (
            <div key={'own:' + t.name} className="tpl-row">
              <Button
                variant="ghost"
                size="sm"
                className="justify-start"
                role="menuitem"
                aria-label={`New from ${t.name}`}
                onClick={() => {
                  onTemplate(finalizeTemplateDoc(t.doc), originFocus.current, t.name);
                  setTemplatesOpen(false);
                }}
              >
                {t.name}
              </Button>
              <ToolIconButton
                size="tiny"
                aria-label={`Remove template ${t.name}`}
                onClick={() => { removeTemplate(t.name); setTemplatesOpen(false); }}
              >
                <Icon name="close" small />
              </ToolIconButton>
            </div>
          ))}

          <div className="card-title mt-1">PARAMETRIC ENGINEERING PARTS</div>
          {PARAMETRIC_TEMPLATES.map(t => (
            <div key={'param:' + t.name} className="tpl-row">
              <Button
                variant="ghost"
                size="sm"
                className="justify-start"
                role="menuitem"
                aria-label={`New from ${t.name}`}
                title={t.description}
                onClick={() => openLazyTemplate(t)}
              >
                {t.name}
              </Button>
            </div>
          ))}

          <div className="card-title mt-1">ENGINEERING ASSEMBLIES</div>
          {ASSEMBLY_TEMPLATES.map(t => (
            <div key={'asm:' + t.name} className="tpl-row">
              <Button
                variant="ghost"
                size="sm"
                className="justify-start"
                role="menuitem"
                aria-label={`New from ${t.name}`}
                title={t.description}
                onClick={() => openLazyTemplate(t)}
              >
                {t.name}
              </Button>
            </div>
          ))}

          {ROBOT_SAMPLES.length > 0 && <div className="card-title mt-1" aria-label="Samples">SAMPLES · ROBOTS</div>}
          {ROBOT_SAMPLES.map(r => (
            <div key={'sample:' + r.id} className="tpl-row">
              <Button
                variant="ghost"
                size="sm"
                className="justify-start"
                role="menuitem"
                aria-label={`Open sample ${r.title}`}
                title={r.about}
                onClick={() => {
                  setTemplatesOpen(false);
                  void robotSampleFile(r).then(open, e => setToast({
                    title: 'Could not open the sample',
                    hint: e instanceof Error ? e.message : String(e),
                    detail: '',
                  }));
                }}
              >
                {r.title}
              </Button>
            </div>
          ))}

          <div className="tpl-row add">
            <Input
              className="kv-input"
              aria-label="Template name"
              placeholder="Keep this part as…"
              value={templateName}
              onChange={e => setTemplateName(e.target.value)}
              onKeyDown={e => e.stopPropagation()}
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
                setTemplatesOpen(false);
              }}
            >
              Save
            </Button>
          </div>
        </div>
      )}
    </span>
  );
}

// Inline floating AI Drawing Copilot bar at the top of .dw-canvas: Auto-Dim, Fix Issues, AI GD&T & Review.
import { Icon } from '../atoms';

export interface DrawingAiContext {
  sheetName: string;
  dimensionCount: number;
  issueCodes: readonly string[];
  issueMessages?: readonly string[];
  scopeKind?: 'part' | 'assembly';
}

function summarizeDrawingContext(ctx: DrawingAiContext): string {
  const uniqueCodes = [...new Set(ctx.issueCodes)];
  const issuesSummary = uniqueCodes.length > 0 ? uniqueCodes.join(', ') : 'none';
  const dimWord = ctx.dimensionCount === 1 ? 'dimension' : 'dimensions';
  const scopeNote = ctx.scopeKind === 'assembly' ? ' (assembly scope)' : '';
  return `Sheet: ${ctx.sheetName}${scopeNote} · ${ctx.dimensionCount} ${dimWord} · Open issue codes: ${issuesSummary}`;
}

export function buildDrawingAutoDimPrompt(ctx: DrawingAiContext): string {
  return [
    `Lay out and auto-dimension this drawing (${summarizeDrawingContext(ctx)}).`,
    'Ensure overall sizes, key steps, hole positions, and callouts are cleanly placed without overlaps, keeping existing authored controls.',
  ].join('\n');
}

export function buildDrawingFixIssuesPrompt(ctx: DrawingAiContext): string {
  const details = ctx.issueMessages?.length
    ? `\nOpen issues:\n${ctx.issueMessages.slice(0, 6).map(m => `- ${m}`).join('\n')}`
    : '';
  return [
    `Fix the open drawing issues (${summarizeDrawingContext(ctx)}).${details}`,
    'Resolve overlaps, missing dimensions, lost references, and datum/tolerance warnings while preserving intentional controls.',
  ].join('\n');
}

export function buildDrawingGdtReviewPrompt(ctx: DrawingAiContext): string {
  return [
    `Review this engineering drawing for GD&T, datums, and manufacturing completeness (${summarizeDrawingContext(ctx)}).`,
    'Suggest datum scheme (A/B/C), critical geometric tolerances (flatness, perpendicularity, position, concentricity), and any missing inspection callouts.',
  ].join('\n');
}

export interface DrawingAiCopilotBarProps {
  context: DrawingAiContext;
  canAutoDimension: boolean;
  canFixIssues: boolean;
  issueCount: number;
  busy?: boolean;
  onAutoDimension(): void;
  onFixIssues(): void;
  onAskDrawingAi?(prompt: string): void;
}

export function DrawingAiCopilotBar({
  context,
  canAutoDimension,
  canFixIssues,
  issueCount,
  busy = false,
  onAutoDimension,
  onFixIssues,
  onAskDrawingAi,
}: DrawingAiCopilotBarProps) {
  const clean = issueCount === 0;
  const issueWord = issueCount === 1 ? 'Issue' : 'Issues';
  const autoDimAiOnly = !canAutoDimension && !!onAskDrawingAi;

  return (
    <div className="card dw-ai-bar" role="toolbar" aria-label="AI Drawing actions">
      <div className="dw-ai-group" data-ai-group="primary">
        <button
          type="button"
          className="dw-ai-btn font-semibold"
          data-ai-action="auto-dim"
          data-ai-tier="primary"
          disabled={busy || (!canAutoDimension && !autoDimAiOnly)}
          aria-label={autoDimAiOnly ? 'Ask AI to Auto-Dim' : 'Auto-Dim'}
          data-tip={autoDimAiOnly ? 'Ask AI to Auto-Dim' : 'Auto-Dim'}
          data-tip-desc={
            autoDimAiOnly
              ? 'Built-in Auto-Dim requires part scope; ask AI for layout and dimensioning'
              : 'Automatically lay out views and place key dimensions while keeping your authored controls'
          }
          onClick={() => {
            if (canAutoDimension) onAutoDimension();
            else if (onAskDrawingAi) onAskDrawingAi(buildDrawingAutoDimPrompt(context));
          }}
        >
          <Icon name="straighten" small />
          <span>Auto-Dim</span>
        </button>
        {canAutoDimension && onAskDrawingAi && (
          <button
            type="button"
            className="dw-ai-btn dw-ai-sub opacity-80 hover:opacity-100"
            data-ai-action="auto-dim-ai"
            data-ai-tier="secondary"
            disabled={busy}
            aria-label="Ask AI for layout & dimensioning"
            data-tip="Ask AI to lay out & dimension"
            data-tip-desc="Open Drawing AI Copilot to review layout and suggest dimensions"
            onClick={() => onAskDrawingAi(buildDrawingAutoDimPrompt(context))}
          >
            <Icon name="lightbulb" small />
            <span>AI</span>
          </button>
        )}
      </div>

      <span className="dw-ai-sep" aria-hidden="true" />

      <div className="dw-ai-group">
        {clean ? (
          <button
            type="button"
            className="dw-ai-btn clean"
            data-ai-action="fix-issues"
            disabled
            aria-label="0 drawing issues"
            data-tip="No drawing issues"
          >
            <Icon name="check_circle" small />
            <span>✓ 0 Issues</span>
          </button>
        ) : canFixIssues ? (
          <>
            <button
              type="button"
              className="dw-ai-btn warn font-semibold"
              data-ai-action="fix-issues"
              data-ai-tier="primary"
              disabled={busy}
              aria-label={`Fix ${issueCount} ${issueWord}`}
              data-tip={`Fix ${issueCount} ${issueWord}`}
              data-tip-desc="Apply available automated fixes to the drawing"
              onClick={onFixIssues}
            >
              <Icon name="healing" small />
              <span>Fix</span>
              <span className="dw-ai-badge">{issueCount}</span>
              <span>{issueWord}</span>
            </button>
            {onAskDrawingAi && (
              <button
                type="button"
                className="dw-ai-btn dw-ai-sub opacity-80 hover:opacity-100"
                data-ai-action="ask-ai-fix"
                data-ai-tier="secondary"
                disabled={busy}
                aria-label="Ask AI to fix issues"
                data-tip="Ask AI to fix"
                data-tip-desc="Send open drawing issues to AI Copilot for guided repair"
                onClick={() => onAskDrawingAi(buildDrawingFixIssuesPrompt(context))}
              >
                <Icon name="chat" small />
                <span>Ask AI</span>
              </button>
            )}
          </>
        ) : (
          <button
            type="button"
            className="dw-ai-btn warn"
            data-ai-action="ask-ai-fix"
            disabled={busy || !onAskDrawingAi}
            aria-label={`Ask AI to fix ${issueCount} ${issueWord}`}
            data-tip="Ask AI to fix"
            data-tip-desc="Remaining issues need manual or AI-assisted fixes"
            onClick={() => onAskDrawingAi?.(buildDrawingFixIssuesPrompt(context))}
          >
            <Icon name="warning" small />
            <span>Ask AI to fix</span>
            <span className="dw-ai-badge">{issueCount}</span>
          </button>
        )}
      </div>

      <span className="dw-ai-sep" aria-hidden="true" />

      <button
        type="button"
        className="dw-ai-btn dw-ai-sub opacity-85 hover:opacity-100"
        data-ai-action="gdt-review"
        data-ai-tier="secondary"
        disabled={busy || !onAskDrawingAi}
        aria-label="AI GD&T & Review"
        data-tip="AI GD&T & Review"
        data-tip-desc="Open Drawing AI Copilot to review datums, GD&T callouts, and tolerances"
        onClick={() => onAskDrawingAi?.(buildDrawingGdtReviewPrompt(context))}
      >
        <Icon name="chat" small />
        <span>AI GD&amp;T &amp; Review</span>
      </button>
    </div>
  );
}

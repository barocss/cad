import { useEffect, useRef, useState, type CSSProperties, type FormEvent, type KeyboardEvent } from 'react';
import {
  formatSpatialPinPlaceholder,
  formatSpatialPinPrompt,
  spatialPinContextChips,
  type SpatialPin,
  type SpatialPinChatChip,
} from '../app/spatialPins';
import { Icon, Kbd } from './atoms';

import { Button } from '@/components/ui/button';
import { ToolIconButton } from '@/components/ui/tool-button';
export interface SpatialPinSubmitPayload {
  readonly rawText: string;
  readonly prompt: string;
  readonly includeViewport: boolean;
  readonly pins: readonly SpatialPin[];
  readonly chips: readonly SpatialPinChatChip[];
}

export interface SpatialPinPromptProps {
  open: boolean;
  pins: readonly SpatialPin[];
  activePin: SpatialPin | null;
  canPinSelection?: boolean;
  captureViewportAvailable?: boolean;
  defaultIncludeViewport?: boolean;
  defaultText?: string;
  onPinSelection?(): void;
  onSelectPin?(pin: SpatialPin): void;
  onRemovePin(index: number): void;
  onClearPins(): void;
  onSubmit(payload: SpatialPinSubmitPayload): void;
  onClose(): void;
}

export function buildSpatialPinSubmission(
  rawText: string,
  pins: readonly SpatialPin[],
  includeViewport: boolean,
): SpatialPinSubmitPayload | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;
  return {
    rawText: trimmed,
    prompt: formatSpatialPinPrompt(trimmed, pins),
    includeViewport,
    pins: [...pins],
    chips: spatialPinContextChips(pins),
  };
}

export function SpatialPinPrompt({
  open,
  pins,
  activePin,
  canPinSelection = false,
  captureViewportAvailable = true,
  defaultIncludeViewport = true,
  defaultText = '',
  onPinSelection,
  onSelectPin,
  onRemovePin,
  onClearPins,
  onSubmit,
  onClose,
}: SpatialPinPromptProps) {
  const [text, setText] = useState(defaultText);
  const [includeViewport, setIncludeViewport] = useState(defaultIncludeViewport);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      inputRef.current?.focus();
    }
  }, [open, activePin?.index]);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const payload = buildSpatialPinSubmission(
      text,
      pins,
      captureViewportAvailable ? includeViewport : false,
    );
    if (!payload) return;
    setText('');
    onSubmit(payload);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    }
  };

  const anchor = activePin?.anchor;
  const dialogStyle: CSSProperties | undefined = anchor
    ? {
      left: `clamp(210px, ${Math.round(anchor.x)}px, calc(100% - 210px))`,
      top: `clamp(72px, ${Math.round(anchor.y + 18)}px, calc(100% - 170px))`,
    }
    : undefined;

  const placeholder = formatSpatialPinPlaceholder(activePin, pins);

  return (
    <>
      {pins.some(pin => pin.anchor) && (
        <div className="spatial-pin-markers" aria-hidden={false}>
          {pins.map(pin => pin.anchor ? (
            <button
              key={pin.index}
              type="button"
              className={'spatial-pin-marker' + (activePin?.index === pin.index ? ' active' : '')}
              style={{ left: pin.anchor.x, top: pin.anchor.y }}
              aria-label={`Spatial pin #${pin.index}: ${pin.label}`}
              title={`#${pin.index} ${pin.label} — click to ask AI`}
              onClick={() => onSelectPin?.(pin)}
            >
              #{pin.index}
            </button>
          ) : null)}
        </div>
      )}

      {pins.length > 0 && (
        <div className="card spatial-pin-strip" role="group" aria-label="Spatial pins">
          <span className="spatial-pin-strip-head">
            <Icon name="push_pin" small />
          </span>
          {pins.map(pin => (
            <span
              key={pin.index}
              className={'spatial-pin-chip' + (activePin?.index === pin.index ? ' active' : '')}
            >
              <button
                type="button"
                className="spatial-pin-chip-select"
                aria-label={`Focus pin #${pin.index} (${pin.label})`}
                onClick={() => onSelectPin?.(pin)}
              >
                <span className="spatial-pin-badge">#{pin.index}</span>
                <span className="mono">{pin.label}</span>
              </button>
              <button
                type="button"
                className="spatial-pin-chip-remove"
                aria-label={`Remove pin #${pin.index}`}
                title={`Remove #${pin.index}`}
                onClick={() => onRemovePin(pin.index)}
              >
                <Icon name="close" small />
              </button>
            </span>
          ))}
          {pins.length > 1 && (
            <button
              type="button"
              className="ghost tiny spatial-pin-clear"
              aria-label="Clear all spatial pins"
              onClick={onClearPins}
            >
              Clear
            </button>
          )}
        </div>
      )}

      {open && (
        <section
          className={'card spatial-pin-prompt' + (anchor ? ' anchored' : '')}
          style={dialogStyle}
          role="dialog"
          aria-label="Ask AI inline"
          onKeyDown={handleKeyDown}
        >
          <div className="spatial-pin-prompt-head">
            <span className="card-title">
              <Icon name="push_pin" small />
              ASK AI
            </span>
            {activePin && (
              <span className="spatial-pin-target mono">
                #{activePin.index} · {activePin.label}
              </span>
            )}
            <span className="grow" />
            {canPinSelection && onPinSelection && (
              <Button
                type="button"
                variant="outline" size="xs"
                aria-label="Pin current selection"
                onClick={onPinSelection}
              >
                + Pin selection
              </Button>
            )}
            <ToolIconButton
              type="button"
              size="tiny"
              aria-label="Dismiss inline AI prompt"
              title="Dismiss (Esc)"
              onClick={onClose}
            >
              <Icon name="close" small />
            </ToolIconButton>
          </div>

          <form className="spatial-pin-form" onSubmit={handleSubmit}>
            <input
              ref={inputRef}
              type="text"
              className="spatial-pin-input"
              aria-label="Inline AI prompt"
              placeholder={placeholder}
              value={text}
              onChange={event => setText(event.target.value)}
              onKeyDown={event => {
                if (event.key === 'Escape') {
                  event.preventDefault();
                  event.stopPropagation();
                  onClose();
                  return;
                }
                event.stopPropagation();
              }}
            />
            {captureViewportAvailable && (
              <button
                type="button"
                className={'tool small spatial-pin-snap' + (includeViewport ? ' on' : '')}
                aria-label="Attach live viewport snapshot"
                aria-pressed={includeViewport}
                title={includeViewport ? 'Live viewport snapshot will be attached' : 'Attach a live viewport snapshot'}
                onClick={() => setIncludeViewport(value => !value)}
              >
                <Icon name="photo_camera" small />
              </button>
            )}
            <Button
              type="submit"
              variant="default" size="xs" className="primary"
              disabled={!text.trim()}
            >
              Send
            </Button>
          </form>

          <div className="spatial-pin-footer muted">
            <span><Kbd>↵</Kbd> send to Chat{captureViewportAvailable && includeViewport ? ' with viewport snapshot' : ''}</span>
            <span><Kbd>Esc</Kbd> dismiss</span>
          </div>
        </section>
      )}
    </>
  );
}

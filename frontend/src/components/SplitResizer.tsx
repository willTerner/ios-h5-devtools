import { useEffect, useRef, useState } from 'preact/hooks';
import { useTranslation } from 'react-i18next';

function clampWidth(value: number, min: number, max: number): number {
  return Math.round(Math.min(max, Math.max(min, value)));
}

/**
 * Persist and manage a resizable panel width in localStorage.
 */
export function useResizableWidth(
  storageKey: string,
  defaultWidth: number,
  min: number,
  max: number,
) {
  const [width, setWidthState] = useState<number>(() => {
    try {
      const raw = localStorage.getItem(storageKey);
      if (raw !== null) {
        const parsed = Number(raw);
        if (Number.isFinite(parsed)) {
          return clampWidth(parsed, min, max);
        }
      }
    } catch {
      // Ignore storage access errors in restricted contexts
    }
    return clampWidth(defaultWidth, min, max);
  });

  const setWidth = (next: number) => {
    setWidthState(clampWidth(next, min, max));
  };

  const commitWidth = (next: number) => {
    const clamped = clampWidth(next, min, max);
    setWidthState(clamped);
    try {
      localStorage.setItem(storageKey, String(clamped));
    } catch {
      // Ignore storage write errors
    }
  };

  const resetWidth = () => {
    const clampedDefault = clampWidth(defaultWidth, min, max);
    setWidthState(clampedDefault);
    try {
      localStorage.removeItem(storageKey);
    } catch {
      // Ignore storage removal errors
    }
  };

  return { width, setWidth, commitWidth, resetWidth };
}

export interface SplitResizerProps {
  size: number;
  min: number;
  max: number;
  side: 'left' | 'right';
  containerRef?: { readonly current: HTMLElement | null };
  minSiblingWidth?: number;
  onChange: (nextSize: number) => void;
  onCommit?: (finalSize: number) => void;
  onReset?: () => void;
  ariaLabel?: string;
}

interface DragState {
  startX: number;
  startSize: number;
  latestSize: number;
  pointerId: number;
}

function clearBodyDragStyles() {
  document.body.style.cursor = '';
  document.body.style.userSelect = '';
}

/**
 * Draggable vertical separator between two flex panes.
 */
export function SplitResizer(props: SplitResizerProps) {
  const { t } = useTranslation();
  const {
    size,
    min,
    max,
    side,
    containerRef,
    minSiblingWidth,
    onChange,
    onCommit,
    onReset,
    ariaLabel,
  } = props;

  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<DragState | null>(null);

  useEffect(() => {
    return () => {
      if (dragRef.current) {
        dragRef.current = null;
        clearBodyDragStyles();
      }
    };
  }, []);

  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    try {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    } catch {
      // Pointer capture may fail in synthetic or unsupported environments
    }
    dragRef.current = {
      startX: e.clientX,
      startSize: size,
      latestSize: size,
      pointerId: e.pointerId,
    };
    setDragging(true);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  };

  const onPointerMove = (e: PointerEvent) => {
    const drag = dragRef.current;
    if (!drag) return;
    const dx = e.clientX - drag.startX;
    const raw = side === 'left' ? drag.startSize + dx : drag.startSize - dx;
    const effectiveMax =
      containerRef?.current && minSiblingWidth
        ? Math.min(max, Math.max(min, containerRef.current.clientWidth - minSiblingWidth))
        : max;
    const next = clampWidth(raw, min, effectiveMax);
    drag.latestSize = next;
    onChange(next);
  };

  const finishDrag = (e: PointerEvent) => {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture(drag.pointerId);
    } catch {
      // Ignore if pointer capture is already released
    }
    clearBodyDragStyles();
    setDragging(false);
    onCommit?.(drag.latestSize);
  };

  return (
    <div
      className={`split-resizer ${dragging ? 'dragging' : ''}`}
      role="separator"
      aria-orientation="vertical"
      aria-label={ariaLabel || t('resizer.defaultAriaLabel')}
      title={t('resizer.title')}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={finishDrag}
      onPointerCancel={finishDrag}
      onDblClick={() => onReset?.()}
    />
  );
}

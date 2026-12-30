import { ReactNode, useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { IconButton } from './IconButton';
import { cx } from './utils';
import { registerTelegramBackHandler } from '../../integrations/telegram';

export interface BottomSheetProps {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  children: ReactNode;
  footer?: ReactNode;
  className?: string;
  /** 'alertdialog' for interruptive confirmations/emergency prompts. */
  role?: 'dialog' | 'alertdialog';
}

const focusableSelector =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Sheets can overlap (e.g. detail sheet + confirm dialog). The background
 * lock (scroll freeze + aria-hidden) is refcounted so the outer sheet keeps
 * it until the last overlay closes.
 */
let openSheetCount = 0;

function lockBackground() {
  openSheetCount += 1;
  if (openSheetCount > 1) return;

  const scrollHost = document.querySelector<HTMLElement>('.app-scroll');
  const previous = {
    body: document.body.style.overflow,
    scroll: scrollHost?.style.overflow ?? '',
    rootHidden: document.getElementById('root')?.getAttribute('aria-hidden')
  };
  document.body.style.overflow = 'hidden';
  // The app scrolls inside <main class="app-scroll">, not on <body>; lock it too.
  if (scrollHost) scrollHost.style.overflow = 'hidden';
  document.getElementById('root')?.setAttribute('aria-hidden', 'true');

  openSheetRelease = () => {
    openSheetCount -= 1;
    if (openSheetCount > 0) return;
    openSheetRelease = null;
    document.body.style.overflow = previous.body;
    scrollHost?.style.setProperty('overflow', previous.scroll);
    const root = document.getElementById('root');
    if (previous.rootHidden === null || previous.rootHidden === undefined) root?.removeAttribute('aria-hidden');
    else root?.setAttribute('aria-hidden', previous.rootHidden);
  };
}

let openSheetRelease: (() => void) | null = null;

export function BottomSheet({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  className,
  role = 'dialog'
}: BottomSheetProps) {
  const titleId = useId();
  const descriptionId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);

  // Open/close lifecycle. Keyed only on `open` so an unstable onClose callback
  // cannot re-capture the trigger focus while the sheet is already visible.
  useEffect(() => {
    if (!open) return undefined;

    returnFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    lockBackground();

    const frame = window.requestAnimationFrame(() => {
      const panel = panelRef.current;
      if (!panel) return;
      const first = panel.querySelector<HTMLElement>(focusableSelector);
      (first ?? panel).focus();
    });

    return () => {
      window.cancelAnimationFrame(frame);
      openSheetRelease?.();
      const trigger = returnFocusRef.current;
      if (trigger && document.contains(trigger)) trigger.focus();
      returnFocusRef.current = null;
    };
  }, [open]);

  // Keyboard trap and Telegram Back routing. Re-subscribing on onClose change
  // is harmless here: no focus/lock state is captured in this effect.
  useEffect(() => {
    if (!open) return undefined;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
        return;
      }
      if (event.key !== 'Tab' || !panelRef.current) return;

      const panel = panelRef.current;
      const focusable = Array.from(panel.querySelectorAll<HTMLElement>(focusableSelector));
      if (focusable.length === 0) {
        event.preventDefault();
        panel.focus();
        return;
      }
      // Pull focus back in if it escaped the portal (e.g. focus was on body).
      if (!panel.contains(document.activeElement)) {
        event.preventDefault();
        (event.shiftKey ? focusable[focusable.length - 1] : focusable[0]).focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    const unregisterTelegramBack = registerTelegramBackHandler(onClose);

    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      unregisterTelegramBack();
    };
  }, [open, onClose]);

  if (!open) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[80] flex items-end justify-center pb-[var(--safe-area-bottom,0px)]"
      role="presentation"
    >
      <button
        type="button"
        className="absolute inset-0 h-full w-full cursor-default bg-usnee-void/80"
        onClick={onClose}
        aria-label="Закрыть"
        aria-hidden="true"
        tabIndex={-1}
      />
      <div
        ref={panelRef}
        role={role}
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descriptionId : undefined}
        tabIndex={-1}
        className={cx(
          'animate-sheet-in relative z-10 flex max-h-[min(88dvh,calc(100dvh-var(--safe-area-top,0px)-var(--safe-area-bottom,0px)-3rem))] w-full max-w-lg flex-col overflow-hidden rounded-t-hero border border-usnee-borderStrong bg-usnee-surface shadow-card focus:outline-none',
          className
        )}
      >
        <div className="mx-auto mt-2 h-1 w-10 shrink-0 rounded-full bg-usnee-borderStrong" aria-hidden="true" />
        <div className="flex shrink-0 items-start gap-4 px-5 pb-3 pt-3">
          <div className="min-w-0 flex-1">
            <h2 id={titleId} className="font-display text-title-xl font-bold text-usnee-text">
              {title}
            </h2>
            {description && (
              <p id={descriptionId} className="mt-1 [overflow-wrap:anywhere] text-body-sm text-usnee-text2">
                {description}
              </p>
            )}
          </div>
          <IconButton onClick={onClose} aria-label="Закрыть" className="shrink-0">
            <X className="h-5 w-5" aria-hidden="true" />
          </IconButton>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-4">{children}</div>
        {footer && (
          <div className="shrink-0 border-t border-usnee-border bg-usnee-surface2 px-5 pb-[calc(1rem+var(--safe-area-bottom,0px))] pt-4">
            {footer}
          </div>
        )}
      </div>
    </div>,
    document.body
  );
}

"use client";

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { X } from "lucide-react";
import { movementIsOff } from "@/lib/performance-mode";
import { useDialog } from "@/lib/use-dialog";

const SIZES = { sm: "bb-dialog--sm", md: "bb-dialog--md", lg: "bb-dialog--lg", xl: "bb-dialog--xl" } as const;
const LEAVE_MS = 130;

/** Every window over the page has this frame: the same place for its title, its close button and its actions. */
export function Dialog({
  title, label, description, size = "md", closeLabel = "Close", head, footer, children, onClose, bodyClassName = "", testId, role = "dialog",
}: {
  title: ReactNode;
  /** The name for a screen reader, when the title is more than text. */
  label?: string;
  description?: ReactNode;
  size?: keyof typeof SIZES;
  closeLabel?: string;
  /** Beside the title, before the close button. */
  head?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
  onClose: () => void;
  bodyClassName?: string;
  testId?: string;
  role?: "dialog" | "alertdialog";
}) {
  const id = useId();
  const container = useRef<HTMLDivElement>(null);
  const { closing, close } = useLeaving(onClose);
  useDialog(true, container, close);
  return (
    <div
      className="bb-overlay"
      data-closing={closing || undefined}
      onPointerDown={(event) => { if (event.target === event.currentTarget) close(); }}
    >
      <div
        ref={container}
        role={role}
        aria-modal="true"
        aria-label={label}
        aria-labelledby={label ? undefined : `${id}-title`}
        aria-describedby={description ? `${id}-text` : undefined}
        tabIndex={-1}
        className={`bb-dialog ${SIZES[size]}`}
        data-testid={testId}
      >
        <header className="bb-dialog__head">
          <div className="min-w-0 flex-1">
            <h2 id={`${id}-title`} className="bb-dialog__title">{title}</h2>
            {description && <p id={`${id}-text`} className="mt-1 text-sm text-muted">{description}</p>}
          </div>
          {head}
          <button type="button" className="bb-icon-button" aria-label={closeLabel} title={closeLabel} onClick={close}>
            <X className="size-[1.125rem]" aria-hidden="true" />
          </button>
        </header>
        <div className={`bb-dialog__body ${bodyClassName}`}>{children}</div>
        {footer && <footer className="bb-dialog__foot">{footer}</footer>}
      </div>
    </div>
  );
}

/** The window leaves with a short movement; its owner removes it after that. */
export function useLeaving(onClose: () => void) {
  const [closing, setClosing] = useState(false);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const close = useCallback(() => {
    if (movementIsOff()) return onClose();
    setClosing(true);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => { setClosing(false); onClose(); }, LEAVE_MS);
  }, [onClose]);
  return { closing, close };
}

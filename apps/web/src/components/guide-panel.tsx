"use client";

import { GUIDE_STEPS, getLang, t } from "@/i18n";
import { useWorkspace } from "@/contexts/workspace-context";
import { Dialog } from "@/components/ui/dialog";

type GuidePanelProps = {
  open?: boolean;
  onClose?: () => void;
  onViewTour?: () => void;
};

export function GuidePanel({ open, onClose, onViewTour }: GuidePanelProps) {
  const w = useWorkspace();
  const isOpen = open ?? w.guideOpen;
  const handleClose = onClose ?? (() => w.setGuideOpen(false));
  if (!isOpen) return null;
  const steps = GUIDE_STEPS[getLang()] || GUIDE_STEPS.en;

  return (
    <Dialog
      title={t("guideTitle")}
      description="How BerryBrain works, step by step."
      closeLabel="Close guide"
      onClose={handleClose}
      bodyClassName="!pt-5"
      footer={(
        <>
          <button
            type="button"
            onClick={() => {
              handleClose();
              if (onViewTour) onViewTour();
              else window.dispatchEvent(new Event("bb:open-tour"));
            }}
            className="bb-action mr-auto h-10 px-4 text-sm"
          >
            {t("guideViewTour")}
          </button>
          <button type="button" onClick={handleClose} className="bb-action bb-action--primary h-10 px-5 text-sm font-semibold">
            {t("guideClose")}
          </button>
        </>
      )}
    >
      <ol className="space-y-6">
        {steps.map((step) => (
          <li key={step.num} className="bb-guide-step">
            <span className="bb-guide-step__num" aria-hidden="true">{step.num}</span>
            <div className="min-w-0">
              <h3 className="text-[0.9375rem] font-semibold text-foreground">{step.title}</h3>
              <div className="bb-guide-step__text" dangerouslySetInnerHTML={{ __html: step.html }} />
            </div>
          </li>
        ))}
      </ol>
    </Dialog>
  );
}

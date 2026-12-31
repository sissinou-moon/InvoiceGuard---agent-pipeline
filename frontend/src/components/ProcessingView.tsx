"use client";

import { useEffect, useState } from "react";
import { Check, Loader2 } from "lucide-react";

const PIPELINE_STEPS = [
  { id: "parse", label: "Parse PDF to markdown", hint: "Layout & OCR check" },
  { id: "extract", label: "Extract invoice fields", hint: "Structured LLM read" },
  { id: "verify", label: "Verify against records", hint: "Supplier, ledger & PO" },
  { id: "rules", label: "Evaluate audit rules", hint: "Thresholds & risk checks" },
  { id: "report", label: "Draft audit report", hint: "Usually 20–60 seconds" },
];

interface ProcessingViewProps {
  filename: string;
  isResuming?: boolean;
}

export default function ProcessingView({
  filename,
  isResuming = false,
}: ProcessingViewProps) {
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    setElapsed(0);
    const id = setInterval(() => {
      setElapsed((prev) => prev + 1);
    }, 1000);
    return () => clearInterval(id);
  }, [filename, isResuming]);

  // Estimate visual progress along the single synchronous backend request
  const activeIndex = isResuming
    ? 4
    : elapsed < 2
      ? 0
      : elapsed < 6
        ? 1
        : elapsed < 8
          ? 2
          : elapsed < 10
            ? 3
            : 4;

  const visibleSteps = isResuming ? [PIPELINE_STEPS[4]] : PIPELINE_STEPS;

  return (
    <section className="my-6 rounded-xl border border-rule bg-surface p-5 sm:p-6">
      <div className="flex items-start justify-between gap-4 border-b border-rule pb-4">
        <div className="min-w-0">
          <p className="font-serif text-[20px] font-medium leading-snug text-ink">
            {isResuming
              ? "Recording decision & drafting report"
              : "Reviewing invoice"}
          </p>
          <p className="mt-1 truncate font-mono text-[12px] text-ink-secondary">
            {filename}
          </p>
        </div>
        <span className="shrink-0 rounded-full border border-rule bg-surface-muted px-2.5 py-1 font-mono text-[11px] tabular-nums text-ink-secondary">
          {elapsed}s
        </span>
      </div>

      <ol className="divide-y divide-rule">
        {visibleSteps.map((step, i) => {
          const stepIndex = isResuming ? 4 : i;
          const isDone = stepIndex < activeIndex;
          const isActive = stepIndex === activeIndex;

          return (
            <li
              key={step.id}
              className="flex items-center justify-between gap-3 py-3 text-[13.5px]"
            >
              <div className="flex items-center gap-3">
                <span
                  className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border ${
                    isDone
                      ? "border-accent bg-accent text-surface"
                      : isActive
                        ? "border-accent bg-accent-soft text-accent"
                        : "border-rule bg-paper text-ink-tertiary"
                  }`}
                >
                  {isDone ? (
                    <Check className="h-3 w-3" />
                  ) : isActive ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <span className="h-1.5 w-1.5 rounded-full bg-rule-strong" />
                  )}
                </span>
                <span
                  className={
                    isActive
                      ? "font-medium text-ink"
                      : isDone
                        ? "text-ink-secondary"
                        : "text-ink-tertiary"
                  }
                >
                  {step.label}
                </span>
              </div>
              <span className="hidden text-[12px] text-ink-tertiary sm:inline">
                {step.hint}
              </span>
            </li>
          );
        })}
      </ol>

      <p className="mt-4 text-[12px] leading-relaxed text-ink-tertiary">
        Report generation runs on the backend LLM and can take up to a minute.
        Keep this tab open until the audit dossier returns.
      </p>
    </section>
  );
}

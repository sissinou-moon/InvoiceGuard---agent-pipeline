"use client";

import { Trash2, X } from "lucide-react";
import { formatCurrency, formatRelativeTime } from "@/lib/api";
import type { HistoryEntry } from "@/lib/types";

interface HistoryPanelProps {
  entries: HistoryEntry[];
  activeThreadId: string | null;
  onClear: () => void;
  onClose: () => void;
}

const BADGE_MAP = {
  approve: {
    label: "Approved",
    className: "bg-accent-soft text-accent",
  },
  refuse: {
    label: "Refused",
    className: "bg-rust-soft text-rust",
  },
  escalate: {
    label: "Escalated",
    className: "bg-ochre-soft text-ochre",
  },
  pending_review: {
    label: "In review",
    className: "bg-ochre-soft text-ochre",
  },
} as const;

export default function HistoryPanel({
  entries,
  activeThreadId,
  onClear,
  onClose,
}: HistoryPanelProps) {
  return (
    <section
      aria-label="Audit history"
      className="mb-4 rounded-xl border border-rule bg-surface p-4"
    >
      <div className="flex items-center justify-between gap-2 pb-3 border-b border-rule">
        <div>
          <h2 className="font-serif text-[17px] font-medium text-ink">
            Session ledger
          </h2>
          <p className="text-[12px] text-ink-tertiary">
            Recent audits recorded in this browser.
          </p>
        </div>

        <div className="flex items-center gap-2">
          {entries.length > 0 && (
            <button
              type="button"
              onClick={onClear}
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[12px] text-ink-secondary transition-colors hover:bg-surface-muted hover:text-rust"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>Clear</span>
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="Close session ledger"
            className="flex h-7 w-7 items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-surface-muted hover:text-ink"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {entries.length === 0 ? (
        <p className="py-5 text-center text-[13px] text-ink-tertiary">
          No invoices audited in this session yet.
        </p>
      ) : (
        <ul className="divide-y divide-rule">
          {entries.map((entry) => {
            const badge = BADGE_MAP[entry.decision];
            const isCurrent = entry.thread_id === activeThreadId;
            return (
              <li
                key={`${entry.thread_id}-${entry.timestamp}`}
                className={`flex items-center justify-between gap-3 py-2.5 text-[13px] ${
                  isCurrent ? "text-ink" : "text-ink-secondary"
                }`}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="truncate font-mono text-[12px] font-medium text-ink">
                      {entry.invoice_number || entry.filename}
                    </span>
                    {isCurrent && (
                      <span className="text-[11px] text-ink-tertiary">
                        active
                      </span>
                    )}
                  </div>
                  <p className="truncate text-[12px] text-ink-tertiary">
                    {entry.supplier || "Unknown supplier"} &middot;{" "}
                    {formatCurrency(entry.value)} &middot;{" "}
                    {formatRelativeTime(entry.timestamp)}
                  </p>
                </div>
                <span
                  className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${badge.className}`}
                >
                  {badge.label}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowRight,
  ArrowUp,
  Clock,
  FileUp,
  Paperclip,
  RotateCcw,
  X,
} from "lucide-react";
import AuditResultView from "@/components/AuditResultView";
import HistoryPanel from "@/components/HistoryPanel";
import ProcessingView from "@/components/ProcessingView";
import {
  API_BASE,
  ApiError,
  checkBackendHealth,
  formatFileSize,
  isInterrupted,
  processInvoicePdf,
  resumeInvoice,
} from "@/lib/api";
import type {
  AppPhase,
  AuditResult,
  HistoryEntry,
  HumanDecision,
} from "@/lib/types";

const HISTORY_KEY = "invoice_audit_history_v1";

const POLICY_HIGHLIGHTS = [
  { label: "Duplicate & PO verification", value: "Ledger match" },
  { label: "Bank account screening", value: "BEC check" },
  { label: "Automatic approval threshold", value: "≤ $1,000 · ≤ 50 units" },
  { label: "Payment authorization", value: "Always human" },
];

export default function HomePage() {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const topAnchorRef = useRef<HTMLDivElement>(null);

  const [health, setHealth] = useState<"checking" | "online" | "offline">(
    "checking"
  );
  const [phase, setPhase] = useState<AppPhase>("idle");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [activeFilename, setActiveFilename] = useState<string>("");
  const [threadId, setThreadId] = useState<string | null>(null);
  const [result, setResult] = useState<AuditResult | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const [history, setHistory] = useState<HistoryEntry[]>([]);

  // Load saved history on mount
  useEffect(() => {
    try {
      const raw = localStorage.getItem(HISTORY_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) setHistory(parsed);
      }
    } catch {
      // Ignore storage errors
    }
  }, []);

  const saveHistoryEntry = useCallback((entry: HistoryEntry) => {
    setHistory((prev) => {
      const filtered = prev.filter((item) => item.thread_id !== entry.thread_id);
      const next = [entry, ...filtered].slice(0, 25);
      try {
        localStorage.setItem(HISTORY_KEY, JSON.stringify(next));
      } catch {
        // Ignore quota errors
      }
      return next;
    });
  }, []);

  const clearHistory = useCallback(() => {
    setHistory([]);
    try {
      localStorage.removeItem(HISTORY_KEY);
    } catch {
      // Ignore storage errors
    }
  }, []);

  const runHealthCheck = useCallback(async () => {
    setHealth("checking");
    const status = await checkBackendHealth();
    setHealth(status);
  }, []);

  useEffect(() => {
    void runHealthCheck();
  }, [runHealthCheck]);

  const validateAndSelectFile = (file: File | null) => {
    if (!file) return;
    setNotice(null);
    if (!file.name.toLowerCase().endsWith(".pdf")) {
      setNotice("Only PDF files (.pdf) are supported.");
      return;
    }
    setSelectedFile(file);
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    validateAndSelectFile(e.target.files?.[0] ?? null);
    e.target.value = "";
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    validateAndSelectFile(e.dataTransfer.files?.[0] ?? null);
  };

  const handleStartAudit = async (fileToRun?: File) => {
    const file = fileToRun ?? selectedFile;
    if (!file) {
      fileInputRef.current?.click();
      return;
    }

    setNotice(null);
    setActiveFilename(file.name);
    setResult(null);
    setThreadId(null);
    setPhase("processing");

    try {
      const data = await processInvoicePdf(file);
      const interrupted = isInterrupted(data.result);
      const inv =
        data.result.invoice ?? data.result.__interrupt__?.[0]?.value?.invoice;

      setHealth("online");
      setThreadId(data.thread_id);
      setResult(data.result);
      setSelectedFile(null);
      setPhase(interrupted ? "awaiting_human_review" : "completed");

      saveHistoryEntry({
        thread_id: data.thread_id,
        filename: file.name,
        invoice_number: inv?.invoice_number ?? null,
        supplier: inv?.s_name ?? null,
        value: typeof inv?.value === "number" ? inv.value : null,
        decision: interrupted
          ? "pending_review"
          : (data.result.decision ?? "escalate"),
        timestamp: new Date().toISOString(),
        interrupted,
      });

      topAnchorRef.current?.scrollIntoView({ behavior: "smooth" });
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? err.message
          : "Unexpected error while auditing this invoice.";
      setNotice(msg);
      if (err instanceof ApiError && !err.status) {
        setHealth("offline");
      }
      setPhase("error");
    }
  };

  const handleHumanDecision = async (decision: HumanDecision) => {
    if (!threadId) return;
    setNotice(null);
    setPhase("resuming");

    try {
      const data = await resumeInvoice(threadId, decision);
      const inv = data.result.invoice;

      setHealth("online");
      setResult(data.result);
      setPhase("completed");

      saveHistoryEntry({
        thread_id: threadId,
        filename: activeFilename,
        invoice_number: inv?.invoice_number ?? null,
        supplier: inv?.s_name ?? null,
        value: typeof inv?.value === "number" ? inv.value : null,
        decision: data.result.decision ?? decision,
        timestamp: new Date().toISOString(),
        interrupted: false,
      });

      topAnchorRef.current?.scrollIntoView({ behavior: "smooth" });
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? err.message
          : "Could not submit your review decision. Please retry.";
      setNotice(msg);
      // Keep threadId and result so reviewer can retry without losing state
      setPhase("awaiting_human_review");
    }
  };

  const resetToNewInvoice = () => {
    setPhase("idle");
    setSelectedFile(null);
    setActiveFilename("");
    setThreadId(null);
    setResult(null);
    setNotice(null);
  };

  const statusMeta =
    health === "online"
      ? { dot: "bg-accent", text: "text-ink", label: "Online" }
      : health === "offline"
        ? { dot: "bg-rust", text: "text-rust", label: "Offline" }
        : {
            dot: "bg-ink-tertiary animate-subtle-pulse",
            text: "text-ink-secondary",
            label: "Checking",
          };

  const isBusy = phase === "processing" || phase === "resuming";
  const showEmptyState = phase === "idle" || (phase === "error" && !result);

  return (
    <div
      ref={topAnchorRef}
      className="mx-auto flex min-h-dvh w-full max-w-[700px] flex-col px-4 sm:px-6"
    >
      <input
        ref={fileInputRef}
        type="file"
        accept=".pdf,application/pdf"
        onChange={handleFileChange}
        className="hidden"
        aria-hidden="true"
      />

      {/* Header */}
      <header className="flex flex-col gap-3 border-b border-rule pb-5 pt-8 sm:flex-row sm:items-start sm:justify-between sm:gap-4 sm:pt-12">
        <div className="min-w-0">
          <h1 className="font-serif text-[28px] font-medium leading-tight tracking-[-0.015em] text-ink sm:text-[32px]">
            Invoice Review
          </h1>
          <p className="mt-1 text-[14px] text-ink-secondary">
            Automated audit checks with human oversight before any payment.
          </p>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2 sm:mt-1.5">
          <button
            type="button"
            onClick={() => setIsHistoryOpen((prev) => !prev)}
            aria-expanded={isHistoryOpen}
            title="View recent session audits"
            className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[12px] font-medium transition-colors ${
              isHistoryOpen
                ? "border-accent bg-accent-soft text-accent"
                : "border-rule bg-surface text-ink-secondary hover:border-rule-strong hover:text-ink"
            }`}
          >
            <Clock className="h-3.5 w-3.5" />
            <span>
              History{history.length > 0 ? ` (${history.length})` : ""}
            </span>
          </button>

          <button
            type="button"
            onClick={() => void runHealthCheck()}
            title={`Check backend at ${API_BASE}`}
            className="inline-flex shrink-0 items-center gap-2 rounded-full border border-rule bg-surface px-3 py-1.5 text-[12px] font-medium transition-colors hover:border-rule-strong"
          >
            <span className={`h-2 w-2 rounded-full ${statusMeta.dot}`} />
            <span className={statusMeta.text}>{statusMeta.label}</span>
          </button>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex flex-1 flex-col pt-5">
        {isHistoryOpen && (
          <HistoryPanel
            entries={history}
            activeThreadId={threadId}
            onClear={clearHistory}
            onClose={() => setIsHistoryOpen(false)}
          />
        )}

        {notice && (
          <div
            role="alert"
            className="mb-4 flex items-start gap-2 rounded-lg border border-rust/20 bg-rust-soft px-3.5 py-2.5 text-[13px] text-rust"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <p className="leading-relaxed">{notice}</p>
          </div>
        )}

        {health === "offline" && !notice && (
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rule bg-surface px-3.5 py-2.5 text-[13px] text-ink-secondary">
            <p>
              Backend not detected on{" "}
              <span className="font-mono text-[12px] text-ink">
                {API_BASE.replace(/^https?:\/\//, "")}
              </span>
              . Start FastAPI, then retry.
            </p>
            <button
              type="button"
              onClick={() => void runHealthCheck()}
              className="inline-flex items-center gap-1 text-[12px] font-medium text-accent hover:underline"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Retry
            </button>
          </div>
        )}

        {/* Active Views */}
        {isBusy && (
          <ProcessingView
            filename={activeFilename}
            isResuming={phase === "resuming"}
          />
        )}

        {!isBusy && result && threadId && (
          <AuditResultView
            filename={activeFilename}
            threadId={threadId}
            result={result}
            interrupted={phase === "awaiting_human_review"}
            onHumanDecision={(d) => void handleHumanDecision(d)}
            isSubmitting={false}
          />
        )}

        {/* Empty / Upload State */}
        {showEmptyState && (
          <section className="flex flex-1 flex-col justify-center py-8 sm:py-10">
            <p className="font-serif text-[20px] leading-snug text-ink">
              Drop a PDF invoice to begin verification against your supplier
              registry, ledger, and purchase orders.
            </p>

            {/* Tactile Paper Dropzone */}
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={handleDrop}
              onClick={() => fileInputRef.current?.click()}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  fileInputRef.current?.click();
                }
              }}
              className={`group mt-5 cursor-pointer rounded-xl border border-dashed p-7 text-center transition-colors sm:p-9 ${
                isDragging
                  ? "border-accent bg-accent-soft"
                  : selectedFile
                    ? "border-accent/60 bg-surface"
                    : "border-rule-strong bg-surface hover:border-accent"
              }`}
            >
              <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-full border border-rule bg-paper text-ink-secondary transition-colors group-hover:border-accent/40 group-hover:text-accent">
                <FileUp className="h-4.5 w-4.5" />
              </div>

              {selectedFile ? (
                <div className="mt-3">
                  <p className="font-mono text-[13px] font-medium text-ink">
                    {selectedFile.name}
                  </p>
                  <p className="mt-1 text-[12.5px] text-ink-secondary">
                    {formatFileSize(selectedFile.size)} &middot; Ready to audit
                  </p>
                </div>
              ) : (
                <div className="mt-3">
                  <p className="text-[14px] font-medium text-ink">
                    Choose an invoice PDF or drop it here
                  </p>
                  <p className="mt-1 text-[12.5px] text-ink-tertiary">
                    Accepted format: .pdf &middot; Read-only audit, never
                    initiates payment
                  </p>
                </div>
              )}
            </div>

            {/* Policy Summary Ledger */}
            <div className="mt-7 divide-y divide-rule border-y border-rule">
              {POLICY_HIGHLIGHTS.map((item) => (
                <div
                  key={item.label}
                  className="flex items-center justify-between gap-4 py-3 text-[13.5px]"
                >
                  <span className="text-ink-secondary">{item.label}</span>
                  <span className="flex items-center gap-1.5 font-mono text-[12px] text-ink">
                    {item.value}
                    <ArrowRight className="h-3.5 w-3.5 text-ink-tertiary" />
                  </span>
                </div>
              ))}
            </div>
          </section>
        )}
      </main>

      {/* Sticky Bottom Action Bar (matches reference composer silhouette) */}
      <footer
        className="sticky bottom-0 z-10 mt-auto pt-3"
        style={{
          background:
            "linear-gradient(to top, #f6f3ec 78%, rgba(246, 243, 236, 0))",
          paddingBottom: "max(1.25rem, env(safe-area-inset-bottom))",
        }}
      >
        <div className="flex items-center gap-2 rounded-xl border border-rule bg-surface p-2 transition-colors focus-within:border-accent">
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={isBusy}
            aria-label="Select PDF invoice"
            title="Select PDF invoice"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-ink-secondary transition-colors hover:bg-surface-muted hover:text-ink disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Paperclip className="h-4 w-4" />
          </button>

          <div className="flex min-w-0 flex-1 items-center gap-2 px-1">
            {selectedFile ? (
              <>
                <span className="truncate font-mono text-[13px] text-ink">
                  {selectedFile.name}
                </span>
                <span className="hidden shrink-0 text-[12px] text-ink-tertiary sm:inline">
                  {formatFileSize(selectedFile.size)}
                </span>
                <button
                  type="button"
                  onClick={() => setSelectedFile(null)}
                  aria-label="Remove selected file"
                  className="ml-auto flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-ink-tertiary hover:bg-surface-muted hover:text-ink"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </>
            ) : (
              <button
                type="button"
                disabled={isBusy}
                onClick={() =>
                  result ? resetToNewInvoice() : fileInputRef.current?.click()
                }
                className="w-full truncate text-left text-[14.5px] text-ink-tertiary transition-colors hover:text-ink-secondary disabled:cursor-not-allowed"
              >
                {isBusy
                  ? "Audit in progress..."
                  : result
                    ? "Attach another PDF invoice to start a new review..."
                    : "Select an invoice PDF to audit..."}
              </button>
            )}
          </div>

          <button
            type="button"
            disabled={!selectedFile || isBusy}
            onClick={() => void handleStartAudit()}
            aria-label="Audit invoice"
            title="Run invoice audit"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-accent text-[#fcfbf7] transition-colors hover:bg-accent-hover disabled:cursor-not-allowed disabled:bg-surface-muted disabled:text-ink-tertiary"
          >
            <ArrowUp className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-2 flex items-center justify-between px-1 text-[11px] text-ink-tertiary">
          <span className="hidden sm:inline">
            Audit only &middot; Payment approval remains separate
          </span>
          <span className="sm:hidden">Audit desk interface</span>

          {result && !isBusy && (
            <button
              type="button"
              onClick={resetToNewInvoice}
              className="text-ink-secondary transition-colors hover:text-ink"
            >
              New invoice
            </button>
          )}
        </div>
      </footer>
    </div>
  );
}

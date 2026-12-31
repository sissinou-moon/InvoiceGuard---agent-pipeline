"use client";

import { useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FileText,
  HelpCircle,
  ShieldAlert,
  Wrench,
  XCircle,
} from "lucide-react";
import { formatCurrency, getRuleMeta } from "@/lib/api";
import type { AuditResult, HumanDecision } from "@/lib/types";

interface AuditResultViewProps {
  filename: string;
  threadId: string;
  result: AuditResult;
  interrupted: boolean;
  onHumanDecision: (decision: HumanDecision) => void;
  isSubmitting: boolean;
}

type CheckStatus = "pass" | "fail" | "warn" | "unknown";

interface CheckRow {
  label: string;
  status: CheckStatus;
  detail: string;
  mono?: string;
}

function StatusGlyph({ status }: { status: CheckStatus }) {
  if (status === "pass") {
    return <CheckCircle2 className="h-4 w-4 shrink-0 text-accent" />;
  }
  if (status === "fail") {
    return <XCircle className="h-4 w-4 shrink-0 text-rust" />;
  }
  if (status === "warn") {
    return <AlertTriangle className="h-4 w-4 shrink-0 text-ochre" />;
  }
  return <HelpCircle className="h-4 w-4 shrink-0 text-ink-tertiary" />;
}

export default function AuditResultView({
  filename,
  threadId,
  result,
  interrupted,
  onHumanDecision,
  isSubmitting,
}: AuditResultViewProps) {
  const interruptVal = result.__interrupt__?.[0]?.value;
  const invoice = result.invoice ?? interruptVal?.invoice ?? {};
  const facts = result.facts ?? interruptVal?.facts ?? {};
  const triggeredRules =
    result.triggered_rules?.length
      ? result.triggered_rules
      : (interruptVal?.triggered_rules ?? []);
  const evidence =
    result.evidence?.length ? result.evidence : (interruptVal?.evidence ?? []);
  const extractionError =
    result.extraction_error ?? interruptVal?.extraction_error ?? null;
  const unresolved = facts.unresolved ?? [];
  const missingFields = facts.missing_fields ?? [];
  const warnings = result.extraction_warnings ?? [];
  const toolCalls = result.tool_calls ?? [];

  const hasReport = Boolean(result.final_report?.trim());
  const hasMarkdown = Boolean(result.markdown?.trim());

  const [activeTab, setActiveTab] = useState<"report" | "source">(
    hasReport ? "report" : "source"
  );
  const [traceOpen, setTraceOpen] = useState(false);
  const [openToolIndex, setOpenToolIndex] = useState<number | null>(null);
  const [confirmApprove, setConfirmApprove] = useState(false);

  const isHighRiskApprove =
    facts.bank_match === false ||
    facts.duplicate === true ||
    Boolean(extractionError);

  // Build verification ledger rows
  const checks: CheckRow[] = [];

  // Supplier state
  const supplierState = facts.supplier_state;
  checks.push({
    label: "Supplier registry",
    status:
      supplierState === "verified"
        ? "pass"
        : supplierState === "unverified" || supplierState === "unknown"
          ? "warn"
          : "unknown",
    detail:
      supplierState === "verified"
        ? "Registered and verified supplier"
        : supplierState
          ? `Status: ${supplierState}`
          : "Not checked",
  });

  // Bank match
  checks.push({
    label: "Bank account match",
    status:
      facts.bank_match === true
        ? "pass"
        : facts.bank_match === false
          ? "fail"
          : "unknown",
    detail:
      facts.bank_match === true
        ? "Matches registered bank account"
        : facts.bank_match === false
          ? "Mismatch — possible payment diversion (BEC) risk"
          : "Could not verify against supplier record",
  });

  // Product match
  checks.push({
    label: "Product type match",
    status:
      facts.product_match === true
        ? "pass"
        : facts.product_match === false
          ? "fail"
          : "unknown",
    detail:
      facts.product_match === true
        ? facts.supplier_product_type
          ? `Matches registered type: ${facts.supplier_product_type}`
          : "Matches supplier profile"
        : facts.product_match === false
          ? `Does not match supplier type${facts.supplier_product_type ? ` (${facts.supplier_product_type})` : ""}`
          : "Product type unavailable",
  });

  // Duplicate check
  checks.push({
    label: "Duplicate check",
    status:
      facts.duplicate === false
        ? "pass"
        : facts.duplicate === true
          ? "fail"
          : "unknown",
    detail:
      facts.duplicate === false
        ? "No matching invoice in ledger"
        : facts.duplicate === true
          ? facts.duplicate_evidence || "Invoice number already exists in ledger"
          : "Ledger check not completed",
  });

  // PO coverage
  const delta = facts.delta;
  checks.push({
    label: "Purchase order",
    status:
      facts.po_found === true
        ? typeof delta === "number" && delta > 0
          ? "warn"
          : "pass"
        : facts.po_found === false
          ? "warn"
          : "unknown",
    detail:
      facts.po_found === true
        ? typeof delta === "number"
          ? delta > 0
            ? `Invoice exceeds authorized PO by ${formatCurrency(delta)}`
            : delta === 0
              ? "Exact match with authorized PO"
              : `${formatCurrency(Math.abs(delta))} under authorized PO`
          : "Purchase order found"
        : facts.po_found === false
          ? "No matching purchase order on file"
          : "PO check not completed",
    mono:
      typeof delta === "number"
        ? `${delta > 0 ? "+" : ""}${formatCurrency(delta)}`
        : undefined,
  });

  // Total limit
  const totalValue = facts.total ?? invoice.value;
  checks.push({
    label: "Total limit ($1,000)",
    status:
      typeof totalValue === "number"
        ? totalValue > 1000
          ? "warn"
          : "pass"
        : "unknown",
    detail:
      typeof totalValue === "number"
        ? totalValue > 1000
          ? "Exceeds automatic approval limit"
          : "Within automatic approval limit"
        : "Amount missing",
    mono: typeof totalValue === "number" ? formatCurrency(totalValue) : undefined,
  });

  // Quantity limit
  const qtyValue = facts.quantity ?? invoice.quantity;
  checks.push({
    label: "Quantity limit (50)",
    status:
      typeof qtyValue === "number"
        ? qtyValue > 50
          ? "warn"
          : "pass"
        : "unknown",
    detail:
      typeof qtyValue === "number"
        ? qtyValue > 50
          ? "Exceeds automatic threshold of 50 units"
          : "Within automatic threshold"
        : "Not specified",
    mono: typeof qtyValue === "number" ? `${qtyValue} units` : undefined,
  });

  // Decision styling
  const effectiveDecision = interrupted ? "escalate" : result.decision;
  const banner =
    effectiveDecision === "approve"
      ? {
          title: "Audit Approved",
          subtitle: "Separate payment approval still required.",
          bg: "bg-accent-soft border-accent/25",
          badge: "bg-accent text-surface",
          text: "text-accent",
          icon: <CheckCircle2 className="h-5 w-5 text-accent" />,
        }
      : effectiveDecision === "refuse"
        ? {
            title: "Invoice Refused",
            subtitle:
              "This invoice failed policy checks and should not proceed to payment.",
            bg: "bg-rust-soft border-rust/25",
            badge: "bg-rust text-surface",
            text: "text-rust",
            icon: <XCircle className="h-5 w-5 text-rust" />,
          }
        : {
            title: "Human Review Required",
            subtitle:
              interruptVal?.reason ||
              "Escalation rule triggered or checks remain unresolved.",
            bg: "bg-ochre-soft border-ochre/25",
            badge: "bg-ochre text-surface",
            text: "text-ochre",
            icon: <ShieldAlert className="h-5 w-5 text-ochre" />,
          };

  const confidencePct =
    typeof result.page_confidence === "number"
      ? Math.round(result.page_confidence * 100)
      : null;

  const fieldEntries: { key: string; label: string; value: string | null; mono?: boolean }[] = [
    {
      key: "invoice_number",
      label: "Invoice No.",
      value: invoice.invoice_number ?? null,
      mono: true,
    },
    { key: "s_name", label: "Supplier", value: invoice.s_name ?? null },
    {
      key: "value",
      label: "Total",
      value:
        typeof invoice.value === "number" ? formatCurrency(invoice.value) : null,
      mono: true,
    },
    {
      key: "quantity",
      label: "Quantity",
      value:
        typeof invoice.quantity === "number" ? String(invoice.quantity) : null,
      mono: true,
    },
    {
      key: "product_name",
      label: "Product",
      value: invoice.product_name ?? null,
    },
    {
      key: "date",
      label: "Date",
      value: invoice.date ?? null,
      mono: true,
    },
    {
      key: "bank_number",
      label: "Bank Account",
      value: invoice.bank_number ?? null,
      mono: true,
    },
  ];

  return (
    <div className="space-y-6 pb-8">
      {/* Decision Banner */}
      <section className={`rounded-xl border p-5 ${banner.bg}`}>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex items-start gap-3">
            <div className="mt-0.5 shrink-0">{banner.icon}</div>
            <div>
              <h2
                className={`font-serif text-[23px] font-medium leading-tight tracking-[-0.01em] ${banner.text}`}
              >
                {banner.title}
              </h2>
              <p className="mt-1 text-[13.5px] leading-relaxed text-ink-secondary">
                {banner.subtitle}
              </p>
            </div>
          </div>
          <span
            className={`w-fit shrink-0 rounded-full px-3 py-1 font-mono text-[11px] font-medium uppercase tracking-wide ${banner.badge}`}
          >
            {interrupted ? "Paused" : result.decision || "Done"}
          </span>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-ink/10 pt-3 font-mono text-[11px] text-ink-secondary">
          <span className="truncate">File: {filename}</span>
          <span>Thread: {threadId.slice(0, 12)}&hellip;</span>
        </div>

        {triggeredRules.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-1.5">
            {triggeredRules.map((ruleId) => {
              const meta = getRuleMeta(ruleId);
              return (
                <span
                  key={ruleId}
                  title={meta.meaning}
                  className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11.5px] font-medium ${
                    meta.tone === "rust"
                      ? "border-rust/25 bg-surface text-rust"
                      : "border-ochre/25 bg-surface text-ochre"
                  }`}
                >
                  {meta.label}
                </span>
              );
            })}
          </div>
        )}
      </section>

      {/* Human Review Decision Panel (only when interrupted) */}
      {interrupted && (
        <section className="rounded-xl border border-rule-strong bg-surface p-5">
          <div className="flex items-start justify-between gap-4 border-b border-rule pb-3.5">
            <div>
              <h3 className="font-serif text-[20px] font-medium text-ink">
                Reviewer decision
              </h3>
              <p className="mt-0.5 text-[13px] text-ink-secondary">
                Your decision resumes the audit thread and generates the final
                report. Refusal is the safe default.
              </p>
            </div>
          </div>

          {extractionError && (
            <div
              role="alert"
              className="mt-4 flex items-start gap-2 rounded-lg border border-rust/20 bg-rust-soft px-3.5 py-2.5 text-[13px] text-rust"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <div className="min-w-0">
                <p className="font-medium">Extraction failed</p>
                <p className="mt-0.5 break-words leading-relaxed">
                  {extractionError}
                </p>
              </div>
            </div>
          )}

          {unresolved.length > 0 && (
            <div className="mt-4 rounded-lg border border-ochre/25 bg-ochre-soft px-3.5 py-2.5 text-[13px] text-ochre">
              <p className="font-medium">Unresolved checks</p>
              <p className="mt-1 font-mono text-[12px]">
                {unresolved.join(", ")}
              </p>
            </div>
          )}

          {evidence.length > 0 && (
            <ul className="mt-4 space-y-1.5 border-l-2 border-ochre/60 pl-3.5 text-[13px] text-ink-secondary">
              {evidence.map((item, idx) => (
                <li key={idx} className="leading-relaxed">
                  {item}
                </li>
              ))}
            </ul>
          )}

          {/* Action Buttons / Risk Confirmation */}
          {!confirmApprove ? (
            <div className="mt-5 flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-end">
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => onHumanDecision("refuse")}
                className="inline-flex h-10 items-center justify-center rounded-lg border border-rust/30 bg-rust px-4 text-[13.5px] font-medium text-surface transition-colors hover:bg-[#8a3722] disabled:cursor-not-allowed disabled:opacity-50"
              >
                Refuse Invoice
              </button>
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => {
                  if (isHighRiskApprove) {
                    setConfirmApprove(true);
                  } else {
                    onHumanDecision("approve");
                  }
                }}
                className="inline-flex h-10 items-center justify-center rounded-lg border border-rule-strong bg-surface px-4 text-[13.5px] font-medium text-ink transition-colors hover:border-accent hover:bg-accent-soft hover:text-accent disabled:cursor-not-allowed disabled:opacity-50"
              >
                Approve Audit
              </button>
            </div>
          ) : (
            <div className="mt-5 rounded-lg border border-rust/25 bg-rust-soft p-4">
              <p className="text-[13px] font-medium text-rust">
                High-risk override confirmation
              </p>
              <p className="mt-1 text-[12.5px] leading-relaxed text-ink-secondary">
                This invoice has a{" "}
                {facts.bank_match === false
                  ? "bank account mismatch"
                  : facts.duplicate === true
                    ? "duplicate record"
                    : "PDF extraction error"}
                . Confirming will mark the audit as approved (separate payment
                approval is still required).
              </p>
              <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmApprove(false)}
                  className="h-9 rounded-lg border border-rule bg-surface px-3 text-[12.5px] font-medium text-ink-secondary hover:text-ink"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => {
                    setConfirmApprove(false);
                    onHumanDecision("approve");
                  }}
                  className="h-9 rounded-lg bg-accent px-3.5 text-[12.5px] font-medium text-surface hover:bg-accent-hover disabled:opacity-50"
                >
                  Yes, approve audit
                </button>
              </div>
            </div>
          )}
        </section>
      )}

      {/* Extracted Invoice Card */}
      <section className="rounded-xl border border-rule bg-surface p-5">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rule pb-3.5">
          <h3 className="font-serif text-[19px] font-medium text-ink">
            Extracted invoice
          </h3>
          <div className="flex flex-wrap items-center gap-2">
            {result.used_ocr && (
              <span className="rounded-full border border-rule bg-surface-muted px-2.5 py-0.5 font-mono text-[11px] text-ink-secondary">
                OCR
              </span>
            )}
            {confidencePct !== null && (
              <span
                className={`rounded-full px-2.5 py-0.5 font-mono text-[11px] font-medium ${
                  confidencePct >= 85
                    ? "bg-accent-soft text-accent"
                    : "bg-ochre-soft text-ochre"
                }`}
              >
                {confidencePct}% PDF confidence
              </span>
            )}
          </div>
        </div>

        <dl className="mt-4 grid grid-cols-1 gap-x-6 gap-y-3.5 sm:grid-cols-2">
          {fieldEntries.map((field) => {
            const isMissing =
              !field.value || missingFields.includes(field.key);
            return (
              <div
                key={field.key}
                className={field.key === "bank_number" ? "sm:col-span-2" : ""}
              >
                <dt className="text-[11.5px] uppercase tracking-wider text-ink-tertiary">
                  {field.label}
                </dt>
                <dd
                  className={`mt-0.5 break-all text-[14px] ${
                    field.mono ? "font-mono text-[13px]" : ""
                  } ${isMissing ? "italic text-ochre" : "text-ink"}`}
                >
                  {field.value ?? "Missing"}
                </dd>
              </div>
            );
          })}
        </dl>

        {warnings.length > 0 && (
          <div className="mt-4 border-t border-rule pt-3 text-[12.5px] text-ochre">
            {warnings.map((w, i) => (
              <p key={i} className="leading-relaxed">
                &bull; {w}
              </p>
            ))}
          </div>
        )}
      </section>

      {/* Verification Checks Matrix (editorial ruled list) */}
      <section>
        <h3 className="font-serif text-[19px] font-medium text-ink">
          Verification ledger
        </h3>
        <div className="mt-2.5 divide-y divide-rule border-y border-rule">
          {checks.map((row) => (
            <div
              key={row.label}
              className="flex items-start justify-between gap-4 py-3"
            >
              <div className="flex min-w-0 items-start gap-2.5">
                <span className="mt-0.5">
                  <StatusGlyph status={row.status} />
                </span>
                <div className="min-w-0">
                  <p className="text-[13.5px] font-medium text-ink">
                    {row.label}
                  </p>
                  <p className="text-[12.5px] leading-snug text-ink-secondary">
                    {row.detail}
                  </p>
                </div>
              </div>
              {row.mono && (
                <span className="shrink-0 font-mono text-[12px] tabular-nums text-ink">
                  {row.mono}
                </span>
              )}
            </div>
          ))}
        </div>
      </section>

      {/* Report & Extracted Markdown Tabs */}
      {(hasReport || hasMarkdown) && (
        <section className="rounded-xl border border-rule bg-surface">
          <div className="flex items-center gap-5 border-b border-rule px-5">
            {hasReport && (
              <button
                type="button"
                onClick={() => setActiveTab("report")}
                className={`relative py-3 text-[13px] font-medium transition-colors ${
                  activeTab === "report"
                    ? "text-ink"
                    : "text-ink-tertiary hover:text-ink-secondary"
                }`}
              >
                <span className="inline-flex items-center gap-1.5">
                  <FileText className="h-3.5 w-3.5" />
                  Audit report
                </span>
                {activeTab === "report" && (
                  <span className="absolute inset-x-0 bottom-0 h-[1.5px] bg-accent" />
                )}
              </button>
            )}
            {hasMarkdown && (
              <button
                type="button"
                onClick={() => setActiveTab("source")}
                className={`relative py-3 text-[13px] font-medium transition-colors ${
                  activeTab === "source"
                    ? "text-ink"
                    : "text-ink-tertiary hover:text-ink-secondary"
                }`}
              >
                Extracted markdown
                {activeTab === "source" && (
                  <span className="absolute inset-x-0 bottom-0 h-[1.5px] bg-accent" />
                )}
              </button>
            )}
          </div>

          <div className="p-5 sm:p-6">
            {activeTab === "report" && hasReport ? (
              <div className="audit-prose">
                <ReactMarkdown remarkPlugins={[remarkGfm]}>
                  {result.final_report || ""}
                </ReactMarkdown>
              </div>
            ) : (
              <pre className="max-h-[420px] overflow-auto whitespace-pre-wrap break-words rounded-lg bg-surface-muted p-4 font-mono text-[12px] leading-relaxed text-ink">
                {result.markdown || "No extracted text available."}
              </pre>
            )}
          </div>
        </section>
      )}

      {/* Collapsible Tool Trace Inspector */}
      {toolCalls.length > 0 && (
        <section className="border-y border-rule">
          <button
            type="button"
            onClick={() => setTraceOpen((prev) => !prev)}
            aria-expanded={traceOpen}
            className="flex w-full items-center justify-between gap-3 py-3 text-left text-[13px] text-ink-secondary transition-colors hover:text-ink"
          >
            <span className="inline-flex items-center gap-2 font-medium">
              <Wrench className="h-3.5 w-3.5 text-ink-tertiary" />
              Tool trace
              <span className="rounded-full bg-surface-muted px-2 py-0.5 font-mono text-[11px] text-ink-secondary">
                {toolCalls.length}
              </span>
            </span>
            {traceOpen ? (
              <ChevronDown className="h-4 w-4 text-ink-tertiary" />
            ) : (
              <ChevronRight className="h-4 w-4 text-ink-tertiary" />
            )}
          </button>

          {traceOpen && (
            <div className="divide-y divide-rule border-t border-rule pb-2">
              {toolCalls.map((call, idx) => {
                const expanded = openToolIndex === idx;
                return (
                  <div key={`${call.tool}-${idx}`} className="py-2.5">
                    <button
                      type="button"
                      onClick={() =>
                        setOpenToolIndex(expanded ? null : idx)
                      }
                      className="flex w-full items-center justify-between gap-2 text-left"
                    >
                      <span className="flex items-center gap-2">
                        <span
                          className={`h-2 w-2 rounded-full ${
                            call.ok === false ? "bg-rust" : "bg-accent"
                          }`}
                        />
                        <span className="font-mono text-[12.5px] font-medium text-ink">
                          {call.tool}
                        </span>
                      </span>
                      <span className="text-[11.5px] text-ink-tertiary">
                        {expanded ? "Hide JSON" : "Inspect"}
                      </span>
                    </button>

                    {expanded && (
                      <div className="mt-2.5 grid gap-2 sm:grid-cols-2">
                        <div>
                          <p className="mb-1 text-[11px] uppercase tracking-wider text-ink-tertiary">
                            Input
                          </p>
                          <pre className="max-h-[220px] overflow-auto rounded-lg bg-surface-muted p-2.5 font-mono text-[11px] text-ink">
                            {JSON.stringify(call.input ?? {}, null, 2)}
                          </pre>
                        </div>
                        <div>
                          <p className="mb-1 text-[11px] uppercase tracking-wider text-ink-tertiary">
                            Output
                          </p>
                          <pre className="max-h-[220px] overflow-auto rounded-lg bg-surface-muted p-2.5 font-mono text-[11px] text-ink">
                            {JSON.stringify(call.output ?? {}, null, 2)}
                          </pre>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}
    </div>
  );
}

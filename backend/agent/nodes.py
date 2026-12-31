import asyncio
import json
import re

from langchain_core.messages import HumanMessage
from langgraph.types import interrupt
from pydantic import BaseModel, Field

from agent.rules_engine import build_facts, evaluate
from invoice_markdown import pdf_to_markdown_safe
from logging_utils import log_event


MIN_PDF_CONFIDENCE = 0.85


class ExtractedInvoice(BaseModel):
    """Structured invoice payload extracted strictly from Markdown."""
    invoice_number: str | None = Field(default=None)
    s_name: str | None = Field(default=None)
    bank_number: str | None = Field(default=None)
    product_name: str | None = Field(default=None)
    value: float | None = Field(default=None)
    quantity: float | None = Field(default=None)
    date: str | None = Field(default=None)


def _coerce_text(content) -> str:
    """Normalize LangChain message content (str or list of blocks) to text."""
    if content is None:
        return ""
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts = []
        for item in content:
            if isinstance(item, str):
                parts.append(item)
            elif isinstance(item, dict) and item.get("type") == "text":
                parts.append(item.get("text", ""))
        return "\n".join(parts)
    return str(content)


def _extract_json_block(text: str) -> dict:
    """Fallback parser if an LLM wraps JSON in think tags, prose, or fences."""
    cleaned = re.sub(r"<think>.*?</think>", "", text, flags=re.DOTALL).strip()
    if not cleaned:
        raise ValueError(
            "LLM returned empty content (likely consumed max_tokens on reasoning "
            "or failed to produce JSON)"
        )
    fence = re.search(r"```(?:json)?\s*(\{.*?\})\s*```", cleaned, re.DOTALL)
    if fence:
        cleaned = fence.group(1)
    else:
        brace = re.search(r"\{.*\}", cleaned, re.DOTALL)
        if brace:
            cleaned = brace.group(0)
    return json.loads(cleaned)


def _inv_label(state) -> str:
    inv = state.get("invoice") or {}
    return inv.get("invoice_number") or state.get("pdf_path") or "UNKNOWN"


async def parse_pdf_node(state):
    """Convert uploaded PDF file to Markdown using pdf_to_markdown_safe."""
    pdf_path = state["pdf_path"]
    print("Step 1:Parsing PDF")
    try:
        md = pdf_to_markdown_safe(pdf_path)
        log_event(pdf_path, "pdf_to_markdown", {
            "page_confidence": md.page_confidence,
            "used_ocr": md.used_ocr,
            "warnings": md.warnings,
            "markdown_length": len(md.markdown),
        })
        print(f"Markdown: {md.markdown[:50]}...")
        return {
            "markdown": md.markdown,
            "page_confidence": md.page_confidence,
            "used_ocr": md.used_ocr,
            "extraction_warnings": md.warnings,
        }
    except Exception as e:
        err = str(e)
        log_event(pdf_path, "pdf_to_markdown_error", {"error": err})
        return {
            "markdown": "",
            "page_confidence": 0.0,
            "used_ocr": False,
            "extraction_warnings": [err],
            "extraction_error": err,
        }


async def extract_invoice_node(state, extract_llm):
    """Use an LLM to extract the structured invoice dict from Markdown."""
    markdown = state.get("markdown")
    prompt = f"""Extract invoice fields strictly from the Markdown below.
Return ONLY a JSON object with these exact keys:
- "invoice_number": string or null
- "s_name": supplier/vendor name (string or null)
- "bank_number": bank account / IBAN number (string or null)
- "product_name": main invoiced product or service name (string or null)
- "value": total invoice amount as a number (number or null)
- "quantity": quantity or hours as a number (number or null)
- "date": invoice date in YYYY-MM-DD format if unambiguous, else as written (string or null)

Rules:
- Never guess, invent, or silently correct missing values; use null if not explicitly present.
- Do not include currency symbols in "value".

Invoice Markdown:
{markdown}"""

    label = state.get("pdf_path") or "UNKNOWN"

    print("Step 2:Extracting Invoice, markdow :\n", markdown[:50],"...")

    structured_error = None
    raw_preview = None
    finish_reason = None

    try:
        try:
            structured = extract_llm.with_structured_output(ExtractedInvoice)
            parsed = await structured.ainvoke([HumanMessage(prompt)])
            if parsed is None:
                raise ValueError("with_structured_output returned None")
            invoice = parsed.model_dump()
        except Exception as s_err:
            structured_error = str(s_err)
            resp = await extract_llm.ainvoke([HumanMessage(prompt)])
            finish_reason = (getattr(resp, "response_metadata", None) or {}).get(
                "finish_reason"
            )
            raw_text = _coerce_text(resp.content)
            raw_preview = raw_text[:300]
            invoice = ExtractedInvoice.model_validate(
                _extract_json_block(raw_text)).model_dump()

        log_event(invoice.get("invoice_number") or label, "extract_invoice",
                  {"invoice": invoice})
        print(f"--------------------------------- invoice: \n{invoice}")
        return {"invoice": invoice}
    except Exception as e:
        err = str(e)
        log_event(label, "extract_invoice_error", {
            "error": err,
            "structured_error": structured_error,
            "finish_reason": finish_reason,
            "raw_preview": raw_preview,
        })
        print(f"--------------------------------- ERROR ------------------------------------")
        return {
            "invoice": {},
            "extraction_error": f"LLM extraction failed: {err}",
        }


REQUIRED_CHECK_KEYS = {
    "supplier": "supplier_state",
    "duplicate": "duplicate",
    "purchase_order": "po_found",
    "product_match": "product_match",
}

MAX_ATTEMPTS = 2          
RETRY_DELAY_S = 0.5


async def _call(tool_fn, **kwargs):
    """Call a DB tool with one retry. Returns (result_dict, ok)."""
    last_err = None
    for attempt in range(MAX_ATTEMPTS):
        try:
            return tool_fn(**kwargs), True
        except Exception as e:                      
            last_err = str(e)
            if attempt == 0:
                await asyncio.sleep(RETRY_DELAY_S)
    return {"error": last_err}, False


async def investigate_node(state, db_tools):
    """One deterministic round of fact-gathering.

    No LLM in the loop: no hallucinated checks, no retry storms,
    no repeated identical calls. Each call is cached by (name, args).
    """
    inv = state["invoice"]
    calls, cache = [], {}

    async def run(name, fn, **kwargs):
        key = (name, json.dumps(kwargs, sort_keys=True))
        if key in cache:                            # dedupe
            return cache[key]
        result, ok = await _call(fn, **kwargs)
        calls.append({"tool": name, "input": kwargs,
                      "output": result, "ok": ok})
        log_event(_inv_label(state), "tool_call",
                  {"tool": name, "input": kwargs,
                   "output": result, "ok": ok})
        cache[key] = (result, ok)
        return cache[key]

    supplier, supplier_ok = await run(
        "get_supplier", db_tools.get_supplier, s_name=inv.get("s_name"))
    dup, dup_ok = await run(
        "find_duplicate_invoice", db_tools.find_duplicate_invoice,
        invoice_number=inv.get("invoice_number"))
    po, po_ok = await run(
        "get_purchase_order", db_tools.get_purchase_order,
        invoice_number=inv.get("invoice_number"))

    return {"tool_calls": calls, "raw_results": {
        "supplier": {"result": supplier, "ok": supplier_ok},
        "duplicate": {"result": dup, "ok": dup_ok},
        "purchase_order": {"result": po, "ok": po_ok},
    }}


def validate_node(state, db_tools=None):
    """Turn raw tool results into typed facts for the rule engine."""
    facts = build_facts(state["invoice"], state["raw_results"])
    log_event(_inv_label(state), "validation",
              {k: v for k, v in facts.items() if k != "invoice"})
    return {"facts": facts}


def verify_node(state):
    """Reconciliation gate: every REQUIRED_CHECK must be resolved.

    Exists so a partial tool failure can never silently flow into a
    decision. Fail-closed by construction.
    """
    facts = state["facts"]
    unresolved = list(facts.get("unresolved") or [])
    for check, fact_key in REQUIRED_CHECK_KEYS.items():
        if fact_key not in facts and check not in unresolved:
            unresolved.append(check)

    confidence = state.get("page_confidence")
    warnings = state.get("extraction_warnings") or []
    if (confidence is not None and confidence < MIN_PDF_CONFIDENCE) or warnings:
        if "pdf_confidence" not in unresolved:
            unresolved.append("pdf_confidence")

    if unresolved:
        log_event(_inv_label(state), "verify",
                  {"unresolved": unresolved})
    return {"facts": {**facts, "unresolved": unresolved}}


def decide_node(state):
    outcome = evaluate(state["facts"])
    log_event(_inv_label(state), "decision", {
        "decision": outcome["decision"],
        "triggered_rules": outcome["triggered_rules"],
        "evidence": outcome["evidence"],
    })
    return {"decision": outcome["decision"],
            "triggered_rules": outcome["triggered_rules"],
            "evidence": outcome["evidence"]}


async def human_review_node(state):
    """Interrupt for human judgment. Fail-closed default: refuse."""
    facts = state.get("facts") or {}
    review = interrupt({
        "invoice": state.get("invoice") or {},
        "facts": {k: v for k, v in facts.items() if k != "invoice"},
        "triggered_rules": state.get("triggered_rules", []),
        "evidence": state.get("evidence", []),
        "extraction_error": state.get("extraction_error"),
        "reason": "Escalation rule triggered or checks unresolved - "
                  "human decision required",
    })
    decision = (review or {}).get("decision", "refuse")
    if decision not in ("approve", "refuse"):
        decision = "refuse"             # never invent a third outcome
    log_event(_inv_label(state), "human_decision",
              {"decision": decision})
    return {"decision": decision}


async def report_node(state, llm):
    raw_facts = state.get("facts") or {}
    facts = json.dumps({k: v for k, v in raw_facts.items()
                        if k != "invoice"})
    prompt = f"""Write a concise audit report.
Facts: {facts}
Decision: {state["decision"]}
Triggered rules: {json.dumps(state.get("triggered_rules", []))}
Evidence: {json.dumps(state.get("evidence", []))}
Tool calls: {json.dumps(state.get("tool_calls", []))}
Cite the exact triggered rule and tool output as evidence.
Never invent checks that were not performed."""
    report = (await llm.ainvoke([HumanMessage(prompt)])).content
    log_event(_inv_label(state), "report",
              {"report": report})
    return {"final_report": report}
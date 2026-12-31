"""Single source of truth for invoice decisions.

Mirrors rules.md 1:1. Change rules HERE, not in scattered if/else blocks.
Every rule returns evidence so the report can cite exactly what fired.
"""
from dataclasses import dataclass
from typing import Any, Callable

REQUIRED_FIELDS = ("invoice_number", "s_name", "bank_number",
                   "product_name", "value", "date")
LIMITS = {"max_total": 1000.0, "max_quantity": 50}


@dataclass(frozen=True)
class Rule:
    rule_id: str
    decision: str                       # approve | escalate | refuse
    condition: Callable[[dict], bool]
    evidence: Callable[[dict], str]


def _missing_fields(inv: dict) -> list[str]:
    return [f for f in REQUIRED_FIELDS
            if inv.get(f) in (None, "")]


# Ordered: refuse rules are evaluated before escalate, escalate before approve.
RULES = [
    Rule("duplicate_invoice", "refuse",
         lambda f: f["duplicate"] is True,
         lambda f: f"Invoice number already exists in ledger "
                   f"({f['duplicate_evidence']})"),
    Rule("product_type_mismatch", "refuse",
         lambda f: f.get("product_match") is False,
         lambda f: f"Product '{f['invoice'].get('product_name')}' does not "
                   f"match supplier registered type "
                   f"'{f.get('supplier_product_type')}'"),
    Rule("bank_account_mismatch", "escalate",
         lambda f: f.get("bank_match") is False,
         lambda f: f"Invoice bank account differs from registered supplier "
                   f"account (possible account-change / BEC fraud)"),
    Rule("missing_required_values", "escalate",
         lambda f: bool(f["missing_fields"]),
         lambda f: f"Missing required values: {', '.join(f['missing_fields'])}"),
    Rule("supplier_not_verified", "escalate",
         lambda f: f.get("supplier_state") != "verified",
         lambda f: f"Supplier state is '{f.get('supplier_state')}' "
                   f"(expected 'verified')"),
    Rule("over_total_limit", "escalate",
         lambda f: isinstance(f.get("total"), (int, float))
                   and f["total"] > LIMITS["max_total"],
         lambda f: f"Total {f['total']} exceeds limit "
                   f"{LIMITS['max_total']}"),
    Rule("over_quantity_limit", "escalate",
         lambda f: (f.get("quantity") or 0) > LIMITS["max_quantity"],
         lambda f: f"Quantity {f.get('quantity')} exceeds limit "
                   f"{LIMITS['max_quantity']}"),
    Rule("over_po_limit", "escalate",
         lambda f: f.get("delta") is not None and f["delta"] > 0,
         lambda f: f"Invoice exceeds authorized PO by {f['delta']}"),
    Rule("product_unknown", "escalate",
         lambda f: f.get("product_match") is None,
         lambda f: "Cannot verify product: supplier record or product "
                   "name unavailable"),
]


def evaluate(facts: dict) -> dict:
    """Return {decision, triggered_rules, evidence}.

    Fail-closed: unresolved checks force escalation regardless of rules.
    """
    unresolved = facts.get("unresolved") or []
    if unresolved:
        return {"decision": "escalate",
                "triggered_rules": ["unresolved_checks"],
                "evidence": ["Checks could not be completed "
                             f"({', '.join(unresolved)}). Escalating "
                             "per policy: if uncertain, ESCALATE."]}

    triggered = [r for r in RULES if _safe(r.condition, facts)]
    for r in triggered:
        if r.decision == "refuse":
            return {"decision": "refuse",
                    "triggered_rules": [r.rule_id],
                    "evidence": [r.evidence(facts)]}
    for r in triggered:
        if r.decision == "escalate":
            return {"decision": "escalate",
                    "triggered_rules": [r.rule_id],
                    "evidence": [r.evidence(facts)]}
    return {"decision": "approve", "triggered_rules": [],
            "evidence": ["All required checks passed; supplier verified, "
                         "product matches registered type, within limits."]}


def _safe(cond: Callable, facts: dict) -> bool:
    try:
        return bool(cond(facts))
    except Exception:
        return False


def collect_facts(invoice: dict) -> dict:
    """Facts derivable from the invoice alone (no DB)."""
    return {
        "invoice": invoice,
        "missing_fields": _missing_fields(invoice),
        "total": invoice.get("value"),
        "quantity": invoice.get("quantity", 1),
    }


def build_facts(invoice: dict, raw: dict) -> dict:
    """Turn raw tool results into typed facts for the rule engine."""
    facts = collect_facts(invoice)
    unresolved = []

    # --- supplier ---
    s = raw["supplier"]
    if not s["ok"]:
        unresolved.append("supplier")
    else:
        sup = s["result"].get("supplier") or {}
        facts["supplier_state"] = sup.get("state")
        facts["supplier_product_type"] = sup.get("product_type")
        facts["bank_match"] = (
            None if not sup
            else (invoice.get("bank_number") == sup.get("bank_number")))
        if not s["result"].get("found"):
            facts["supplier_state"] = "unknown"

    # --- duplicate ---
    d = raw["duplicate"]
    if not d["ok"]:
        unresolved.append("duplicate")
        facts["duplicate"] = None
    else:
        facts["duplicate"] = d["result"].get("duplicate", False)
        existing = d["result"].get("existing") or {}
        facts["duplicate_evidence"] = (
            f"ledger record: value={existing.get('value')}, "
            f"date={existing.get('date')}" if existing else "n/a")

    # --- purchase order ---
    p = raw["purchase_order"]
    if not p["ok"]:
        unresolved.append("purchase_order")
        facts["delta"] = None
    elif not p["result"].get("found"):
        facts["po_found"] = False
        facts["delta"] = None           # no PO: nothing to exceed
    else:
        facts["po_found"] = True
        po_value = p["result"]["po"]["value"]
        facts["delta"] = (
            round(invoice["value"] - po_value, 2)
            if invoice.get("value") is not None else None)

    # --- product match (needs supplier result) ---
    if ("supplier" in unresolved
            or facts.get("supplier_product_type") is None
            or not invoice.get("product_name")):
        facts["product_match"] = None
        if "supplier" not in unresolved:
            unresolved.append("product_match")
    else:
        facts["product_match"] = (
            invoice["product_name"] == facts["supplier_product_type"])

    facts["unresolved"] = unresolved
    return facts

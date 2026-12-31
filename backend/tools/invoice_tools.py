import json
import os
import sqlite3
from pathlib import Path

DB = os.environ.get("INVOICES_DB", "invoices.db")
RULES = Path(os.environ.get("RULES_PATH", "rules.md")).read_text()


def _q(sql, params=()):
    conn = sqlite3.connect(DB)
    conn.row_factory = sqlite3.Row
    row = conn.execute(sql, params).fetchone()
    conn.close()
    return dict(row) if row else None


def get_supplier(s_name: str) -> dict:
    """Look up a supplier. Returns verified state, bank number, product_type."""
    row = _q("SELECT * FROM suppliers WHERE s_name = ?", (s_name,))
    return {"found": bool(row), "supplier": row}


def find_duplicate_invoice(invoice_number: str) -> dict:
    """Check whether an invoice number already exists in the ledger.

    CONTRACT: `invoices` is the ledger of previously processed invoices.
    The pipeline must call this BEFORE inserting the new invoice, so any
    hit is a genuine duplicate payment attempt, never the row being
    audited.
    """
    row = _q("SELECT * FROM invoices WHERE invoice_number = ?", (invoice_number,))
    return {"duplicate": bool(row), "existing": row}


def get_purchase_order(invoice_number: str) -> dict:
    """Return the authorized PO amount for this invoice."""
    row = _q("SELECT * FROM purchase_orders WHERE invoice_number = ?", (invoice_number,))
    return {"found": bool(row), "po": row}


def get_invoice_rules() -> str:
    """Return the agent rules (rules.md)."""
    return RULES


def list_recent_invoices(s_name: str, limit: int = 10) -> dict:
    """Recent invoices for a supplier - used for anomaly context."""
    conn = sqlite3.connect(DB)
    conn.row_factory = sqlite3.Row
    rows = conn.execute(
        "SELECT * FROM invoices WHERE s_name = ? ORDER BY date DESC LIMIT ?",
        (s_name, limit),
    ).fetchall()
    conn.close()
    return {"invoices": [dict(r) for r in rows]}


def log_audit_event(invoice_number: str, event: str, payload: dict) -> dict:
    """Append an audit event to log.md."""
    from logging_utils import log_event
    log_event(invoice_number, event, payload)
    return {"logged": True}
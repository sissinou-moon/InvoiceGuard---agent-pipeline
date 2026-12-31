import asyncio
import os
import shutil
import sqlite3
import sys
import tempfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

TMP = tempfile.mkdtemp(prefix="inv_eval_")
os.environ["INVOICES_DB"] = os.path.join(TMP, "invoices.db")
os.environ["LOG_PATH"] = os.path.join(TMP, "log.md")
os.environ["RULES_PATH"] = os.path.join(
    os.path.dirname(os.path.abspath(__file__)), "rules.md")
shutil.copyfile(
    os.path.join(os.path.dirname(os.path.abspath(__file__)), "invoices.db"),
    os.environ["INVOICES_DB"])

from langgraph.types import Command          # noqa: E402

from agent.graph import build_graph          # noqa: E402
from tools import invoice_tools              # noqa: E402


class MockLLM:
    """Minimal LLM stub: report_node only needs .ainvoke -> .content."""
    async def ainvoke(self, messages):
        return type("R", (), {"content": "[mock report]"})()


def inv(number, supplier, product, value, qty=5,
        bank="DE89-3704-0044-0532-0130-00", date="2026-02-01"):
    return {"invoice_number": number, "s_name": supplier,
            "bank_number": bank, "product_name": product,
            "value": value, "quantity": qty, "date": date}


ACME = "DE89-3704-0044-0532-0130-00"
SCENARIOS = [
    # (name, invoice, expected_decision, human_input, notes)
    ("clean approve", inv("INV-9001", "Acme Corp", "Widgets", 500),
     "approve", None, "verified, under limits, PO covers it"),
    ("duplicate refuse", inv("INV-1041", "Acme Corp", "Widgets", 9000),
     "refuse", None, "invoice number already in ledger"),
    ("over PO escalate", inv("INV-9002", "Acme Corp", "Widgets", 12500),
     "escalate", {"decision": "refuse"}, "delta +2500 over PO"),
    ("unverified supplier escalate",
     inv("INV-9003", "Initech", "Software", 800, qty=5,
         bank="GB29-NWBK-6016-1331-9268-19"),
     "escalate", {"decision": "refuse"}, "Initech is unverified"),
    ("over $1000 escalate", inv("INV-9004", "Acme Corp", "Widgets", 1500),
     "escalate", {"decision": "approve"}, "total > $1000 rule"),
    ("qty > 50 escalate",
     inv("INV-9005", "Acme Corp", "Widgets", 500, qty=60),
     "escalate", {"decision": "refuse"}, "quantity limit"),
    ("product mismatch refuse",
     inv("INV-9006", "Acme Corp", "Gadgets", 500),
     "refuse", None, "Acme sells Widgets, not Gadgets"),
    ("missing field escalate",
     {**inv("INV-9007", "Acme Corp", "Widgets", 500), "value": None},
     "escalate", {"decision": "refuse"}, "missing required value"),
    ("bank mismatch escalate",
     inv("INV-9008", "Acme Corp", "Widgets", 500, bank="DE00-0000-0000"),
     "escalate", {"decision": "refuse"}, "possible BEC / account change"),
]


async def run_one(graph, invoice):
    config = {"configurable": {"thread_id": invoice["invoice_number"]}}
    result = await graph.ainvoke(
        {"user_query": "Audit this invoice", "invoice": invoice}, config)
    paused = bool(result.get("__interrupt__"))
    return result, paused, config


async def main():
    graph = build_graph(MockLLM(), invoice_tools)
    passed = failed = 0
    for name, invoice, expected, human, notes in SCENARIOS:
        result, paused, config = await run_one(graph, invoice)
        decision = result.get("decision")
        if expected == "escalate":
            ok = (decision == "escalate") and paused
            if paused:
                resumed = await graph.ainvoke(Command(resume=human), config)
                ok = ok and (resumed.get("decision") == human["decision"])
                detail = f"paused={paused}, resumed={resumed.get('decision')}"
            else:
                detail = f"paused={paused} (expected interrupt)"
        else:
            ok = (decision == expected) and not paused
            detail = f"paused={paused}"
        passed, failed = passed + ok, failed + (not ok)
        mark = "PASS" if ok else "FAIL"
        print(f"[{mark}] {name:<28} expected={expected:<8} "
              f"got={str(decision):<8} {detail:<28} ({notes})")
    print(f"\n{passed}/{passed + failed} scenarios passed")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    asyncio.run(main())
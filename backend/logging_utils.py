import json
import os
from datetime import datetime, timezone

LOG_FILE = os.environ.get("LOG_PATH", "log.md")


def log_event(invoice_number: str, event: str, payload: dict):
    entry = (
        f"\n## {datetime.now(timezone.utc).isoformat()} — `{event}` — {invoice_number}\n"
        f"```json\n{json.dumps(payload, indent=2, default=str)}\n```\n"
    )
    with open(LOG_FILE, "a", encoding="utf-8") as f:
        f.write(entry)
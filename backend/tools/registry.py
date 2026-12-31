
import asyncio
import os
import sys

from toolregistry import ToolRegistry
from toolregistry_server import serve_mcp
from tools import invoice_tools

registry = ToolRegistry()

registry.register(invoice_tools.get_supplier)
registry.register(invoice_tools.find_duplicate_invoice)
registry.register(invoice_tools.get_purchase_order)
registry.register(invoice_tools.get_invoice_rules)
registry.register(invoice_tools.list_recent_invoices)
registry.register(invoice_tools.log_audit_event)


if __name__ == "__main__":
    if sys.platform == "win32":
        asyncio.set_event_loop_policy(
            asyncio.WindowsSelectorEventLoopPolicy()
        )

    host = os.environ.get("MCP_HOST", "127.0.0.1")
    port = int(os.environ.get("MCP_PORT", "8001"))
    serve_mcp(registry=registry, transport="streamable-http", host=host, port=port)

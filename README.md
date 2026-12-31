# Invoice Audit Agent

**Deterministic accounts-payable auditing powered by a fail-closed LangGraph state machine, MCP tool registry, human-in-the-loop checkpoints, and a Next.js review desk.**

> **Engineering principle:** *Decisions by code. Language by LLM. Authority by humans.*
>
> Most "AI agent" demos ask an LLM to decide whether to pay an invoice. That fails in production: hallucinated checks, silent policy drift, non-deterministic outcomes, and retry storms. This system keeps the LLM strictly at the **edges** (structured extraction from PDF Markdown and evidence-grounded narrative reporting) while a **declarative rule engine** and **fail-closed state machine** control every dollar.

---

## Table of Contents

- [Why This Exists](#why-this-exists)
- [Architecture](#architecture)
- [How to Start](#how-to-start)
  - [Option A: Docker Compose (Recommended)](#option-a-docker-compose-recommended)
  - [Option B: Local Development](#option-b-local-development)
  - [Running the Evaluation Suite](#running-the-evaluation-suite)
- [Decision Rules Matrix](#decision-rules-matrix)
- [Senior Design Decisions](#senior-design-decisions)
- [API Reference](#api-reference)
- [MCP Tool Surface](#mcp-tool-surface)
- [Environment Variables](#environment-variables)
- [Project Structure](#project-structure)
- [Verification & Evals](#verification--evals)
- [Security Notes](#security-notes)
- [Production Roadmap](#production-roadmap)

---

## Why This Exists

Accounts-payable fraud is rarely exotic: duplicate invoices, amounts exceeding the authorized purchase order, silently swapped bank accounts (BEC fraud), unverified vendors, and unregistered product types. Catching them requires three consistent ledger lookups and a strict policy engine—yet manual teams miss them under volume.

**The core scenario:**

> A **$12,500** supplier PDF invoice arrives for `INV-1042`. The pipeline extracts the structured payload, checks the ledger, detects that the authorized PO is only **$10,000** (`delta = +$2,500`) and that `INV-1042` **already exists in the ledger**, refuses the duplicate automatically, attaches exact ledger evidence, logs every node transition, and blocks payment unless a human explicitly intervenes on an escalation path.

---

## Architecture

Unlike a linear chain (`prompt → model → output`), invoice auditing is a **stateful, resumable workflow** that must branch on uncertainty, pause for human approval across arbitrary wait times, and guarantee zero side-effects from unverified data.

```mermaid
flowchart LR
    Start([START]) --> Entry{"Input type"}
    Entry -->|PDF upload| Parse["parse_pdf<br/>(pdfmux → Markdown)"]
    Entry -->|Markdown| Extract["extract_invoice<br/>(LLM → Pydantic)"]
    Entry -->|Structured JSON| Inv["investigate<br/>(3 cached DB calls, 1 retry)"]

    Parse -->|ok| Extract
    Parse -->|"parse error (fail-closed)"| Human["human_review<br/>(LangGraph interrupt)"]

    Extract -->|ok| Inv
    Extract -->|"extract error (fail-closed)"| Human

    Inv --> Val["validate<br/>(raw results → typed facts)"]
    Val --> Ver["verify<br/>(fail-closed gate + confidence check)"]

    Ver -->|"unresolved checks or low PDF confidence"| Human
    Ver -->|all checks resolved| Dec["decide<br/>(declarative rule engine)"]

    Dec -->|approve| Rep["report<br/>(LLM, evidence-grounded)"]
    Dec -->|refuse| Rep
    Dec -->|escalate| Human

    Human -->|"approve / refuse (default: refuse)"| Rep
    Rep --> End([END])
```

### Node Breakdown

| Node | Responsibility | LLM? | Failure Mode |
| --- | --- | :---: | --- |
| `parse_pdf` | Converts uploaded PDF to Markdown with confidence score & OCR warnings via `pdfmux` | No | Fail-closed → `human_review` |
| `extract_invoice` | Extracts strict `ExtractedInvoice` schema (Pydantic + JSON fallback) without guessing missing values | **Yes** | Fail-closed → `human_review` |
| `investigate` | Runs 3 cached DB lookups (`get_supplier`, `find_duplicate_invoice`, `get_purchase_order`), 1 retry each, real `ok` flags | No | Marks check `unresolved` |
| `validate` | Transforms raw tool payloads into typed facts (PO delta, bank match, product match, missing fields) | No | Marks dependent checks `unresolved` |
| `verify` | Reconciliation gate enforcing all required checks resolved + `page_confidence >= 0.85` and zero PDF warnings | No | Bypasses `decide` → `human_review` |
| `decide` | Evaluates declarative rules in `agent/rules_engine.py` (1:1 mirror of `rules.md`) with attached evidence | No | Returns `refuse`, `escalate`, or `approve` |
| `human_review` | Triggers LangGraph `interrupt()` with full evidence packet; resumes via `Command(resume=...)` | No | Invalid/missing decision defaults to `refuse` |
| `report` | Generates concise audit narrative citing exact triggered rules and tool outputs; forbids inventing checks | **Yes** | Logged to audit trail |

### Runtime Topology (Docker Compose)

| Service | Container | Port | Role |
| --- | --- | --- | --- |
| `mcp` | `invoice-audit-mcp` | `8001` | Native Streamable HTTP MCP server exposing 6 registered tools (`http://127.0.0.1:8001/mcp`) |
| `backend` | `invoice-audit-backend` | `8000` | FastAPI + LangGraph audit pipeline (`/health`, `/invoices/process`, `/invoices/{thread_id}/resume`) |
| `frontend` | `invoice-audit-frontend` | `3000` | Next.js 15 + React 19 + Tailwind CSS v4 audit review desk |
| `audit_data` | Named Docker volume | `/app/data` | Shared SQLite ledger (`invoices.db`) and structured audit log (`log.md`) across `mcp` and `backend` |

---

## How to Start

### Prerequisites

- **Option A (Docker):** [Docker Desktop](https://www.docker.com/products/docker-desktop/) (Compose v2+)
- **Option B (Local):** Python **3.12+**, Node.js **20+** (22 recommended), npm
- An [OpenRouter](https://openrouter.ai/) API key (`OPENROUTER_API_KEY`) for PDF extraction and audit report generation *(not required to run the eval suite)*

---

### Option A: Docker Compose (Recommended)

Starts the **MCP server**, **FastAPI backend**, and **Next.js frontend** with health checks, non-root containers, shared persistent SQLite storage, and automatic database seeding on first boot.

1. **Configure environment variables:**

   If you already have `backend/.env` with `OPENROUTER_API_KEY`, Docker Compose picks it up automatically. Otherwise, create a root `.env` from the template:

   ```bash
   cp .env.example .env
   ```

   Edit `.env` and set your real `OPENROUTER_API_KEY`.

2. **Build and launch all three services:**

   ```bash
   docker compose up --build
   ```

   Add `-d` to run detached in the background.

3. **Verify everything is running:**

   - **Frontend (Audit Desk):** http://localhost:3000
   - **Backend API & Swagger Docs:** http://localhost:8000/docs
   - **Backend Health Check:** http://localhost:8000/health
   - **MCP Server Endpoint:** http://127.0.0.1:8001/mcp

4. **Common Docker commands:**

   ```bash
   # View live logs for all services
   docker compose logs -f

   # Stop containers (preserves SQLite ledger & log.md volume)
   docker compose down

   # Reset the seeded database and audit log cleanly
   docker compose down -v
   docker compose up --build

   # Run the graded eval suite inside the backend container (no API key needed)
   docker compose exec backend python eval.py
   ```

> **Note:** `NEXT_PUBLIC_API_BASE_URL` is baked into the Next.js bundle at build time. If you change it in `.env`, rebuild the frontend with `docker compose up --build frontend`.

---

### Option B: Local Development

Open **three terminals** from the project root.

#### 1. Backend setup (one-time)

```powershell
cd backend
python -m venv venv
.\venv\Scripts\Activate.ps1
pip install -r requirements.txt
```

*(On macOS/Linux: `source venv/bin/activate`)*

If you need to recreate/seed `invoices.db` locally, run `py db.py` (when available) or use the existing `backend/invoices.db`.

#### 2. Terminal 1 — Start the MCP Tool Server

```powershell
cd backend
.\venv\Scripts\Activate.ps1
py -m tools.registry
```

Expected output:

```text
INFO | Native MCP server 'ToolRegistry Server' created for RouteTable
INFO | Starting MCP server with streamable-http transport
INFO | Registered 6 tool(s)
INFO | HTTP endpoint: http://127.0.0.1:8001/mcp
```

#### 3. Terminal 2 — Start the FastAPI Backend

```powershell
cd backend
.\venv\Scripts\Activate.ps1
$env:OPENROUTER_API_KEY="your_openrouter_api_key_here"
py -m uvicorn main:app --reload
```

*(On macOS/Linux: `export OPENROUTER_API_KEY="your_openrouter_api_key_here" && uvicorn main:app --reload`)*

API available at `http://127.0.0.1:8000` (docs at `/docs`).

#### 4. Terminal 3 — Start the Next.js Frontend

```powershell
cd frontend
npm install
# Optional: create .env.local from .env.example if pointing to a custom backend URL
npm.cmd run dev
```

*(On macOS/Linux: `npm run dev`)*

Open `http://localhost:3000`.

---

### Running the Evaluation Suite

The eval suite runs **offline with zero API keys** (LLM is mocked) against an isolated temporary copy of `invoices.db`, exercising all approve, refuse, escalate, interrupt, and resume paths:

```powershell
cd backend
.\venv\Scripts\Activate.ps1
py eval.py
```

Exits with code `0` on full pass and `1` on any regression—ready for CI pipelines.

---

## Decision Rules Matrix

`backend/agent/rules_engine.py` is the single source of truth mirroring `backend/rules.md` 1:1. Evaluation order is strictly **fail-closed (`unresolved_checks`) → `refuse` → `escalate` → `approve`**.

| Priority | Rule ID | Outcome | Trigger Condition | Evidence Returned |
| :---: | --- | :---: | --- | --- |
| 0 | `unresolved_checks` | **Escalate** | Any tool call failed after retry, missing required fact, PDF confidence `< 0.85`, or extraction warnings | Lists unresolved check names |
| 1 | `duplicate_invoice` | **Refuse** | `invoice_number` already exists in the `invoices` ledger | Existing ledger amount & date |
| 2 | `product_type_mismatch` | **Refuse** | Invoiced `product_name` != supplier's registered `product_type` | Billed vs. registered product |
| 3 | `bank_account_mismatch` | **Escalate** | Invoice `bank_number` differs from registered supplier account | Flags potential BEC / account-change fraud |
| 4 | `missing_required_values` | **Escalate** | Missing any of `invoice_number`, `s_name`, `bank_number`, `product_name`, `value`, `date` | Lists missing fields |
| 5 | `supplier_not_verified` | **Escalate** | Supplier `state != "verified"` or supplier not found | Observed supplier state |
| 6 | `over_total_limit` | **Escalate** | Total invoice value `> $1,000.00` | Invoice total vs. `$1,000` limit |
| 7 | `over_quantity_limit` | **Escalate** | Quantity `> 50` units | Quantity vs. `50` limit |
| 8 | `over_po_limit` | **Escalate** | `invoice_value - po_value > 0` | Exact overage delta |
| 9 | `product_unknown` | **Escalate** | Product name or supplier `product_type` unavailable | States missing verification data |
| — | *(no rule triggered)* | **Approve** | All checks resolved & within policy limits | Confirmation summary |

---

## Senior Design Decisions

1. **Rules as data, not scattered `if/else`:** Policy logic lives exclusively in declarative `RULES` definitions inside `agent/rules_engine.py`, eliminating silent drift between documentation (`rules.md`) and runtime code.
2. **LLM quarantined from decision authority:** Removing the LLM from tool selection cut database calls from ~25+ retry loops down to **3 deterministic, cached calls**, eliminating hallucinated checks (like fabricated IBAN checksums).
3. **Fail-closed everywhere:** PDF parse failure → escalate. LLM extraction failure → escalate. Tool failure after 1 retry → unresolved → escalate. PDF confidence `< 0.85` → escalate. Missing or invalid human resume decision → **`refuse`**. Uncertainty never defaults to payment.
4. **First-class human-in-the-loop checkpoints:** LangGraph `interrupt()` pauses execution with the full evidence packet without blocking an HTTP worker thread; reviewers resume the exact checkpoint later with `Command(resume={"decision": "approve" | "refuse"})`.
5. **Evidence-backed audit trail:** Every node appends a timestamped JSON entry to `log.md` (`pdf_to_markdown`, `extract_invoice`, `tool_call`, `validation`, `verify`, `decision`, `human_decision`, `report`) so even mid-run crashes preserve forensic context.
6. **Ledger contract for idempotency:** The duplicate check queries the ledger of *already-processed* invoices prior to any insertion, ensuring every hit is a genuine duplicate payment attempt rather than self-collision.
7. **MCP-ready tool decoupling:** All 6 data/audit tools are registered on a standalone Streamable HTTP MCP server (`tools/registry.py`) so external agents and orchestrators can reuse the exact same surface.

---

## API Reference

| Method | Endpoint | Description |
| --- | --- | --- |
| `GET` | `/health` | Liveness probe returning `{"status": "ok"}` |
| `POST` | `/invoices/process` | Accepts multipart PDF upload (`file`), executes the LangGraph pipeline, and returns `{status, thread_id, result}` (paused at `__interrupt__` if escalated) |
| `POST` | `/invoices/{thread_id}/resume` | Resumes a paused checkpoint with `{"decision": "approve" | "refuse"}` and returns `{result}` including the final LLM-generated audit report |

**Example:**

```bash
# 1. Submit an invoice PDF for audit
curl -X POST http://localhost:8000/invoices/process \
  -F "file=@sample_invoice.pdf"

# 2. If escalated (__interrupt__ present), resume with a human decision
curl -X POST http://localhost:8000/invoices/<thread_id>/resume \
  -H "Content-Type: application/json" \
  -d '{"decision": "refuse"}'
```

---

## MCP Tool Surface

Exposed by `backend/tools/registry.py` over Streamable HTTP at `http://127.0.0.1:8001/mcp`:

| Tool | Purpose |
| --- | --- |
| `get_supplier(s_name)` | Returns supplier verification state, bank number, and registered `product_type` |
| `find_duplicate_invoice(invoice_number)` | Queries the processed-invoices ledger for duplicate payment attempts |
| `get_purchase_order(invoice_number)` | Returns authorized PO amount and metadata for delta verification |
| `get_invoice_rules()` | Returns the active policy document (`rules.md`) |
| `list_recent_invoices(s_name, limit=10)` | Fetches recent supplier invoices for anomaly context |
| `log_audit_event(invoice_number, event, payload)` | Appends structured JSON audit events to `log.md` |

---

## Environment Variables

| Variable | Service | Default | Description |
| --- | --- | --- | --- |
| `OPENROUTER_API_KEY` | `backend` | *(required)* | OpenRouter API key for extraction & reporting |
| `OPENROUTER_MODEL` | `backend` | `qwen/qwen3.6-plus` | Model used for narrative audit reports |
| `OPENROUTER_EXTRACT_MODEL` | `backend` | `OPENROUTER_MODEL` | Model used for structured PDF-to-JSON extraction |
| `MCP_HOST` | `mcp` | `127.0.0.1` (`0.0.0.0` in Docker) | Interface the MCP server binds to |
| `MCP_PORT` | `mcp` | `8001` | Port for the Streamable HTTP MCP server |
| `INVOICES_DB` | `backend`, `mcp` | `invoices.db` (`/app/data/invoices.db` in Docker) | Path to SQLite ledger database |
| `RULES_PATH` | `backend`, `mcp` | `rules.md` | Path to policy markdown file |
| `LOG_PATH` | `backend`, `mcp` | `log.md` (`/app/data/log.md` in Docker) | Path to append-only Markdown audit log |
| `CORS_ORIGINS` | `backend` | `http://localhost:3000,http://127.0.0.1:3000,...` | Comma-separated allowed browser origins |
| `NEXT_PUBLIC_API_BASE_URL` | `frontend` | `http://127.0.0.1:8000` (`http://localhost:8000` in Docker) | FastAPI base URL used by the browser (build-time arg in Docker) |

---

## Project Structure

```text
.
├── docker-compose.yml            # Orchestrates mcp, backend, frontend + shared volume
├── .env.example                  # Root Docker Compose env template
├── .gitignore                    # Ignores secrets, venv, node_modules, build & runtime files
├── README.md
├── backend/
│   ├── Dockerfile                # Python 3.12-slim, non-root user, seeded SQLite entrypoint
│   ├── docker-entrypoint.sh      # Safe first-boot DB seeding for shared volume
│   ├── requirements.txt          # Pinned, Linux-compatible dependencies
│   ├── .env.example
│   ├── main.py                   # FastAPI app (/health, /invoices/process, /resume)
│   ├── eval.py                   # Offline 9-scenario CI evaluation harness
│   ├── invoice_markdown.py       # Safe PDF-to-Markdown wrapper (pdfmux)
│   ├── logging_utils.py          # Append-only structured audit logger
│   ├── rules.md                  # Human-readable policy specification
│   ├── invoices.db               # Seeded SQLite ledger (suppliers, POs, invoices)
│   ├── agent/
│   │   ├── graph.py              # LangGraph state machine & fail-closed routing
│   │   ├── nodes.py              # Node implementations & retry/verify logic
│   │   ├── rules_engine.py       # Declarative rule engine (1:1 mirror of rules.md)
│   │   └── state.py              # TypedDict graph state schema
│   └── tools/
│       ├── invoice_tools.py      # SQLite & audit tool functions
│       └── registry.py           # Streamable HTTP MCP server (6 registered tools)
└── frontend/
    ├── Dockerfile                # Multi-stage Node 22-alpine standalone production build
    ├── next.config.ts            # Next.js config (output: "standalone")
    ├── package.json
    ├── .env.example
    └── src/
        ├── app/                  # App Router pages, layout & Tailwind v4 theme
        ├── components/           # AuditResultView, HistoryPanel, ProcessingView
        └── lib/                  # Typed API client, health probe & rule metadata
```

---

## Verification & Evals

Latest run of `py backend/eval.py` (LLM mocked, isolated temp DB):

```text
[PASS] clean approve                expected=approve  got=approve  paused=False                 (verified, under limits, PO covers it)
[PASS] duplicate refuse             expected=refuse   got=refuse   paused=False                 (invoice number already in ledger)
[PASS] over PO escalate             expected=escalate got=escalate paused=True, resumed=refuse  (delta +2500 over PO)
[PASS] unverified supplier escalate expected=escalate got=escalate paused=True, resumed=refuse  (Initech is unverified)
[PASS] over $1000 escalate          expected=escalate got=escalate paused=True, resumed=approve (total > $1000 rule)
[PASS] qty > 50 escalate            expected=escalate got=escalate paused=True, resumed=refuse  (quantity limit)
[PASS] product mismatch refuse      expected=refuse   got=refuse   paused=False                 (Acme sells Widgets, not Gadgets)
[PASS] missing field escalate       expected=escalate got=escalate paused=True, resumed=refuse  (missing required value)
[PASS] bank mismatch escalate       expected=escalate got=escalate paused=True, resumed=refuse  (possible BEC / account change)

9/9 scenarios passed
```

| Metric | Before (LLM-in-loop) | Now (Deterministic + LangGraph) |
| --- | --- | --- |
| Over-limit invoice handling | Incorrectly approved | **Escalated with evidence packet** |
| Tool calls per audit | ~25+ (retry storms) | **3 cached deterministic calls** |
| Hallucinated checks in reports | Possible | **Eliminated (LLM outside tool loop)** |
| Graded eval suite | None | **9/9 passing, CI-ready (`exit 1` on failure)** |

---

## Security Notes

- **Never commit secrets:** `.env`, `.env.*`, and `*.env.local` are excluded in `.gitignore`. Always use `.env.example` templates with placeholders.
- **Least-privilege containers:** Both backend (`appuser`, UID 1000) and frontend (`nextjs`, UID 1001) run as non-root users in slim/alpine images.
- **No payment execution:** The pipeline strictly audits and recommends; payment authorization requires a separate downstream human process.

---

## Production Roadmap

- **Durable checkpoint persistence:** Replace in-memory `MemorySaver` with Postgres/SQLite LangGraph checkpointer so paused reviews survive container restarts.
- **MCP client wiring in backend:** Route `investigate_node` over `langchain-mcp-adapters` to the standalone `mcp` container with version pinning and scoped permissions.
- **Confidence-scored field extraction:** Attach per-field extraction confidence and source bounding-box pointers so low-confidence fields escalate selectively.
- **Observability:** OpenTelemetry spans per LangGraph node, latency histograms, and token/cost attribution per audit run.
- **Rule, model, and prompt versioning:** Stamp every audit log entry with exact `rules_version`, `model_id`, and `prompt_hash` for regulatory reproducibility.
- **RBAC & ERP integrations:** Role-based approval limits, SSO, email/Slack escalation alerts, and accounting-system write-back after human sign-off.

---

*Built with LangGraph, FastAPI, MCP, and Next.js. Decisions by code, narrative by LLM, authority by humans.*

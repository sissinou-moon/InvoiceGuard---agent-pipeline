import os
import tempfile
import uuid

from fastapi import FastAPI, File, HTTPException, UploadFile
from langchain_openai import ChatOpenAI
from langgraph.types import Command

from agent.graph import build_graph
from tools import invoice_tools

from fastapi.middleware.cors import CORSMiddleware


app = FastAPI()

llm = ChatOpenAI(
    model=os.environ.get("OPENROUTER_MODEL", "qwen/qwen3.6-plus"),
    base_url="https://openrouter.ai/api/v1",
    api_key=os.environ["OPENROUTER_API_KEY"],   # never hardcode secrets
    max_tokens=4096,
)

extract_llm = ChatOpenAI(
    model=os.environ.get(
        "OPENROUTER_EXTRACT_MODEL",
        os.environ.get("OPENROUTER_MODEL", "qwen/qwen3.6-plus"),
    ),
    base_url="https://openrouter.ai/api/v1",
    api_key=os.environ["OPENROUTER_API_KEY"],   # never hardcode secrets
    temperature=0,
    max_tokens=2048,
    extra_body={"reasoning": {"enabled": False}},
)

graph = build_graph(llm, invoice_tools, extract_llm=extract_llm)

default_origins = [
    "http://localhost:3000",
    "http://127.0.0.1:3000",
    "http://172.18.0.3:3000",
]
cors_origins = [
    origin.strip()
    for origin in os.environ.get("CORS_ORIGINS", "").split(",")
    if origin.strip()
] or default_origins

app.add_middleware(
    CORSMiddleware,
    allow_origins=cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/health")
async def health():
    return {"status": "ok"}


@app.post("/invoices/process")
async def process(file: UploadFile = File(...)):
    filename = file.filename or "invoice.pdf"
    if not filename.lower().endswith(".pdf"):
        raise HTTPException(status_code=400, detail="Only PDF files are supported.")

    tmp_path = None
    try:
        content = await file.read()
        with tempfile.NamedTemporaryFile(delete=False, suffix=".pdf") as tmp:
            tmp.write(content)
            tmp_path = tmp.name

        thread_id = uuid.uuid4().hex
        config = {"configurable": {"thread_id": thread_id}}
        result = await graph.ainvoke(
            {"user_query": "Audit this invoice", "pdf_path": tmp_path},
            config,
        )
        return {
            "status": "paused_or_done",
            "thread_id": thread_id,
            "result": result,
        }
    finally:
        if tmp_path and os.path.exists(tmp_path):
            os.remove(tmp_path)


@app.post("/invoices/{thread_id}/resume")
async def resume(thread_id: str, body: dict):
    config = {"configurable": {"thread_id": thread_id}}
    result = await graph.ainvoke(Command(resume=body), config)
    return {"result": result}
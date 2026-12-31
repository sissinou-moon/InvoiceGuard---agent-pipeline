from functools import partial

from langgraph.checkpoint.memory import MemorySaver
from langgraph.graph import END, START, StateGraph

from agent import nodes
from agent.state import ResearchState


def build_graph(llm, db_tools, extract_llm=None):
    b = StateGraph(ResearchState)
    b.add_node("parse_pdf", nodes.parse_pdf_node)
    b.add_node("extract_invoice",
               partial(nodes.extract_invoice_node,
                       extract_llm=extract_llm or llm))
    b.add_node("investigate", partial(nodes.investigate_node, db_tools=db_tools))
    b.add_node("validate", nodes.validate_node)
    b.add_node("verify", nodes.verify_node)
    b.add_node("decide", nodes.decide_node)
    b.add_node("human_review", nodes.human_review_node)
    b.add_node("report", partial(nodes.report_node, llm=llm))

    b.add_conditional_edges(START, _route_entry, {
        "pdf": "parse_pdf",
        "markdown": "extract_invoice",
        "invoice": "investigate",
    })
    b.add_conditional_edges("parse_pdf", _route_after_parse, {
        "extract": "extract_invoice",
        "escalate": "human_review",   # PDF parse failed -> fail-closed
    })
    b.add_conditional_edges("extract_invoice", _route_after_extract, {
        "investigate": "investigate",
        "escalate": "human_review",   # LLM extract failed -> fail-closed
    })
    b.add_edge("investigate", "validate")
    b.add_edge("validate", "verify")
    b.add_conditional_edges("verify", _route_after_verify, {
        "escalate": "human_review",   # unresolved checks -> human, no decide
        "proceed": "decide",
    })
    b.add_conditional_edges("decide", lambda s: s["decision"], {
        "approve": "report",
        "refuse": "report",
        "escalate": "human_review",
    })
    b.add_edge("human_review", "report")
    b.add_edge("report", END)
    return b.compile(checkpointer=MemorySaver())


def _route_entry(state):
    if state.get("invoice"):
        return "invoice"
    if state.get("markdown"):
        return "markdown"
    return "pdf"


def _route_after_parse(state):
    return "escalate" if state.get("extraction_error") else "extract"


def _route_after_extract(state):
    return "escalate" if state.get("extraction_error") else "investigate"


def _route_after_verify(state):
    return "escalate" if state["facts"].get("unresolved") else "proceed"
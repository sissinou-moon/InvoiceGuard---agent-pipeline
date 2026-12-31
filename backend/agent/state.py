import operator
from typing import Annotated, TypedDict


class ResearchState(TypedDict):
    user_query: str
    pdf_path: str
    markdown: str
    page_confidence: float
    used_ocr: bool
    extraction_warnings: list[str]
    extraction_error: str
    invoice: dict
    tool_calls: Annotated[list[dict], operator.add]
    raw_results: dict          
    facts: dict                 
    validation: dict           
    unresolved: list[str]
    decision: str              
    triggered_rules: list[str]
    evidence: list[str]
    final_report: str
import pdfmux
from pydantic import BaseModel, Field


class InvoiceMarkdown(BaseModel):
    markdown: str
    page_confidence: float = Field(ge=0.0, le=1.0)
    used_ocr: bool
    warnings: list[str] = Field(default_factory=list)


def pdf_to_markdown_safe(path: str) -> InvoiceMarkdown:

    result = pdfmux.extract_json(path)

    invoice = InvoiceMarkdown(
        markdown=result["content"],
        page_confidence=result["confidence"],
        used_ocr=bool(result.get("ocr_pages")),
        warnings=result.get("warnings", []),
    )

    if invoice.page_confidence < 0.85 or invoice.warnings:
        print("WARNING: Low confidence. Human review required.")


    return invoice


if __name__ == "__main__":
    pdf_to_markdown_safe("wordpress-pdf-invoice-plugin-sample.pdf")
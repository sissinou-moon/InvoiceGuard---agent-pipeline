FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

WORKDIR /app

# Create non-root user and writable data directory
RUN groupadd --gid 1000 appuser \
    && useradd --uid 1000 --gid appuser --shell /bin/sh --create-home appuser \
    && mkdir -p /app/data /app/seed \
    && chown -R appuser:appuser /app

# Install dependencies first for layer caching
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# Copy application source
COPY --chown=appuser:appuser agent ./agent
COPY --chown=appuser:appuser tools ./tools
COPY --chown=appuser:appuser main.py invoice_markdown.py logging_utils.py rules.md eval.py ./
COPY --chown=appuser:appuser invoices.db /app/seed/invoices.db
COPY --chown=appuser:appuser docker-entrypoint.sh /app/docker-entrypoint.sh

# Normalize line endings (Windows checkout safety) and make entrypoint executable
RUN sed -i 's/\r$//' /app/docker-entrypoint.sh \
    && chmod +x /app/docker-entrypoint.sh

USER appuser

EXPOSE 8000 8001

ENTRYPOINT ["/app/docker-entrypoint.sh"]
CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000"]

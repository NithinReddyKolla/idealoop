FROM python:3.12-slim

WORKDIR /srv
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 \
    FASTEMBED_CACHE_PATH=/srv/.fastembed

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY idealoop_ai ./idealoop_ai
# Bake the embedding model into the image so cold starts don't download it.
RUN python -c "from idealoop_ai.embeddings import warm_up; warm_up()"

EXPOSE 8000
CMD ["sh", "-c", "uvicorn idealoop_ai.main:app --host 0.0.0.0 --port ${PORT:-8000}"]

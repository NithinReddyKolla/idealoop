# IdeaSphere - Angular frontend + Python backend + AI service, in one container.
# The AI service (ai-service/, package idealoop_ai) is mounted inside the backend at /ai-svc (AI_EMBEDDED=true).
# Python 3.12: the version the AI service (Agno, fastembed, onnxruntime) is tested on.

FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    STATIC_DIR=/srv/static \
    AI_EMBEDDED=true \
    FASTEMBED_CACHE_PATH=/srv/.fastembed

WORKDIR /srv

# Install Python dependencies (backend + AI service)
COPY backend/requirements.txt ./requirements.txt
COPY ai-service/requirements.txt ./ai-requirements.txt
RUN pip install --no-cache-dir -r requirements.txt -r ai-requirements.txt

# Copy the backend and the AI service
COPY backend/app ./app
COPY ai-service/idealoop_ai ./idealoop_ai

# Bake the embedding model into the image so a cold start does not download it
RUN python -c "from idealoop_ai.embeddings import warm_up; warm_up()"

# Copy pre-built Angular frontend
COPY dist/idealoop-angular/browser ./static

# Application port
EXPOSE 8000

# Start the application
# Render provides PORT; defaults to 8000 locally
CMD ["sh", "-c", "exec uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000} --proxy-headers"]

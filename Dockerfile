# IdeaSphere - Angular frontend + Python backend

FROM python:3.13-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    STATIC_DIR=/srv/static

WORKDIR /srv

# Install Python dependencies
COPY backend/requirements.txt ./

RUN pip install --no-cache-dir -r requirements.txt

# Copy Python backend application
COPY backend/app ./app

# Copy pre-built Angular frontend
COPY dist/idealoop-angular/browser ./static

# Application port
EXPOSE 8000

# Start the application
# Render provides PORT; defaults to 8000 locally
CMD ["sh", "-c", "exec uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000} --proxy-headers"]
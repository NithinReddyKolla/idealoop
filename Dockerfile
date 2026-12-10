# Stage 1: Build Angular frontend
FROM node:22-slim AS web

WORKDIR /web

COPY package.json package-lock.json ./

RUN npm ci

COPY angular.json tsconfig*.json ./
COPY public ./public
COPY src ./src

RUN npx ng build --configuration production

# Stage 2: Python backend + compiled Angular
FROM python:3.13-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    STATIC_DIR=/srv/static

WORKDIR /srv

COPY backend/requirements.txt ./

RUN pip install --no-cache-dir -r requirements.txt

COPY backend/app ./app

COPY --from=web /web/dist/idealoop-angular/browser ./static

EXPOSE 8000

CMD ["sh", "-c", "exec uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000} --proxy-headers"]
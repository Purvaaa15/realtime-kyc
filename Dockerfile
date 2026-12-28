# Stage 1: Build React + TypeScript SPA
FROM node:20-alpine AS frontend-builder
WORKDIR /build/frontend-web
COPY frontend-web/package*.json ./
RUN npm ci --no-audit --no-fund
COPY frontend-web/ ./
RUN npm run build

# Stage 2: Install Python dependencies using precompiled binary wheels (fast < 2 min build)
FROM python:3.10-slim-bookworm AS python-builder
WORKDIR /build
COPY backend/requirements.txt ./
RUN grep -vi "^face-recognition" requirements.txt > reqs-core.txt \
    && python -m venv /opt/venv \
    && /opt/venv/bin/pip install --no-cache-dir --upgrade pip "setuptools<81" wheel \
    && /opt/venv/bin/pip install --no-cache-dir -r reqs-core.txt \
    && /opt/venv/bin/pip install --no-cache-dir --only-binary=:all: "dlib-bin>=19.24" \
    && /opt/venv/bin/pip install --no-cache-dir "Click>=6.0" "face-recognition-models==0.3.0" \
    && /opt/venv/bin/pip install --no-cache-dir --no-deps "face-recognition==1.3.0"

# Stage 3: Minimal Runtime Container (<= 512MB friendly)
FROM python:3.10-slim-bookworm AS runtime
WORKDIR /app

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    MALLOC_ARENA_MAX=2 \
    PATH="/opt/venv/bin:$PATH" \
    DIGILOCKER_MODE=auto

RUN apt-get update && apt-get install -y --no-install-recommends \
    tesseract-ocr \
    tesseract-ocr-eng \
    libgl1 \
    libglib2.0-0 \
    libsm6 \
    libxext6 \
    libgomp1 \
    && rm -rf /var/lib/apt/lists/*

COPY --from=python-builder /opt/venv /opt/venv
COPY backend/ ./backend/
COPY --from=frontend-builder /build/frontend-web/dist ./frontend-web/dist

RUN /opt/venv/bin/python -c "import face_recognition, mediapipe, cv2, pytesseract, fitz, httpx; print('Docker imports OK')" \
    && mkdir -p /app/uploads/vault

EXPOSE 8000

CMD ["sh", "-c", "uvicorn backend.main:app --host 0.0.0.0 --port ${PORT:-8000} --workers 1 --proxy-headers --forwarded-allow-ips '*'"]

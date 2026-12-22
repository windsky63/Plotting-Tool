# syntax=docker/dockerfile:1
FROM node:22-bookworm-slim AS frontend
WORKDIR /app
ENV ELECTRON_SKIP_BINARY_DOWNLOAD=1
COPY pdf_viewer/package.json pdf_viewer/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY pdf_viewer/public ./public
COPY pdf_viewer/src ./src
COPY pdf_viewer/scripts/sync_pdfjs_worker.mjs ./scripts/sync_pdfjs_worker.mjs
# Never ship workstation addresses or credentials from the desktop configuration.
COPY docker/app-config.json ./public/app-config.json
ENV GENERATE_SOURCEMAP=false
RUN npm run build

FROM node:22-bookworm-slim AS web
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-venv \
    && python3 -m venv /opt/pdf-python \
    && /opt/pdf-python/bin/pip install --no-cache-dir PyMuPDF==1.26.7 \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3005 STATIC_ROOT=build_prod \
    PDF_PAGE_CACHE_PYTHON=/opt/pdf-python/bin/python \
    PDF_OPTIMIZE_PYTHON=/opt/pdf-python/bin/python
COPY --from=frontend /app/build ./build_prod
COPY pdf_viewer/scripts/*.js pdf_viewer/scripts/*.py ./scripts/
RUN mkdir -p runtime && chown -R node:node runtime
USER node
EXPOSE 3005
CMD ["node", "scripts/prod_server_with_autosave_proxy.js"]

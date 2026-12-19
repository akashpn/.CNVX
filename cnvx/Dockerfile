# One container for web and worker: they share the disk (see scripts/start-all.sh).
# trixie for ffmpeg 7.1: bookworm's 5.1 cannot read iPhone (heic) photos.
FROM node:22-trixie-slim

# ffmpeg + pandoc + LibreOffice for conversions; pango is what weasyprint renders with.
RUN apt-get update && apt-get install -y --no-install-recommends \
      ffmpeg pandoc python3 python3-pip ca-certificates \
      libreoffice-writer libreoffice-calc libreoffice-impress fonts-dejavu \
      libpango-1.0-0 libpangoft2-1.0-0 libheif-examples libheif-plugin-libde265 \
    && rm -rf /var/lib/apt/lists/*

# yt-dlp and gallery-dl move fast, so they come from pip, not apt.
RUN pip install --break-system-packages --no-cache-dir yt-dlp gallery-dl weasyprint

WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN sed -i "s/\r$//" scripts/start-all.sh && npm run build && chown -R node:node .next

# ffmpeg, LibreOffice and friends parse strangers' files: never as root.
USER node

ENV NODE_ENV=production
EXPOSE 3000
CMD ["bash", "scripts/start-all.sh"]

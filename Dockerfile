FROM node:22-bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg \
    python3 \
    curl \
    ca-certificates \
  && curl -fsSL https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o /usr/local/bin/yt-dlp \
  && chmod a+rx /usr/local/bin/yt-dlp \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json server.js downloader-core.js config.example.json ./
COPY public ./public

RUN mkdir -p /downloads

ENV NODE_ENV=production
ENV DOWNLOAD_FOLDER=/downloads
ENV TOOLS_FOLDER=
ENV PORT=8020

VOLUME ["/downloads"]
EXPOSE 8020
CMD ["node", "server.js", "--no-open"]

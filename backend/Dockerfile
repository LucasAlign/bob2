FROM node:24-bookworm-slim
ENV NODE_ENV=production BOB_BACKEND_HOST=0.0.0.0 BOB_BACKEND_PORT=3220 BOB_BACKEND_DB=/data/bob.sqlite
WORKDIR /app
COPY backend/auth.mjs backend/engine.mjs backend/model.mjs backend/server.mjs backend/instance-lock.mjs backend/backup.mjs backend/package.json ./
RUN mkdir -p /data && chown node:node /data /app
USER node
EXPOSE 3220
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=3s CMD node -e "fetch('http://127.0.0.1:3220/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node","server.mjs"]


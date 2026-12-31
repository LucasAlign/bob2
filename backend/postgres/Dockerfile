FROM node:24-bookworm-slim
ENV NODE_ENV=production BOB_BACKEND_HOST=0.0.0.0 BOB_BACKEND_PORT=3220
WORKDIR /app
COPY backend/package.json backend/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY backend/auth.mjs backend/engine.mjs backend/model.mjs backend/model-router.mjs backend/economics.mjs backend/server.mjs backend/instance-lock.mjs backend/browser-client.mjs ./
COPY backend/postgres ./postgres
COPY backend/browser/network.mjs ./browser/network.mjs
COPY backend/workbench/protocol.mjs backend/workbench/transport.mjs backend/workbench/api.mjs ./workbench/
USER node
EXPOSE 3220
CMD ["node","postgres/main.mjs"]


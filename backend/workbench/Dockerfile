FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production BOB_CONNECTOR_HOST=0.0.0.0 BOB_CONNECTOR_PORT=3240 BOB_CONNECTOR_DB=/data/connectors.sqlite
COPY backend/auth.mjs backend/browser-client.mjs backend/instance-lock.mjs ./
COPY backend/workbench/protocol.mjs backend/workbench/transport.mjs backend/workbench/connectors.mjs backend/workbench/connector-server.mjs ./workbench/
RUN mkdir -p /data && chown node:node /data /app
USER node
VOLUME ["/data"]
EXPOSE 3240
CMD ["node","workbench/connector-server.mjs"]


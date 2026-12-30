FROM node:24-bookworm-slim
ENV NODE_ENV=production BOB_AUTH_BROWSER_HOST=0.0.0.0 BOB_AUTH_BROWSER_PORT=3260 PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
WORKDIR /app
COPY backend/browser/package.json backend/browser/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npx playwright install --with-deps chromium && npm cache clean --force && chmod -R a+rX /ms-playwright
COPY backend/auth.mjs backend/browser-client.mjs ./
COPY backend/browser/network.mjs ./browser/
COPY backend/workbench/protocol.mjs backend/workbench/transport.mjs backend/workbench/authenticated-policy.mjs backend/workbench/authenticated-network.mjs backend/workbench/authenticated.mjs backend/workbench/authenticated-server.mjs ./workbench/
USER node
EXPOSE 3260
CMD ["node","workbench/authenticated-server.mjs"]

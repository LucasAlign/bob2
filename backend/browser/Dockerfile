FROM node:24-bookworm-slim
ENV NODE_ENV=production BOB_BROWSER_HOST=0.0.0.0 BOB_BROWSER_PORT=3230 PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
WORKDIR /app/browser
COPY backend/browser/package.json backend/browser/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npx playwright install --with-deps chromium && npm cache clean --force && chmod -R a+rX /ms-playwright
COPY backend/browser/network.mjs backend/browser/inspect.mjs backend/browser/server.mjs ./
COPY backend/browser-client.mjs backend/auth.mjs /app/
USER node
EXPOSE 3230
CMD ["node","server.mjs"]


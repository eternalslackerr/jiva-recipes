FROM node:24-bookworm-slim
WORKDIR /app
COPY --chown=node:node package.json server.js editor-access.js postgres.js backup.js ./
COPY --chown=node:node public ./public
RUN npm install --omit=dev
RUN install -d -o node -g node /app/data
USER node
CMD ["node", "server.js"]

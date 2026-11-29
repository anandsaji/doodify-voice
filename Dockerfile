FROM node:22-bookworm-slim

ENV NODE_ENV=production \
    DATA_DIR=/data

WORKDIR /app

# Production dependencies only
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# Code and assets
COPY src ./src
COPY assets ./assets
# A "with-env" zip carries .env at the root; .env.example is always there so this never matches nothing
COPY .env* ./

RUN mkdir -p /data && chown -R node:node /data
USER node
VOLUME /data

CMD ["node", "src/index.js"]

# Built from the repository root, so the mixer runs the same audio code as the CLI.
FROM node:24-alpine
RUN apk add --no-cache ffmpeg
WORKDIR /app
COPY package.json package-lock.json pod.config.json ./
COPY worker/package.json worker/
COPY mcp/package.json mcp/
RUN npm ci --omit=dev --workspaces=false --no-audit --no-fund
COPY cli cli
COPY assets/music assets/music
COPY mcp/container/server.mjs mcp/container/
USER node
EXPOSE 8080
CMD ["node", "mcp/container/server.mjs"]

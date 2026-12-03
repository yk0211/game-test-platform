FROM docker.io/library/node:22-slim AS build

WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json* ./
RUN npm install

COPY . .
# 直接调用 nuxt 的 mjs 入口，绕开 node_modules/.bin/nuxt shim 的执行位问题
# （项目在 WSL /mnt/c 等 noexec 挂载上时，.bin 执行位会丢失导致 Permission denied）
RUN node node_modules/nuxt/bin/nuxt.mjs build

ENV NITRO_PORT=3000 \
    NODE_ENV=production \
    DATA_DIR=/app/data
EXPOSE 3000

CMD ["node", ".output/server/index.mjs"]

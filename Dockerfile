FROM oven/bun:1
WORKDIR /app

# 先拷依赖清单，命中层缓存
COPY package.json bun.lock ./
RUN bun install

# 再拷源码，构建前端
COPY . .
RUN cd web && bun install && bun run build

EXPOSE 8787
CMD ["bun", "run", "src/index.ts"]

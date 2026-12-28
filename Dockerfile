FROM node:26.15.1-alpine3.25 AS manifests
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/worker/package.json apps/worker/
COPY packages/db/package.json packages/db/
COPY packages/shared/package.json packages/shared/

FROM manifests AS build
RUN npm ci
COPY . .
RUN npm run build

# 接口服务、后台任务进程和迁移共用这个镜像。Node.js 直接运行 TypeScript，不需要编译。
FROM manifests
RUN npm ci --omit=dev && npm cache clean --force
COPY apps/api apps/api
COPY apps/worker apps/worker
COPY packages packages
COPY --from=build /app/apps/web/dist apps/web/dist
USER node
CMD ["node", "apps/api/src/main.ts"]

FROM node:26.15.1-alpine3.25 AS manifests
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
COPY apps/api/package.json apps/api/
COPY apps/cli/package.json apps/cli/
COPY apps/web/package.json apps/web/
COPY apps/worker/package.json apps/worker/
COPY packages/db/package.json packages/db/
COPY packages/media/package.json packages/media/
COPY packages/models/package.json packages/models/
COPY packages/previz/package.json packages/previz/
COPY packages/shared/package.json packages/shared/

FROM manifests AS build
RUN npm ci
COPY . .
RUN npm run build

# 接口服务、后台任务进程和迁移共用这个镜像。Node.js 直接运行 TypeScript，不需要编译。
FROM manifests
# 后台任务进程用它混音和检查音视频。Alpine 只保留最新的包，写死版本以后会装不上，所以跟着基础镜像走。
RUN apk add --no-cache ffmpeg
RUN npm ci --omit=dev && npm cache clean --force
COPY apps/api apps/api
COPY apps/worker apps/worker
COPY packages packages
COPY --from=build /app/apps/web/dist apps/web/dist
# 媒体文件的存放目录。先建好，挂上去的卷才会归 node 用户所有。
RUN mkdir -p /data/media && chown node:node /data/media
ENV MEDIA_DIR=/data/media
USER node
CMD ["node", "apps/api/src/main.ts"]

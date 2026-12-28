# 漫剧创作 studio

把剧本做成一集集可发布的漫剧。用词见 [GLOSSARY.md](GLOSSARY.md)，设计见 [docs/design.md](docs/design.md)。

目前能做的：登录、管理成员、新建和修改作品；为作品建角色、造型和地点，上传参考图并定稿，为角色选音色（音色目前是模拟的）；建集、场和镜头，写画面和台词，查看拼好的视频提示词和生成前检查。还不能生成配音和视频。

## 在本机启动

需要 Node.js 26.15 以上的 26.x 版本，以及 Docker。

1. 安装依赖，准备配置：

   ```sh
   npm ci
   cp .env.example .env
   ```

   在 `.env` 里填好 `PGPASSWORD`（用 `openssl rand -hex 24` 生成）和 `SESSION_SECRET`（用 `openssl rand -hex 32` 生成）。

2. 启动 PostgreSQL，只监听本机。有 Docker Compose 时：

   ```sh
   docker compose up -d db
   ```

   没有 `docker compose` 命令时：

   ```sh
   set -a; . ./.env; set +a
   POSTGRES_USER=$PGUSER POSTGRES_PASSWORD=$PGPASSWORD POSTGRES_DB=$PGDATABASE \
     docker run -d --name green-fruit-db \
     -p 127.0.0.1:$PGPORT:5432 -v green-fruit-db:/var/lib/postgresql \
     -e POSTGRES_USER -e POSTGRES_PASSWORD -e POSTGRES_DB \
     postgres:18.7-alpine3.25
   ```

   本机 5432 端口已被占用时，改 `.env` 里的 `PGPORT`。

3. 建表，创建首个管理员。密码至少 15 个字符，按提示输入，不会显示，也不会写进日志：

   ```sh
   npm run db:migrate
   npm run admin:create -- --username 用户名
   ```

4. 启动，二选一：

   ```sh
   npm run dev                  # 开发：改代码后自动刷新，打开 http://127.0.0.1:5173
   npm run build && npm start   # 构建后运行，打开 http://127.0.0.1:4100
   ```

   请用上面的地址打开，不要换成 `localhost`：为了防止跨站请求，服务只接受来自这个地址的写操作。

更新代码后，再执行一次 `npm ci` 和 `npm run db:migrate`。

## 测试

```sh
npm run typecheck
npm run lint                      # npm run format 可以自动修正
npm test                          # 接口、迁移和后台任务进程
npx playwright install chromium   # 只需要第一次执行
npm run test:e2e                  # 在浏览器里走完整流程
```

测试会自己启动临时的 PostgreSQL 容器（名字以 `green-fruit-test-` 开头，端口随机），结束后自动删除，不会用到 `.env` 和开发数据库。

## 用 Docker Compose 运行全部服务

填好 `.env` 后：

```sh
docker compose up -d --build
docker compose run --rm api node apps/api/src/cli/create-admin.ts --username 用户名
```

打开 http://127.0.0.1:4100 。所有端口只发布到本机。

要让其他机器访问，在前面放一个提供 HTTPS 的反向代理，由它传递 `X-Forwarded-For` 和 `X-Forwarded-Proto`，并设置：

- `APP_ORIGIN`：用户在浏览器里打开的 `https://` 地址。
- `TRUSTED_PROXIES`：接口服务看到的代理地址或网段，写错格式时服务会拒绝启动。代理在宿主机上、服务在 Compose 里时，它是 Compose 网络的网关地址，用 `docker network inspect green-fruit-studio_default` 查看。

配好后，从另一台机器登录一次，再看接口服务的日志。代理地址填错，或代理少传了请求头时，日志里会有警告，写明该怎么改。不处理的话，所有人会共用登录失败次数，一个人输错太多次，其他人也登录不了。

监控用 `GET /api/health`：数据库不可用时返回 503。

这部分还没有在正式服务器上验证过。

## 媒体文件

- 上传的图片存在 `MEDIA_DIR`（默认是仓库里的 `media/`，Compose 里是 `media` 卷），文件名是系统生成的编号，类型和尺寸记在数据库里。读取要先登录。
- 上传时先写文件，再写数据库，所以有记录就一定有文件。上传中断可能留下没有记录的文件；换下来、又没有进过定稿的图片也会留着。它们不影响使用，想腾出空间时清理：

  ```sh
  npm run media:clean                # 只列出数量
  npm run media:clean -- --delete    # 删除
  # Compose：docker compose run --rm api node apps/api/src/cli/clean-media.ts
  ```

  只处理一天以前的文件，不会动正在使用的图片和任何一版定稿里的图片。没有记录的文件会被当作多余的，所以连错数据库、或数据库恢复到较早的备份后，不要加 `--delete`。
- 备份时先备份数据库，再复制媒体目录，两份一起保存。

## 账号

- 管理员管理成员和预算上限，成员负责创作。网页上只能新增成员；要再加一个管理员，用上面的命令行。
- 停用后，对方已登录的会话立即失效。不能停用自己，所以总会有至少一个管理员。目前没有恢复账号和修改密码的功能。
- 同一账号 15 分钟内登录失败 10 次，或同一地址（IPv6 按 /64 网段）失败 30 次，要等这 15 分钟过去才能再试。
- 8 小时没有操作，或登录满 7 天，需要重新登录。

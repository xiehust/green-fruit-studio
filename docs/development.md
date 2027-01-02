# 从代码启动和开发

给改代码的人看。只是想用的，照[安装和使用](install.md)装。用词见 [GLOSSARY.md](../GLOSSARY.md)，设计见 [design.md](design.md) 和 [adr](adr/)，约定见 [AGENTS.md](../AGENTS.md)，接模型见 [models.md](models.md)。

## 从代码启动

开发时这样启动。需要 Node.js 26.15 以上的 26.x 版本、Docker，以及 FFmpeg（`ffmpeg` 和 `ffprobe` 命令能用，带 libx264）。

1. 安装依赖，准备配置：

   ```sh
   npm ci
   cp .env.example .env
   ```

   在 `.env` 里填好 `PGPASSWORD`、`SESSION_SECRET` 和 `SECRETS_KEY`。这条命令会随机生成并填进去，已经填了的不会动：

   ```sh
   sed -i "s/^PGPASSWORD=$/PGPASSWORD=$(openssl rand -hex 24)/; s/^SESSION_SECRET=$/SESSION_SECRET=$(openssl rand -hex 32)/; s/^SECRETS_KEY=$/SECRETS_KEY=$(openssl rand -hex 32)/" .env
   ```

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

3. 建表，创建首个管理员。数据库刚启动时，建表的命令会等它准备好。密码至少 15 个字符，按提示输入，不会显示，也不会写进日志：

   ```sh
   npm run db:migrate
   npm run admin:create -- --username 用户名
   ```

4. 启动，二选一：

   ```sh
   npm run dev                  # 开发：改代码后自动刷新，打开 http://127.0.0.1:5173
   npm run build && npm start   # 构建后运行，打开 http://127.0.0.1:4100
   ```

   在本机打开时，`127.0.0.1` 和 `localhost` 都行，端口转发到别的数字也行。为了防止跨站请求，服务只接受从它自己的网页发来的写操作。

   停止按一次 Ctrl+C。有请求正在等供应商的结果时，后台进程会等到结果再退出；这时再按也不会丢结果，但也不会更快。终端先回到命令行时，后台进程可能还在收尾。如果一定要立刻结束，用它提示的 `kill -9` 命令，那几个任务会变成“状态不明”，要你来处理。数据留在数据库容器的 `green-fruit-db` 卷和 `media/` 目录里，下次启动还在。停止数据库用 `docker stop green-fruit-db`，再启动用 `docker start green-fruit-db`（用 Compose 启动的是 `docker compose stop db` 和 `docker compose up -d db`）。

想清空重来时，先停止服务，再执行下面的命令。**账号、作品、图片和视频会全部删除，不能恢复。**`.env` 可以留着继续用。之后从第 2 步重新开始：

```sh
docker rm -f green-fruit-db && docker volume rm green-fruit-db
rm -rf media
```

用 Docker Compose 启动的，改用 `docker compose down --volumes`。

### 更新代码之后

先停止服务，数据库要开着，再执行下面的命令，然后照第 4 步启动。数据都会留着；想保险一些，先备份数据库、`media/` 和 `.env`：

```sh
npm ci
grep -q '^SECRETS_KEY=' .env || printf '\nSECRETS_KEY=\n' >> .env
sed -i "s/^SECRETS_KEY=$/SECRETS_KEY=$(openssl rand -hex 32)/" .env
npm run db:migrate
npm run build
```

中间两行给以前建好的 `.env` 补上 `SECRETS_KEY`，用来加密在网页里填的密钥；已经有了的不会动。用 `npm run dev` 时不用执行最后一行。

## 用模拟模型试用

还没有接真的模型时，配音、出图和视频都由模拟模型生成，**不联网，也不花钱**。单价、时长和张数限制用 MiniMax 的官方数值，视频用作品里的地点图铺满画面，把定稿图里的人物抠出来放在前面，缓慢推近或平移；右上角一直写着“模拟画面 没有花钱”。定稿图的背景干净才抠得出人，背景复杂的会整张摆在前面。同一个镜头多生成几次，取景、位置和色调都不同，可以试候选对比。配音是起伏的单音，不是说话。

想直接看效果，先建两部示例作品（竖屏动漫和横屏真人风格各一部）：

```sh
npm run demo:create -- --username 用户名
```

它只能在还没有作品的数据库里执行，已有作品时会拒绝，什么都不写。数据库里还没有账号时，会顺便新建这个管理员；已经有了就输入它的密码。图片是仓库里自带的插画，不联网，大约半分钟。真人风格那一部也只有插画，参考图上都写着“示意图”。各个镜头停在不同的进度：还不能生成、没配音、没生成、待选用、已选用、可能过期，还有一个“状态不明”等你处理。

自己从头做一遍：

1. 在首页新建空白作品，画风和预算上限在“作品设置”里改，从首页作品卡片右上角的菜单也能进。用自己的机器和模拟的不收费，不用填预算上限；要用收费的模型，先填上它。
2. 点上面的“设定”，建角色、造型和地点，上传参考图并定稿，为角色选音色。
3. 点上面的“分镜”，新建一集，再在左边的列表里新建场和镜头，写动作、出场角色和台词，保存。挪动、删除镜头和场，改场的地点，也在这个列表里；上下键换镜头，“只看待处理”只留下要你处理的，还能选几个镜头一起生成。
4. 右边有三个标签：在“画面和台词”里填内容、生成配音，在“生成”里看报价、生成视频，在“记录”里看进展和花费。进度会自动刷新，关掉页面也不影响。
5. 可以多次生成。每次成功的视频都是一个候选，中间把它们和定稿放在一起，同步播放着比较：可以并排、单个看或者重叠对比，也可以和定稿一起放大。空格播放，左右键逐帧，按 1、2、3 选用那个候选。选用之后停在原地，给出下一个要处理的镜头；只有一个候选的镜头，可以在左边列表的上面一次“都选用”；随时可以换，别的候选都留着。
6. 改了台词、定稿或音色后，受影响的候选和配音会标为“可能过期”，写明哪里改了。不会自动删除或重做：没影响就点“没影响，继续用”，有影响就照镜头页上的步骤，先处理配音，再生成视频，再选用新的候选。
7. “画布”能看到每个镜头做到哪一步、用了哪份定稿，右边写着下一步该做什么、这一集花了多少。点一份定稿，会亮出用到它的镜头；右下角有操作方法。新建、删除场和镜头在“分镜”。全部花费和需要处理的任务，在作品的“生成记录”里看，点右上角的预算也能过去。
8. 回到首页，能看到上次停在哪里、哪些事等你处理；点作品直接回到上次那一集。不做了的作品可以[归档或者删除](install.md#归档和删除作品)。
9. 界面默认深色，左下角可以换成浅色，记在这个浏览器里。

生成按钮旁边可以选“模拟哪种情况”，用来看出问题时是什么样子，例如审核不通过、下载失败，以及“提交超时，但其实已经收到”。最后这种会变成“状态不明”：可以填写供应商编号接着查，也可以确认没有提交、释放预算。“内容完整，但通不过检查”会停在下载失败（配音是保存失败）：播放之后，可以确认能用，也可以结束这个任务。

想看清中间的进度，在 `.env` 里把 `SIMULATED_STEP_MS` 调大，例如 `20000`，再重新启动。

## 测试

```sh
npm run typecheck
npm run lint                      # npm run format 可以自动修正
npm test                          # 接口、迁移、媒体、后台任务进程和安装包，包括强行结束各个进程
npm run test:agents               # 用真的 Claude Code 和 Codex 接假的模型，从剧本做到导出；先执行 npm ci --prefix test/agents
npm run test:bundled              # 同一份测试，数据库换成安装包自带的那种，不用 Docker
npx playwright install chromium   # 只需要第一次执行
npm run test:e2e                  # 在浏览器里走完整流程
```

测试会自己启动临时的 PostgreSQL 容器（名字以 `green-fruit-test-` 开头，端口随机），结束后自动删除，不会用到 `.env` 和开发数据库。测试被强行中断时会留下容器，下次运行测试时自动清掉；只清自己建的、而且建它的测试进程已经结束的，别的容器都不动（只在 Linux 上清）。

## README 里的截图

改了界面之后，这样全部重拍，一共一两分钟：

```sh
npm run readme:images
```

程序在 `docs/readme-images` 里：它先画好示例作品《灯渡》的画面，再起一套临时的 studio（自己的数据库、端口和媒体目录，用完全部删掉），从剧本做到成片，中间停下来截图，写进 `docs/images`。模型用测试里那几个假的，不联网，也不花钱。要先装好 Docker、FFmpeg，和测试用的浏览器。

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

- 上传的图片、生成的配音和视频存在 `MEDIA_DIR`（默认是仓库里的 `media/`，Compose 里是 `media` 卷），文件名是系统生成的编号，类型和尺寸记在数据库里。读取要先登录；不用登录时，只有这台电脑自己的 studio 网页读得到。
- 先写文件，再写数据库，所以有记录就一定有文件。上传或下载中断可能留下没有记录的文件；换下来、又没有进过定稿的图片也会留着。它们不影响使用，想腾出空间时清理：

  ```sh
  npm run media:clean                # 只列出数量
  npm run media:clean -- --delete    # 删除
  # Compose：docker compose run --rm api node apps/api/src/cli/clean-media.ts
  ```

  只处理一天以前的文件，不会动正在使用的图片、任何一版定稿里的图片，以及生成任务用过的素材和结果。没有记录的文件会被当作多余的，所以连错数据库、或数据库恢复到较早的备份后，不要加 `--delete`。

- 备份时先备份数据库，再复制媒体目录，两份一起保存。媒体目录里的 `.thumbnails` 是缩小的图，可以不备份，也可以随时整个删掉，用到时会再做。

## 账号

从代码启动的默认要登录。只在自己的电脑上用时，可以在 `.env` 里写 `SIGN_IN=none`，打开就是最早的那个管理员，下面这些就都没有了；监听别的地址、设了 `APP_ORIGIN` 对外提供，或者用 Compose 运行时，写了它会拒绝启动。安装包装的默认不用登录，见[要不要登录](install.md#要不要登录)。

- 管理员管理成员和预算上限，成员负责创作。网页上只能新增成员；要再加一个管理员，用上面的命令行。
- 停用后，对方已登录的会话立即失效。不能停用自己，所以总会有至少一个管理员。目前没有恢复账号的功能，网页上也不能改密码；用安装包装好的，可以用 [`gfs password`](install.md#忘了密码) 重设。
- 同一账号 15 分钟内登录失败 10 次，或同一地址（IPv6 按 /64 网段）失败 30 次，要等这 15 分钟过去才能再试。
- 登录一次保持 30 天，之后要重新登录。

## 打安装包

怎样发布一版见 [releasing.md](releasing.md)。安装包这样打，结果在 `release/` 里，把 `install.sh` 和压缩包一起给对方：

```sh
npm run package                      # 现在这种系统用的
npm run package -- darwin-arm64      # 别的系统用的，要在 Linux 上打；写 all 是全部四种
npm run package:check                # 在一台 Mac 上检查安装包用的，见 docs/releasing.md
```

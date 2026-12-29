# 漫剧创作 studio

把剧本做成一集集可发布的漫剧。用词见 [GLOSSARY.md](GLOSSARY.md)，设计见 [docs/design.md](docs/design.md)。

目前能做的：

- **管理**：登录和成员，接入自己的文字模型和视频模型。
- **首页**：从导入剧本开始；汇总要你处理的事、正在生成的任务、花费，以及上次做到哪里。
- **剧本**：导入 Word、文本文件或粘贴的文字，用文字模型拆成场和镜头，台词一个字不改；对照原文修改，确认之后自动建好集、场和镜头。没有设置文字模型时，只按格式拆，不花钱。
- **设定**：建角色、造型和地点，上传参考图并定稿，为角色选音色（目前是模拟的）。
- **分镜**：写画面和台词，查看拼好的视频提示词和生成前检查；生成配音，或者上传自己的录音；看报价、生成视频，比较候选、选用；改动之后标出可能过期的。

视频可以用模拟的模型，不花钱；也可以选真实的 MAGI-2，会真的花钱（还没有用真实密钥试过）。还不能把选好的镜头合成一集成片。

## 在本机启动

需要 Node.js 26.15 以上的 26.x 版本、Docker，以及 FFmpeg（`ffmpeg` 和 `ffprobe` 命令能用，带 libx264）。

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

   请用上面的地址打开，不要换成 `localhost`：为了防止跨站请求，服务只接受来自这个地址的写操作。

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

现在的配音和视频都由模拟模型生成，**不联网，也不花钱**。单价、时长和张数限制用 MiniMax 的官方数值，视频用作品里的地点图铺满画面，把定稿图里的人物抠出来放在前面，缓慢推近或平移；右上角一直写着“模拟画面 没有花钱”。定稿图的背景干净才抠得出人，背景复杂的会整张摆在前面。同一个镜头多生成几次，取景、位置和色调都不同，可以试候选对比。配音是起伏的单音，不是说话。

想直接看效果，先建两部示例作品（竖屏动漫和横屏真人风格各一部）：

```sh
npm run demo:create -- --username 用户名
```

它只能在还没有作品的数据库里执行，已有作品时会拒绝，什么都不写。数据库里还没有账号时，会顺便新建这个管理员；已经有了就输入它的密码。图片是仓库里自带的插画，不联网，大约半分钟。真人风格那一部也只有插画，参考图上都写着“示意图”。各个镜头停在不同的进度：没填完、没配音、没生成、待选用、已选用、可能过期，还有一个“状态不明”等你处理。

自己从头做一遍：

1. 在首页新建空白作品，在“作品设置”里填预算上限。没有上限不能生成。以后要改，从首页作品卡片右上角的菜单进。
2. 点上面的“设定”，建角色、造型和地点，上传参考图并定稿，为角色选音色。
3. 点上面的“分镜”，新建集、场和镜头，写动作、出场角色和台词，保存。
4. 镜头页的右边有三个标签：在“画面和台词”里填内容、生成配音，在“生成”里看报价、生成视频，在“记录”里看进展和花费；中间比较候选。进度会自动刷新，关掉页面也不影响。
5. 可以多次生成。每次成功的视频都是一个候选，在“候选”里并排比较，选用一个，随时可以换。
6. 改了台词、定稿或音色后，受影响的候选和配音会标为“可能过期”，写明哪里改了。不会自动删除或重做：没影响就点“没影响，继续用”，有影响就照镜头页上的步骤，先处理配音，再生成视频，再选用新的候选。
7. 集的页面能看到每个镜头做到哪一步，以及这一集花了多少。全部花费和需要处理的任务，在作品的“生成记录”里看，点右上角的预算也能过去。
8. 回到首页，能看到上次停在哪里、哪些事等你处理；点作品直接回到上次那一集。
9. 界面默认深色，左下角可以换成浅色，记在这个浏览器里。

生成按钮旁边可以选“模拟哪种情况”，用来看出问题时是什么样子，例如审核不通过、下载失败，以及“提交超时，但其实已经收到”。最后这种会变成“状态不明”：可以填写供应商编号接着查，也可以确认没有提交、释放预算。“内容完整，但通不过检查”会停在下载失败（配音是保存失败）：播放之后，可以确认能用，也可以结束这个任务。

想看清中间的进度，在 `.env` 里把 `SIMULATED_STEP_MS` 调大，例如 `20000`，再重新启动。

## 真实的视频模型 MAGI-2

接的是 Sand.ai 国内站的官方接口。**会真的花钱，还没有用真实密钥试过。**

1. 填密钥：用管理员登录，点左边的“模型”→“添加供应商”→“Sand.ai（MAGI-2 视频）”，填好后点“测试连接”，会显示账户余额，不花钱。要先到 [Sand.ai 开放平台](https://platform.sandai.cn)实名认证、充值、新建 API 密钥，并在 `.env` 里填好 `SECRETS_KEY`。
2. 给台词上传自己的录音：在镜头页的“配音”里点“上传录音”，支持 WAV、MP3 和 M4A（手机录的就行），每句最长 30 秒，不花钱。只能用自己的声音，或者本人同意的声音。模拟配音只是提示音，拿去生成看不出口型。
3. 选模型：在镜头页的“生成视频”里选 MAGI-2，或者在作品设置里设成默认的。第一次会要你确认，因为从这时起，作品的预算上限管的就是真钱。
4. 选生成方式：**批量**每秒 0.3 元，不保证什么时候好，最晚 72 小时，过期不收费；**实时**每秒 0.5 元，马上开始排队。
5. 橙色的按钮会真的花钱。提交之后不能取消，可以关掉页面，回来再看。

余额不足时批量任务会暂停，充值后自动继续。一直没有结果时可以不再等，之后有了结果，点“接着查”能取回来。期限和下载的域名在 `.env` 里改，见 `.env.example` 里 `SAND_AI_` 开头的两项。

## 文字模型

拆剧本用你自己已有的文字模型。用管理员登录，点左边的“模型”：添加供应商，加一个模型，测试连接，再让“拆剧本”用它。没有设置时用内置的模拟模型，它只认剧本的格式，不联网也不花钱。

| 接口类型           | 适合什么情况                                                                        | 要填什么                                                     |
| ------------------ | ----------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| OpenAI 兼容        | 大多数模型服务都支持，例如 OpenAI、DeepSeek、MiniMax，以及自己运行的 Ollama 和 vLLM | 接口地址（不带 `/chat/completions`）、密钥、模型名           |
| Anthropic Messages | Claude 官方接口，以及兼容它的服务                                                   | 接口地址（不带 `/v1/messages`）、鉴权方式、密钥、模型名      |
| Amazon Bedrock     | 已经有 AWS 账号，想用 Bedrock 上的模型                                              | 区域、模型编号；用服务器的 AWS 身份，或者填 Bedrock API 密钥 |

填写的例子，模型名以供应商现在的文档为准：

| 供应商              | 接口类型           | 接口地址或区域                        | 鉴权方式                | 模型名                             |
| ------------------- | ------------------ | ------------------------------------- | ----------------------- | ---------------------------------- |
| OpenAI              | OpenAI 兼容        | `https://api.openai.com/v1`           | `Authorization: Bearer` | 照它的模型列表填                   |
| DeepSeek            | OpenAI 兼容        | `https://api.deepseek.com`            | `Authorization: Bearer` | `deepseek-flash`                   |
| MiniMax             | Anthropic Messages | `https://api.minimax.cn/anthropic`    | `Authorization: Bearer` | `MiniMax-M4`                       |
| Claude              | Anthropic Messages | `https://api.anthropic.com`           | `x-api-key`             | `claude-opus-5-6`                  |
| 本机的 Ollama       | OpenAI 兼容        | `http://127.0.0.1:11434/v1`，要先放行 | 不需要密钥              | 执行 `ollama ls` 看到的名字        |
| Bedrock 上的 Claude | Amazon Bedrock     | `us-east-1`                           | 服务器的 AWS 身份       | `global.anthropic.claude-opus-5-6` |

- **密钥加密保存**，需要在 `.env` 里填 `SECRETS_KEY`。以前建好的 `.env` 没有这一项，照“更新代码之后”补上，再重新启动。
- **`SECRETS_KEY` 要单独保管，不要和数据库备份放在一起。** 丢了或换掉它，已经保存的密钥就解不开，要重新填写；作品和花费记录不受影响。
- **用本机或内网的模型**（例如 Ollama）时，在 `.env` 里用 `MODEL_ALLOWED_HOSTS` 放行，例如 `127.0.0.1:11434`。写法要和填写的接口地址一致。在 Compose 里，`127.0.0.1` 指的是容器自己，不是宿主机。
- **用服务器的 AWS 身份**时，在运行接口服务的机器上执行 `aws sts get-caller-identity`，能看到现在用的是哪个身份。它需要 `bedrock:InvokeModelWithResponseStream` 权限，范围要同时包括模型和推理配置。用 Compose 运行时，容器看不到宿主机上的 `~/.aws` 和环境变量；宿主机是 EC2、已经绑定 IAM 角色，而且元数据服务的跳数上限至少是 2 时才能用，否则请改用 Bedrock API 密钥。
- 改接口类型、地址、区域或鉴权方式时，要重新填密钥。服务器环境变量里的 `AWS_ENDPOINT_URL` 和 `ANTHROPIC_CUSTOM_HEADERS` 不起作用。
- **测试连接会发一到三次很小的请求**，按供应商的价格收费，通常不到一分钱。
- 接口服务直接连供应商，不使用 `HTTPS_PROXY` 之类的代理设置。

各家接口的差别见[调研](docs/research/text-model-apis.md)。

## 给角色和地点出图

打开一个造型或地点，在“出图”里写好提示词，看清价格再出。三视图一次画在一张上，挑好一张放进图位，其余的都留着，随时能换回来。没有选图片模型时用模拟的，不联网也不花钱。

- 现在能用的是 Amazon Bedrock 上的 Stability，0.07 美元一张。先加一个 Amazon Bedrock 供应商，再把它选给“角色定稿图”和“地点定稿图”。
- 它需要 `bedrock:InvokeModel` 权限，固定用 `us-west-2`，和供应商里填的区域无关。用短期的 Bedrock API 密钥时，要在这个区域创建。
- 中文描述由“整理生图提示词”选的文字模型写成英文，没有单独选时用拆剧本的那个。都没有时自己写英文。
- 它会在 2027-05-09 停用，见[调研](docs/research/bedrock-image.md)。

## 导入剧本

在作品列表点“导入剧本”，或者打开作品的“剧本”。可以粘贴文字，或上传 `.docx`、`.txt`（认得 UTF-8 和 GBK）、`.md`；按“第 N 集”的标题分成多集，每集最多 8000 字，空格也算。拆好之后是拆分稿，改好并确认，才变成正式的集、场和镜头。

没有选文字模型时，用模拟的：它只认格式，不理解剧情，动作直接照抄原文，不联网也不花钱。示例剧本在 `packages/shared/src/sample-script.ts`。

## 测试

```sh
npm run typecheck
npm run lint                      # npm run format 可以自动修正
npm test                          # 接口、迁移、媒体和后台任务进程，包括强行结束后台进程
npx playwright install chromium   # 只需要第一次执行
npm run test:e2e                  # 在浏览器里走完整流程
```

测试会自己启动临时的 PostgreSQL 容器（名字以 `green-fruit-test-` 开头，端口随机），结束后自动删除，不会用到 `.env` 和开发数据库。测试被强行中断时会留下容器，下次运行测试时自动清掉；只清自己建的、而且建它的测试进程已经结束的，别的容器都不动（只在 Linux 上清）。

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

- 上传的图片、生成的配音和视频存在 `MEDIA_DIR`（默认是仓库里的 `media/`，Compose 里是 `media` 卷），文件名是系统生成的编号，类型和尺寸记在数据库里。读取要先登录。
- 先写文件，再写数据库，所以有记录就一定有文件。上传或下载中断可能留下没有记录的文件；换下来、又没有进过定稿的图片也会留着。它们不影响使用，想腾出空间时清理：

  ```sh
  npm run media:clean                # 只列出数量
  npm run media:clean -- --delete    # 删除
  # Compose：docker compose run --rm api node apps/api/src/cli/clean-media.ts
  ```

  只处理一天以前的文件，不会动正在使用的图片、任何一版定稿里的图片，以及生成任务用过的素材和结果。没有记录的文件会被当作多余的，所以连错数据库、或数据库恢复到较早的备份后，不要加 `--delete`。
- 备份时先备份数据库，再复制媒体目录，两份一起保存。

## 账号

- 管理员管理成员和预算上限，成员负责创作。网页上只能新增成员；要再加一个管理员，用上面的命令行。
- 停用后，对方已登录的会话立即失效。不能停用自己，所以总会有至少一个管理员。目前没有恢复账号和修改密码的功能。
- 同一账号 15 分钟内登录失败 10 次，或同一地址（IPv6 按 /64 网段）失败 30 次，要等这 15 分钟过去才能再试。
- 8 小时没有操作，或登录满 7 天，需要重新登录。

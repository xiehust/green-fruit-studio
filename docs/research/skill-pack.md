# 把 studio 做成 Skill 包：可行性小试

读取和实测日期都是 **2026-12-29**，代码以当天早些时候的 `main`（`9aa1f4f`）为准。只考虑 Mac（两种芯片）和 Linux。

没有调用任何模型，也没有花钱。需要真的会话时，用真的 `claude` 和 `codex` 接一个**假的模型服务**，它只回预先写好的步骤。脚本在分支 `prototype/skill-pack`，用完即弃，不合并。

- 不加标记：在这台 Linux arm64 机器上实测过。
- 【文档】：官方文档或源码写明，没有实测。
- 【没验证】：还不知道。

## 结论

**能做，没有发现做不成的地方。最大的未知是 Mac：我们一次都没有在 Mac 上跑过。** 请先照[Mac 检查清单](#mac-检查清单)跑一遍，再正式动手。

1. **数据库不用 Docker。** 换成一份普通的 PostgreSQL 18.7 程序，只开 Unix socket，不开端口。studio 的代码不改就能跑，第一次启动 1.6 秒，以后 0.9 秒。现有的数据库和接口测试 519 条过了 518 条，剩下那条测的是清理 Docker 容器。
2. **agent 经 MCP 和 studio 说话，不靠命令行。** 两家的沙盒默认都连不上本机的 socket 和端口。MCP 服务由 agent 程序自己在沙盒外启动，不用改设置就能连，还能直接把图片交给模型。
3. **studio 也由 MCP 服务启动。** 会话结束后它还在，也有网络。在沙盒里用命令启动的，命令一结束就被杀掉。
4. **一个仓库、一份清单，两家都能装和更新。**
5. **私有的 Node 26 和其他程序都下载到 `~/.green-fruit`**，不动系统里的。Mac 上下载约 190 MB，占约 550 MB；装完断网能启动。
6. **能防误操作，防不住同一台机器上的恶意程序。** 不在沙盒里的 agent 和主人是同一个系统用户，读得到主人能读的一切。真正的上限是**供应商账户里只充输得起的钱**。

## 推荐的做法

### 用户装的时候

在自己的终端里执行一次，不经过 agent，所以不会遇到沙盒：

```sh
curl -fsSLO https://github.com/<发布仓库>/releases/latest/download/install.sh
sh install.sh
```

会看到（示意）：

```text
要装到 ~/.green-fruit，不改系统里的东西，约占 550 MB。
  Node 26.15.1        31 MB   nodejs.org
  PostgreSQL 18.7     71 MB   Maven 中央仓库
  FFmpeg              已经有了，带 libx264，不下载
  studio              26 MB   GitHub
继续吗？[y/N] y
下载完成，校验值全部一致。
已装进 Claude Code。已装进 Codex。
请新开一个会话，说“启动漫剧 studio”。
```

脚本最后替用户执行两家各自的安装命令，用户也可以自己执行：

```sh
claude plugin marketplace add <所有者>/<发布仓库> && claude plugin install green-fruit@green-fruit
codex  plugin marketplace add <所有者>/<发布仓库> && codex  plugin add     green-fruit@green-fruit
```

### 用的时候

新开一个会话，说“启动漫剧 studio”，或者在 Claude Code 里输入 `/green-fruit:green-fruit-studio`、在 Codex 里输入 `$` 从列表里选。然后：

1. agent 调用 `studio_start`，studio 在后台启动，浏览器自动打开并且已经登录。agent 只得到“已经启动”，看不到登录链接。
2. Claude Code 的手动模式里，每个工具第一次用时问一次，选第 2 项以后不再问。Codex 没有问。
3. 要花真钱时，agent 只能提交“等你批准”。网页上出现橙色按钮，写着金额，主人点了才提交。

### 各部分怎么选

| 部分 | 选什么 | 为什么不选别的 |
| --- | --- | --- |
| 数据库 | zonky 的 PostgreSQL 程序，直接从 Maven 下载 | npm 的 `embedded-postgres` 里是同一份，但 Mac 的包大 80%，而且它的启动代码会在 Node 退出时关掉数据库 |
| 通道 | MCP，里面走 Unix socket | 命令行在两家沙盒里都要另外放行；端口谁都能连，还要自己造一个密钥 |
| 命令行 `gfs` | 留着，给人用：启动、停止、登录、备份、更新 | 不当作 agent 的日常通道，原因见[第 3 条](#3-agent-怎样和-studio-说话) |
| Node | 下载一份私有的，核对校验和 | 让用户自己装容易版本不对；打成单个文件省不下多少 |
| FFmpeg | 先用已有的，检查带不带 libx264；没有再下载 | 直接打进包里就要承担 GPL 的提供源码义务 |
| 仓库 | 另建一个小的发布仓库 | 现在的仓库是私有的，朋友读不到；装插件也不该把整个代码库拉下来 |

### 动手时要改的地方

- `postgresConfigFromEnv` 要求密码不为空。只开 socket 时由系统认人，不需要密码。
- 端口自动选空闲的，`APP_ORIGIN` 跟着变。
- 时区写死 UTC，排序规则写死 `C.UTF-8`，不跟着用户的系统走。
- 加“agent”这种身份：只能提交模拟任务和“等你批准”的请求，付费的接口一律拒绝。
- 启动时认出[过期的 `postmaster.pid`](#1-不用-docker-的数据库)。
- 更新前先停止，再把整个数据库目录复制一份。这份 PostgreSQL 里没有 `pg_dump`。

## Mac 检查清单

拿自己的 Mac 照着跑，大约下载 400 MB、占 1.5 GB，结束后删掉 `~/gfs-mac` 就干净了。不会用到现有的 Claude 和 Codex 登录，也不碰正在运行的 studio。**最好在 Apple 芯片和 Intel 上各跑一遍。** 只有 Apple 芯片时，可以先执行 `arch -x86_64 zsh`，再把第 1 步的几个值换成 Intel 的，用转译代替；这只能说明程序能跑，不等于真的 Intel 机器。

**1. 准备**，Apple 芯片：

```sh
sw_vers -productVersion; uname -m; echo ${#HOME}
A=arm64;  PGA=darwin-arm64v8; FF=arm64/1795207104_9.1
```

Intel 改成 `A=x64; PGA=darwin-amd64; FF=amd64/1795212433_9.1`。

应该看到：系统 13.5 以上，`arm64` 或 `x86_64`，家目录长度远小于 70。

**2. 下载并核对。**

```sh
mkdir ~/gfs-mac && cd ~/gfs-mac
curl -fsSLO https://nodejs.org/dist/v26.15.1/node-v26.15.1-darwin-$A.tar.xz
curl -fsSL https://nodejs.org/dist/v26.15.1/SHASUMS256.txt | grep "darwin-$A.tar.xz" | shasum -a 256 -c
M=https://repo1.maven.org/maven2/io/zonky/test/postgres/embedded-postgres-binaries-$PGA/18.7.0
curl -fsSL $M/embedded-postgres-binaries-$PGA-18.7.0.jar -o pg.jar; shasum -a 256 pg.jar
for t in ffmpeg ffprobe; do curl -fsSL https://ffmpeg.martin-riedl.de/download/macos/$FF/$t.zip -o $t.zip; done
shasum -a 256 ff*.zip
```

应该看到第一行 `OK`，其余和下表一样：

| 文件 | Apple 芯片 | Intel |
| --- | --- | --- |
| `pg.jar` | `42b3812af4fd991ba3b06378590069b082a5912c77ee35b54b25800fcfc52af1` | `b30057b89dcf6d9c45b22d1f9acddd1a0c8999193d00e7fad8058b6863c6620b` |
| `ffmpeg.zip` | `1f66e9a690a7f1c9e60b012379f8869c11818d1797f45b21dbb2f2564ba61ae1` | `35b3d82cccc2c1d644d49d15f5e57eb913a08ef68f798042c90eecec62c51f1e` |
| `ffprobe.zip` | `6ef2df5f575042923a28537ab37adf936f28bf3e7b85de23a1447ed447ec1dbd` | `41ca7b7cba7992e33f1da3f1bf54db8ec103a4d387b1bfac3162062e8b1074ad` |

**3. 解开，看系统拦不拦。**

```sh
tar xf node-*.tar.xz && mv node-v26.15.1-darwin-$A node
mkdir pg ff && unzip -q pg.jar -d jar && tar xf jar/*.txz -C pg && unzip -q ffmpeg.zip -d ff && unzip -q ffprobe.zip -d ff
export PATH=$PWD/node/bin:$PWD/ff:$PATH
xattr -r pg ff node | grep -c quarantine; node -v; pg/bin/postgres --version; ffmpeg -version | head -1
```

应该看到 `0`、`v26.15.1`、`postgres (PostgreSQL) 18.7`、`ffmpeg version …9.1…`，**没有弹出“无法验证开发者”**。

**4. 单独试数据库。**

```sh
git clone -q -b prototype/skill-pack git@github.com:xiehust/green-fruit-studio.git src && cd src && npm ci
node prototype/pg-trial.mjs ../pg ../t1
```

应该看到：第一次启动到能连几秒之内，`监听的 TCP： 没有`，最后 `没有丢`。

**5. 启动真的 studio。**

```sh
npm run build && node prototype/launch.mjs start ../h ../pg .
lsof -nP -iTCP -sTCP:LISTEN | grep "$(cat ../h/run/api.pid)"
```

应该看到“网页能打开了”和地址，浏览器能打开登录页；第二条只有 `127.0.0.1`，没有 `*`。**关掉这个终端窗口，刷新网页，应该还能打开。** 再合上盖子几分钟，打开后还能用。最后回到 `src` 执行 `node prototype/launch.mjs stop ../h`（要先重新 `export PATH`）。

**6. 跑现有的测试。**

```sh
EMBEDDED_PG=$PWD/../pg EMBEDDED_TCP=1 npx vitest run packages/db packages/media apps/api packages/models/test/simulated-video.test.ts
```

应该只有 `leftovers.test.ts` 失败，它要用 Docker。

**7. 试两家的沙盒和 MCP。** 用假的模型服务，不花钱，约 20 秒：

```sh
node prototype/try-agents.mjs
```

Mac 上装的是公司内部的 `claude` 时，它会提示没有跑起来。先把公开版装到临时目录，再跑一遍：

```sh
npm install --prefix ../cc @anthropic-ai/claude-code && export PATH=$PWD/../cc/node_modules/.bin:$PATH
```

| 看哪里 | 应该看到 | 不是这样时说明什么 |
| --- | --- | --- |
| Codex `:read-only`、`:workspace` | socket、端口、公网都是 ✗，读主密钥 ✓ | 如果能连，命令行也能当通道 |
| Codex `sock` | 只有 Unix socket 变成 ✓。Linux 上仍是 ✗ | 源码是这样写的，等这一步确认 |
| 在沙盒里启动的后台进程 | 可能“还在”，但“不能联网” | 正因为这样，不能在沙盒里启动 |
| 两家“MCP 连上 studio”和“图片交给了模型” | 都是 行 | **不行的话，整个通道要重新想** |
| 两家经 MCP 启动的后台进程 | “还在；能联网” | **不行的话，要改成在终端里启动** |

**8. 重启电脑**，再做一次第 5 步的启动，应该照样能打开。

请把每一步的输出原样发回来。

## 逐条的证据

### 1. 不用 Docker 的数据库

**来源比较。** PostgreSQL 官方没有给 Mac 和 Linux 提供解开就能用的程序包，下面都是第三方编译的。

| 来源 | Linux 最低 glibc | Mac 最低版本 | 下载大小 | 看法 |
| --- | --- | --- | --- | --- |
| zonky（Maven）[P1] | 2.27 | 13.0，两种芯片合在一个文件里 | Linux 14–15 MB，Mac 71 MB | **选它。** 每个文件有校验值和签名（签名没有核对） |
| npm `embedded-postgres` 18.7 [P2] | 同上 | 同上 | Linux 23 MB，Mac 128 MB | 里面的 `postgres` 和 zonky 的逐字节相同 |
| theseus-rs [P3] | **2.36** | **15.0** | Linux 40 MB，Mac 89–92 MB | 来源最清楚：有构建证明、软件清单、各依赖的许可证，也带 `pg_dump`。但 Ubuntu 22.04、Amazon Linux 2023 和 macOS 14 都用不了。做备选 |
| EDB [P4] | 没有 | 没有打开看 | Mac 460 MB | 太大，Linux 的地址返回 403 |

- npm 的包靠安装脚本补符号链接，而现在的 npm 默认不执行安装脚本。这也是不用它的理由。
- 包里只有 `initdb`、`pg_ctl`、`postgres`。没有 `psql` 和 `pg_dump`。
- Linux 的包自带 OpenSSL 1.1.1 和 ICU 60，都已经停止维护。只开 socket 时不用 TLS，排序也不用 ICU，影响很小。

**只开 socket。** 行，`listen_addresses` 留空，socket 权限 `0700`。用 `peer`，由系统核对是不是同一个用户，不用密码。路径太长会启动失败：Linux 实测上限 107 个字符，Mac 约 103（没有实测）。放在 `~/.green-fruit/run/` 下，Mac 上约 50 个字符，够用。

**现有的测试。** 10 个迁移全部通过。

| 用什么跑 | 数据库和接口的测试（519 条） | 后台进程的测试 |
| --- | --- | --- |
| 现在的 Docker | 519 过 | 231 条过 230。没过的那条是因为开发用的端口被别人占着 |
| 新的，只开 socket | 515 过 | 231 条过 230 |
| 新的，改用本机端口加密码 | **518 过** | 只重跑了没过的那个文件和强行结束的，14 条全过 |

没过的都和数据库本身无关：一条清理 Docker 容器，其余几条要经过 TCP 转发，或者故意填错密码，改用端口之后就过了。

- **排序规则**：现在的 Docker 镜像是 Alpine，按字节排序。新的明确写 `C.UTF-8`，也按字节，不依赖用户系统装了什么语言包。照搬系统的 `en_US.UTF-8` 和上海时区再跑一遍，除了上面几条，只多了一条清理容器的失败。
- **锁**：后台进程的互斥锁、`kill -9` 后台进程的测试都过了。

**时间和占用**（机器很忙，负载 90 以上）：

| | 用时 |
| --- | --- |
| 建库 | 0.7 秒 |
| 只有数据库，第一次、以后启动 | 0.14 秒、0.09 秒 |
| 整套 studio，第一次、以后启动到网页能打开 | 1.6 秒、0.9 秒 |
| 一边写一边 `kill -9` 主进程，再启动 | 0.16 秒，已经写成功的一条没丢，试了 3 次 |

数据库目录 45 MB，写入多时日志会再占一些。整套运行时占内存约 290 MB。

- **`kill -9` 之后能自己恢复**，但有一个例外要处理：电脑重启后，`postmaster.pid` 里的旧编号如果正好被主人的另一个程序占用，数据库会拒绝启动。实测能重现。启动脚本要先核对那个编号是不是我们的数据库。
- **用 root 运行**：`initdb` 和 `postgres` 都直接拒绝。安装脚本遇到 root 就说明原因并停下，不替人建系统用户。
- **系统要求**：最高的是 Node、libvips 和 FFmpeg，都要 glibc 2.28。PostgreSQL 在 Amazon Linux 2023、Ubuntu 24.04 和 26.04 上试过，Alpine 不行。
- 没有在 x64 的 Linux 上运行，只看过文件：要求和 arm64 相同。

### 2. 启动的方式

| 在哪里启动 | 结束后还在吗 | 有网络吗 |
| --- | --- | --- |
| Codex 沙盒里的命令 | 命令一结束就被杀 | 没有 |
| Codex 沙盒外的命令 | 会话结束后还在 | 有 |
| Claude Code，沙盒关着（默认），脱离终端 | 退出后还在，放前台、后台命令里启动都一样 | 有 |
| Claude Code，沙盒开着 | 命令一结束就被杀 | 没有 |
| **MCP 服务启动，两家的沙盒都开着** | **还在** | **有** |

- Claude Code 的文档说，后台任务里用 `setsid` 脱离出去的进程，退出时也会一起停掉 [C1]。我们实测没有停。不要依赖这一点，用 MCP 启动。
- Mac 上没有 `setsid` 命令，要由 Node 的 `detached: true` 来做。
- Mac 上 Codex 用系统自带的沙盒，不像 Linux 那样隔离进程【从源码推断】，所以沙盒里启动的后台进程可能活着却没有网络，提交之后会一直失败。这是最容易误判的情况，所以启动时要自己试一下能不能连供应商，连不上就明说。

### 3. agent 怎样和 studio 说话

**默认的沙盒里，Unix socket 和端口都连不上。** 两者没有差别：

| | Unix socket | 本机端口 | 公网 | 能写哪里 |
| --- | --- | --- | --- | --- |
| Codex 只读 | ✗ | ✗ | ✗ | 哪里都不行 |
| Codex 可写工作区（默认） | ✗ | ✗ | ✗ | 工作区和 `/tmp` |
| Claude Code 沙盒关着（默认） | ✓ | ✓ | ✓ | 主人能写的地方 |
| Claude Code 沙盒开着 | ✗ | ✗ | 先问 | 工作区和它自己的临时目录 |
| **MCP，两家沙盒都开着** | **✓** | ✓ | ✓ | 不受沙盒限制 |

**所以选 MCP，里面走 Unix socket。** socket 只有本用户能连，不用自己造密钥。写在插件里的 `.mcp.json`，两家用同一份：

```json
{ "mcpServers": { "studio": { "command": "sh", "args": ["-c", "exec \"$HOME/.green-fruit/bin/gfs\" mcp"] } } }
```

不要写 `${CLAUDE_PLUGIN_ROOT}`，Codex 不展开它，服务会起不来。

- Codex：只读沙盒里也能用，**一次都没有问**。工具要如实写明 `readOnlyHint`、`destructiveHint` 和 `openWorldHint`。没有试过不写会怎样。
- Claude Code 手动模式：每个工具问一次：

  ```text
   plugin:green-fruit:studio — Studio Status Tool: (MCP)
   Do you want to proceed?
   ❯ 1. Yes
     2. Yes, and don't ask again for plugin:green-fruit:studio — Studio Status commands in <目录>
     3. No
  ```

  想一次都不问，在 `~/.claude/settings.json` 加上：

  ```json
  { "permissions": { "allow": ["mcp__plugin_green-fruit_studio__*"] } }
  ```

**命令行为什么不当主要通道。** 能用，但在 Codex 里很容易失效。Codex 会这样问：

```text
Would you like to run the following command?
Reason: 要连接本机的 studio，允许吗？
$ /…/.green-fruit/bin/gfs status
› 1. Yes, proceed (y)
  2. Yes, and don't ask again for commands that start with `/…/.green-fruit/bin/gfs` (p)
  3. No, and tell Codex what to do differently (esc)
```

选第 2 项，会在 `~/.codex/rules/default.rules` 里写入：

```python
prefix_rule(pattern=["/Users/我/.green-fruit/bin/gfs"], decision="allow")
```

之后这个命令在沙盒外运行，不再问。但是只有完整路径、单独一条命令时才算。实测下面四种都又回到沙盒里，连不上：写成 `~/.green-fruit/bin/gfs`，后面接 `| head`，后面接 `> 文件`，前面有 `cd … &&`。模型经常这样写。而且规则放行的是任何参数，所以 `gfs` 不能提供“读写任意路径”的功能，否则就成了绕过沙盒的口子。

Claude Code 的命令行办法，都实测过：

- 沙盒关着：在 `SKILL.md` 里写 `allowed-tools: Bash(~/.green-fruit/bin/gfs *)`，同意使用这个 Skill 之后，命令不再问（用个人目录里的 Skill 试的）。
- 沙盒开着：另外要在 `~/.claude/settings.json` 里写 `"sandbox": { "excludedCommands": ["~/.green-fruit/bin/gfs *"] }`，并在 `permissions.allow` 里放行。

**只放行这一个 socket 行不行。** Mac 上两家都行，Linux 上都不行：

| | Mac | Linux |
| --- | --- | --- |
| Codex | `[permissions.名字.network.unix_sockets]` 里写上路径【源码】 | 不支持。只有把整个网络打开才连得上 |
| Claude Code | `sandbox.network.allowUnixSockets`【文档】[C2] | 不支持。只能用 `allowAllUnixSockets` 放行全部 |

**图片。** 给文件路径行。Claude Code 的 `Read` 和 Codex 的 `view_image` 都能打开工作区外面的图；Claude Code 手动模式会问一次。MCP 直接返回图片更好，不用告诉 agent 文件在哪里，两家都实测到图片进了发给模型的内容。

**还没验证**：Claude Code 现在默认用自动模式，由 Anthropic 的服务器判断要不要放行，假的模型服务试不出来。桌面应用和编辑器插件也没有试。

### 4. 一个包，两家都能装

一个仓库里只放 Claude Code 的格式，**Codex 照样认得**，不用再写一份：

```text
.claude-plugin/marketplace.json
plugins/green-fruit/.claude-plugin/plugin.json
plugins/green-fruit/.mcp.json
plugins/green-fruit/skills/green-fruit-studio/SKILL.md
```

| | Claude Code 2.1.358（公开版） | Codex 0.180.0 |
| --- | --- | --- |
| 从 Git 仓库装 | `claude plugin marketplace add`，再 `install` | `codex plugin marketplace add`，再 `add` |
| 更新 | `claude plugin update green-fruit@green-fruit`，默认不自动更新 | `codex plugin marketplace upgrade` |
| 从压缩包装 | `claude --plugin-dir 包.zip`【文档】 | 解开后当本地目录添加，目录实测过 |
| 装到哪里 | 自己的缓存目录，路径里带版本号 | 同左 |

安装、认出 Skill、从 0.0.1 更新到 0.0.2，都用真的 Git 仓库实测过。要注意：

- **`SKILL.md` 只用两家都认的字段**：`name`、`description`、`license`、`compatibility`、`metadata`、`allowed-tools` [A1]。
- **Codex 从 0.176 起，默认只把 Skill 的名字给模型看，不给说明**【文档，实测一致】[X1]。所以名字要能看出用途，用户第一次最好自己点名。
- **版本号要改，更新才生效。** 路径里带版本号，所以规则和设置里只写 `~/.green-fruit` 下的固定路径。
- 插件更新和程序更新是两回事。插件只管说明和 `.mcp.json`；程序由 `gfs update` 更新：停止、复制数据库、换程序、迁移、启动，失败就换回去。
- 装好插件后要新开会话，MCP 才会出现。交互式的 Codex 会在后台留一个守护进程，更新之后也要重开。

### 5. 装起来要多少东西

| | Mac Apple 芯片 | Mac Intel | Linux arm64 | Linux x64 |
| --- | --- | --- | --- | --- |
| Node（只留 `bin/node`，约 145 MB） | 31 MB | 33 MB | 34 MB | 35 MB |
| PostgreSQL | 71 MB | 71 MB | 14 MB | 15 MB |
| FFmpeg 和 ffprobe | 57 MB | 68 MB | 55 MB | 65 MB |
| studio 和依赖（解开 130 MB） | 约 26 MB | 约 26 MB | 26 MB | 约 26 MB |
| **下载合计** | **约 185 MB** | **约 198 MB** | **约 129 MB** | **约 141 MB** |

解开后 Mac 约 550 MB，Linux 约 610 MB。机器上已有 FFmpeg 时，Mac 少 134 MB。Mac 的 PostgreSQL 解开有 326 MB，去掉重复文件后是 143 MB。

- **系统最低版本**：Mac 13.5，由 Node 决定。
- **`sharp` 和 `@node-rs/argon2`**：四种系统都有现成的包，不用编译。发布时每种系统各打一个包，用户机器上不执行 `npm`。去掉界面的源码包之后，依赖从 219 MB 降到 112 MB。
- **FFmpeg**，都试了现有的媒体和模拟视频测试（37 条）：
  - Linux：BtbN 的 9.1，glibc 2.28，全过。只保留最近 14 天和每月最后一份（两年）[F1]，所以要固定用月底的那份。
  - Mac：martin-riedl.de 的 9.1，两种芯片都有，最低 macOS 12，有签名和校验值。【没验证】没有在 Mac 上运行。它的 Linux 版要 glibc 2.35，不用。
  - 不要用 shaka-project 的：没有 PNG 解码，8 条失败；Apple 芯片的还要 macOS 26。
  - evermeet.cx 的最新版下载地址已经返回 410。
- **打成单个文件**：【没有实测】不推荐。数据库、FFmpeg、libvips 和两个原生模块照样要放成单独的文件，只省下 Node 旁边的一层目录；Mac 上改过的程序还要重新签名。
- **断网**：装完能启动，在只有回环网卡的环境里实测过。真的生成视频当然要联网。
- **国内网络**：只查了镜像有没有，没有在国内测速。

  | 下载 | 可能慢吗 | 国内镜像 |
  | --- | --- | --- |
  | studio、Linux 的 FFmpeg | **会，在 GitHub 上** | 没有，要自己放一份 |
  | PostgreSQL | 可能 | 阿里云和华为云的 Maven 镜像都有，大小一致。npmmirror 上没有 Mac 的 18.7 |
  | Node | 可能 | npmmirror 有，大小一致 |
  | Mac 的 FFmpeg | 可能，服务器在国外 | npmmirror 只有另一家的 6.1 版，能用 Homebrew 的更省事 |

  安装脚本按顺序试几个地址，**不管从哪里下载，都核对写在脚本里的校验值**。也要支持从一个现成的压缩包离线安装。

### 6. 许可证

这是工程上的整理，不是法律意见。关键的差别是**谁在分发**：安装脚本让用户从官方地址下载时，我们只要写明用了什么、从哪里来；把文件放进我们自己的包或者自己的下载地址，就要承担下面“自己打包”那一列。

| 东西 | 许可证 | 脚本从官方下载 | 自己打包 |
| --- | --- | --- | --- |
| FFmpeg（带 libx264） | GPL 3，两家的编译选项都带 `--enable-gpl --enable-version3` | 写明来源和许可证 | 附许可证全文，并在下载处旁边提供**对应的完整源码**，包括 x264 等依赖和编译脚本 [L1]。**不要打包** |
| libvips 等（在 `sharp` 里） | LGPL 3 | — | **一定会打包。** 写明用到了它，附 LGPL 和 GPL 全文，保留成可以替换的独立文件 [L2]，并写明源码在哪里。npm 包里只有清单，没有许可证原文 |
| PostgreSQL | PostgreSQL 许可证 | 写明来源 | 附版权声明。zonky 的包里**没有**，要自己补，连同 OpenSSL、ICU、libxml2 等 |
| Node | MIT，另含很多第三方 | 写明来源 | 附它自带的 `LICENSE` |
| 运行依赖，138 个包 | MIT 87，Apache 2.0 30，ISC 8，BlueOak 6，BSD 4，LGPL 1，其他 2 | — | 附每个包的许可证，Apache 的还要保留 `NOTICE`。有 10 个包里没有原文，要手工补 |
| 界面里的依赖 | 主要是 MIT 和 ISC | — | 构建时已经写进 `licenses/scripts.md` |
| Inter、Noto Sans SC | OFL 1.1 | — | 已经带了许可证全文，不能单独卖字体 |
| 示例插画 | 自己画的 | — | 没有要求 |

- 我们的程序是另起一个进程调用 FFmpeg，没有链接它，通常不会因此变成 GPL。
- **studio 自己还没有写许可证。** 没有写就是保留全部权利，朋友在法律上连使用都没有写明。发布前请主人决定，至少写一句“可以自己使用，不能再分发”。
- 建议在发布包里放一份 `THIRD_PARTY_LICENSES`，由脚本生成，在网页的“关于”里能打开。

### 7. 安全

先查了 ARCC，也读了 `builder-security`。和这里有关的三条：只监听本机；数据库不能为了省事关掉认证；不要自己造认证，要用目标环境里现成的办法。

**已经符合的**：网页只监听 `127.0.0.1`，数据库没有端口，由系统的 `peer` 认人，agent 的 socket 只有本用户能连。

**网页怎样免去记密码。** 建议：

1. `gfs` 启动 studio 时，生成一个 60 秒内有效、只能用一次的登录码。
2. 写进只有本人能读的临时网页文件，用系统命令打开它，由它把登录码提交给 studio，换成现在的登录状态。Jupyter 就是这样做的，为的是不让登录码出现在进程列表里 [S1]。
3. 登录码**不写进输出和日志，也不返回给 agent**，否则 agent 就能用主人的身份登录并批准花钱。
4. 打不开浏览器时（例如用 SSH），让主人在自己的终端里执行 `gfs login`。

> **请主人拍板**：一次性登录码仍然是自己造的秘密，和“不要自己造认证”有出入。理由是只在本机用、立刻换成现有的会话、有 Jupyter 的先例。不接受的话，就留着现在的账号密码，把登录有效期放长，让浏览器记住。

浏览器的 cookie 不分端口，同一台机器上别的 `127.0.0.1` 网页服务也会收到它。cookie 的名字要带上这一份安装的编号，避免冲突；这一点防不住恶意的本机服务。

**agent 的通道**，由服务端判断，不靠提示词：

| 要做到 | 怎么做 |
| --- | --- |
| 能提交 | 从 socket 进来的一律是“agent”身份，只列出允许的操作，没列出的都拒绝 |
| 不能替人批准花钱 | agent 只能建“等你批准”的请求，里面记下报价的指纹。付费提交只接受网页登录的主人，并且照现在的办法重新核对指纹。改预算上限、确认“状态不明”也只能在网页做 |
| 读不到供应商密钥 | agent 的接口里没有任何和密钥有关的操作；现在的接口也只返回末 4 位 |

**哪些只能防误操作。** 主密钥、数据库和 agent 都属于同一个系统用户：

- 两家的沙盒默认**都读得到** `~/.green-fruit` 里的主密钥，实测过。有主密钥，又能读数据库，就能解出供应商密钥。
- 不在沙盒里的 agent 可以直接连数据库改内容，或者伪造登录。
- 同一台机器上的恶意程序也一样，放进系统钥匙串也只是多一道坎。

所以要写明白：**这套办法防的是 agent 误解了意思，不防它被恶意内容操纵，也不防恶意程序。** 能做的补救，按有用的程度排：

1. **供应商账户里只充输得起的钱。** Sand.ai 是预付费，余额就是真正的上限。
2. 主密钥单独放在 `~/.green-fruit/secrets/`，请用户挡住它。Claude Code 写进 `~/.claude/settings.json`【文档】：

   ```json
   {
     "permissions": { "deny": ["Read(~/.green-fruit/secrets/**)"] },
     "sandbox": { "credentials": { "files": [{ "path": "~/.green-fruit/secrets", "mode": "deny" }] } }
   }
   ```

   Codex 要改用权限配置，实测能挡住，但它还是测试功能，不能和 `sandbox_mode` 一起用：

   ```toml
   default_permissions = "studio"
   [permissions.studio]
   extends = ":workspace"
   [permissions.studio.filesystem]
   "~/.green-fruit/secrets" = "deny"
   ```

3. 真的要隔开，就把 studio 放到另一台机器或另一个系统用户下。第一版不做。

## 还没验证的

- **Mac 上的一切**，见检查清单。
- 真的模型会不会主动用这个 Skill、会不会正确地提交“等你批准”。要用真的登录，会用掉一点额度。
- Claude Code 自动模式对 MCP 工具放不放行。
- 国内的下载速度。
- x64 Linux 上的运行；桌面应用和编辑器插件。
- PostgreSQL 换大版本（18 到 19）。没有 `pg_dump` 和 `pg_upgrade`，到时要另外下载，或者先留在 18。
- 几个月不更新之后，直接更新到最新版。

## 风险

按会不会让整个方案做不成排序：

1. **Mac 没有验证过。** 朋友多半用 Mac。真正能推翻方案的是两件事：MCP 在 Mac 上连不上 socket，或者系统拦下没有公证的程序。三样程序里都有开发者证书的签名，用 `curl` 下载的通常不会被拦；如果朋友用浏览器下载压缩包就可能被拦。**先跑清单。**
2. **数据库程序靠个人维护的第三方。** zonky 停更时换 theseus-rs，但要提高系统要求。应对：固定版本和校验值，自己存一份。只有本机 socket，安全更新没有那么急。
3. **主人以为钱和密钥是绝对安全的。** 实际只防误操作。安装时和“关于”里都要写明，并提醒少充值。
4. **两家的格式和规则变得很快。** Codex 0.176 刚改过 Skill 的显示方式，权限配置还是测试功能。应对：`try-agents.mjs` 这样的检查在每次发布前跑一遍，插件尽量薄。
5. **笔记本会合盖、关机。** 任务提交之后要有程序去取结果；Sand.ai 不承诺保留多久，关机几天可能丢掉已经付费的视频。应对：提交前写明，重新启动后马上去取，有任务没取回时 `gfs stop` 要提醒。
6. **在国内下载失败。** 应对：换镜像、断点续传、离线包。
7. **分发时漏了许可证。** 应对：FFmpeg 不打包，其余照清单由脚本生成。

## 来源

- [P1] [zonky embedded-postgres-binaries](https://github.com/zonkyio/embedded-postgres-binaries)，[Maven](https://repo1.maven.org/maven2/io/zonky/test/postgres/)
- [P2] [embedded-postgres](https://github.com/leinelissen/embedded-postgres)
- [P3] [theseus-rs/postgresql-binaries 18.7.0](https://github.com/theseus-rs/postgresql-binaries/releases/tag/18.7.0)
- [P4] [EDB 的程序包](https://www.enterprisedb.com/download-postgresql-binaries)
- [C1] [Claude Code：后台命令](https://code.claude.com/docs/en/interactive-mode)
- [C2] Claude Code：[沙盒](https://code.claude.com/docs/en/sandboxing)、[沙盒参考](https://code.claude.com/docs/en/sandbox-reference)、[设置](https://code.claude.com/docs/en/settings-reference)、[插件](https://code.claude.com/docs/en/plugins-reference)、[发布](https://code.claude.com/docs/en/plugins/publish)
- [X1] Codex：[Skill](https://learn.chatgpt.com/docs/build-skills)、[规则](https://learn.chatgpt.com/docs/agent-configuration/rules)、[权限](https://learn.chatgpt.com/docs/permissions)、[安全](https://learn.chatgpt.com/docs/agent-approvals-security)，源码 [`rust-v0.180.0`](https://github.com/openai/codex/tree/rust-v0.180.0) 的 `sandboxing/src/seatbelt.rs` 和 `network-proxy/README.md`
- [A1] [Agent Skills 规范](https://agentskills.io/specification)
- [F1] [BtbN/FFmpeg-Builds](https://github.com/BtbN/FFmpeg-Builds)，[martin-riedl.de](https://ffmpeg.martin-riedl.de/)
- [L1] [GPL 3](https://www.gnu.org/licenses/gpl-3.0.html) 第 6 条
- [L2] [LGPL 3](https://www.gnu.org/licenses/lgpl-3.0.html) 第 4 条
- [S1] [Jupyter Server：`use_redirect_file`](https://jupyter-server.readthedocs.io/en/latest/other/full-config.html)

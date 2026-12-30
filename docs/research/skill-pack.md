# 把 studio 做成 Skill 包：可行性小试

读取和实测日期都是 **2026-12-29**，代码以当天早些时候的 `main`（`9aa1f4f`）为准。只考虑 Mac（两种芯片）和 Linux。

没有调用任何模型，也没有花钱。需要真的会话时，用真的 `claude` 和 `codex` 接一个**假的模型服务**，它只回预先写好的步骤。脚本在分支 `prototype/skill-pack`，用完即弃，不合并。

- 不加标记：在这台 Linux arm64 机器上实测过。
- 【文档】：官方文档或源码写明，没有实测。
- 【没验证】：还不知道。

## 结论

**能做，没有发现做不成的地方。最大的未知是 Mac：我们一次都没有在 Mac 上跑过。** 请先在 Mac 上执行[那一条命令](#在-mac-上检查)，再正式动手。

1. **数据库不用 Docker。** 换成一份普通的 PostgreSQL 18.7 程序，只开 Unix socket，不开端口。studio 的代码不改就能跑，第一次启动 1.6 秒，以后 0.9 秒。现有的数据库和接口测试 519 条过了 518 条，剩下那条测的是清理 Docker 容器。
2. **agent 经 MCP 和 studio 说话，不靠命令行。** 两家的沙盒默认都连不上本机的 socket 和端口。MCP 服务由 agent 程序自己在沙盒外启动，不用改设置就能连，还能直接把图片交给模型。
3. **studio 也由 MCP 服务启动。** 会话结束后它还在，也有网络。在沙盒里用命令启动的，命令一结束就被杀掉。
4. **一个仓库、一份清单，两家都能装和更新。**
5. **私有的 Node 26 和其他程序都下载到 `~/.green-fruit`**，不动系统里的。Mac 上下载约 190 MB，占约 550 MB；装完断网能启动。
6. **登录和批准花钱用通行密钥，Mac 上就是按指纹。** 值得做。agent 能打开网页、能点按钮，但按不了指纹；一次性登录码做不到这一点。网址要从 `127.0.0.1` 换成 `localhost`。见[第 7 条](#7-安全)。
7. **能防误操作，防不住同一台机器上的恶意程序。** 不在沙盒里的 agent 和主人是同一个系统用户，读得到主人能读的一切。真正的上限是**供应商账户里只充输得起的钱**。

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
给 studio 设一个密码（至少 15 个字，平时用不到）：
正在打开浏览器，请按指纹。以后登录和批准花钱都按指纹。
好了。请新开一个会话，说“启动漫剧 studio”。
```

密码和指纹都在这时设好。这时没有 agent 参与，不会被它抢先。

脚本最后替用户执行两家各自的安装命令，用户也可以自己执行：

```sh
claude plugin marketplace add <所有者>/<发布仓库> && claude plugin install green-fruit@green-fruit
codex  plugin marketplace add <所有者>/<发布仓库> && codex  plugin add     green-fruit@green-fruit
```

### 用的时候

新开一个会话，说“启动漫剧 studio”，或者在 Claude Code 里输入 `/green-fruit:green-fruit-studio`、在 Codex 里输入 `$` 从列表里选。然后：

1. agent 调用 `studio_start`，studio 在后台启动，浏览器自动打开。没有登录时按一次指纹，之后保持 30 天。
2. Claude Code 的手动模式里，每个工具第一次用时问一次，选第 2 项以后不再问。Codex 没有问。
3. 要花真钱时，agent 只能提交“等你批准”。网页上出现橙色按钮，写着金额，主人**点了再按一次指纹**才提交。镜头多的时候，可以按一次指纹给一笔额度，例如“这一集最多再花 20 元”，额度以内不再问。

### 各部分怎么选

| 部分         | 选什么                                      | 为什么不选别的                                                                                       |
| ------------ | ------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| 数据库       | zonky 的 PostgreSQL 程序，直接从 Maven 下载 | npm 的 `embedded-postgres` 里是同一份，但 Mac 的包大 80%，而且它的启动代码会在 Node 退出时关掉数据库 |
| 通道         | MCP，里面走 Unix socket                     | 命令行在两家沙盒里都要另外放行；端口谁都能连，还要自己造一个密钥                                     |
| 登录和批准   | 通行密钥，没有指纹时退回密码                | 一次性登录码是自己造的秘密，也挡不住会操作浏览器的 agent                                             |
| 命令行 `gfs` | 留着，给人用：启动、停止、登录、备份、更新  | 不当作 agent 的日常通道，原因见[第 3 条](#3-agent-怎样和-studio-说话)                                |
| Node         | 下载一份私有的，核对校验和                  | 让用户自己装容易版本不对；打成单个文件省不下多少                                                     |
| FFmpeg       | 先用已有的，检查带不带 libx264；没有再下载  | 直接打进包里就要承担 GPL 的提供源码义务                                                              |
| 仓库         | 另建一个小的发布仓库                        | 现在的仓库是私有的，朋友读不到；装插件也不该把整个代码库拉下来                                       |

### 动手时要改的地方

- `postgresConfigFromEnv` 要求密码不为空。只开 socket 时由系统认人，不需要密码。
- 网址换成 `http://localhost:端口`，`127.0.0.1` 和 `[::1]` 两个地址**都要监听**，原因见[第 7 条](#7-安全)。端口第一次选好就记住，被占了再换，`APP_ORIGIN` 跟着变。
- 时区写死 UTC，排序规则写死 `C.UTF-8`，不跟着用户的系统走。
- 加“agent”这种身份：只能提交模拟任务和“等你批准”的请求，付费的接口一律拒绝。
- 启动时认出[过期的 `postmaster.pid`](#1-不用-docker-的数据库)。
- 更新前先停止，再把整个数据库目录复制一份。这份 PostgreSQL 里没有 `pg_dump`。

## 在 Mac 上检查

> 这是小试时的做法，没有在 Mac 上跑过。现在检查的是真的安装包，见[发布一版](../releasing.md#在真的-mac-上检查)。

主人在自己的 Mac 上执行：

```sh
tar xf gfs-mac-check.tar.gz && sh gfs-mac-check/check.sh
```

1. 它先写清楚要做什么、下载多少，按 `y` 开始。
2. 一两分钟后浏览器打开一个网页，在 Safari 和 Chrome 里各按两次指纹。之后不用管。
3. 做完把 `~/gfs-mac-result.txt` 这一个文件发回来。

下载约 270 MB；机器上没有合适的 Claude Code 或 Codex 时，各多约 150 MB。下载以外在我们的 Linux 机器上约 4 分钟。不用 `sudo`，不碰现有的登录、设置和正在运行的 studio，最后问要不要删干净。

**结果里先看三项**，都符合就可以动手：系统让不让运行下载的程序、Codex 和 Claude Code 能不能连上并启动 studio。最好 Apple 芯片和 Intel 各跑一遍。每一步检查什么，见[最后](#附mac-检查做了什么)。

## 逐条的证据

### 1. 不用 Docker 的数据库

**来源比较。** PostgreSQL 官方没有给 Mac 和 Linux 提供解开就能用的程序包，下面都是第三方编译的。

| 来源                              | Linux 最低 glibc | Mac 最低版本                 | 下载大小                  | 看法                                                                                                                              |
| --------------------------------- | ---------------- | ---------------------------- | ------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| zonky（Maven）[P1]                | 2.27             | 13.0，两种芯片合在一个文件里 | Linux 14–15 MB，Mac 71 MB | **选它。** 每个文件有校验值和签名（签名没有核对）                                                                                 |
| npm `embedded-postgres` 18.7 [P2] | 同上             | 同上                         | Linux 23 MB，Mac 128 MB   | 里面的 `postgres` 和 zonky 的逐字节相同                                                                                           |
| theseus-rs [P3]                   | **2.36**         | **15.0**                     | Linux 40 MB，Mac 89–92 MB | 来源最清楚：有构建证明、软件清单、各依赖的许可证，也带 `pg_dump`。但 Ubuntu 22.04、Amazon Linux 2023 和 macOS 14 都用不了。做备选 |
| EDB [P4]                          | 没有             | 没有打开看                   | Mac 460 MB                | 太大，Linux 的地址返回 403                                                                                                        |

- npm 的包靠安装脚本补符号链接，而现在的 npm 默认不执行安装脚本。这也是不用它的理由。
- 包里只有 `initdb`、`pg_ctl`、`postgres`。没有 `psql` 和 `pg_dump`。
- Linux 的包自带 OpenSSL 1.1.1 和 ICU 60，都已经停止维护。只开 socket 时不用 TLS，排序也不用 ICU，影响很小。

**只开 socket。** 行，`listen_addresses` 留空，socket 权限 `0700`。用 `peer`，由系统核对是不是同一个用户，不用密码。路径太长会启动失败：Linux 实测上限 107 个字符，Mac 约 103（没有实测）。放在 `~/.green-fruit/run/` 下，Mac 上约 50 个字符，够用。

**现有的测试。** 10 个迁移全部通过。

| 用什么跑                 | 数据库和接口的测试（519 条） | 后台进程的测试                                       |
| ------------------------ | ---------------------------- | ---------------------------------------------------- |
| 现在的 Docker            | 519 过                       | 231 条过 230。没过的那条是因为开发用的端口被别人占着 |
| 新的，只开 socket        | 515 过                       | 231 条过 230                                         |
| 新的，改用本机端口加密码 | **518 过**                   | 只重跑了没过的那个文件和强行结束的，14 条全过        |

后来在新的 `main`（`125dbe5`）上，去掉清理容器的那个文件，再加上媒体和模拟视频，556 条全过。

没过的都和数据库本身无关：一条清理 Docker 容器，其余几条要经过 TCP 转发，或者故意填错密码，改用端口之后就过了。

- **排序规则**：现在的 Docker 镜像是 Alpine，按字节排序。新的明确写 `C.UTF-8`，也按字节，不依赖用户系统装了什么语言包。照搬系统的 `en_US.UTF-8` 和上海时区再跑一遍，除了上面几条，只多了一条清理容器的失败。
- **锁**：后台进程的互斥锁、`kill -9` 后台进程的测试都过了。

**时间和占用**（机器很忙，负载 90 以上）：

|                                           | 用时                                     |
| ----------------------------------------- | ---------------------------------------- |
| 建库                                      | 0.7 秒                                   |
| 只有数据库，第一次、以后启动              | 0.14 秒、0.09 秒                         |
| 整套 studio，第一次、以后启动到网页能打开 | 1.6 秒、0.9 秒                           |
| 一边写一边 `kill -9` 主进程，再启动       | 0.16 秒，已经写成功的一条没丢，试了 3 次 |

数据库目录 45 MB，写入多时日志会再占一些。整套运行时占内存约 290 MB。

- **`kill -9` 之后能自己恢复**，但有一个例外要处理：电脑重启后，`postmaster.pid` 里的旧编号如果正好被主人的另一个程序占用，数据库会拒绝启动。实测能重现。启动脚本要先核对那个编号是不是我们的数据库。
- **用 root 运行**：`initdb` 和 `postgres` 都直接拒绝。安装脚本遇到 root 就说明原因并停下，不替人建系统用户。
- **系统要求**：最高的是 Node、libvips 和 FFmpeg，都要 glibc 2.28。PostgreSQL 在 Amazon Linux 2023、Ubuntu 24.04 和 26.04 上试过，Alpine 不行。
- 没有在 x64 的 Linux 上运行，只看过文件：要求和 arm64 相同。

### 2. 启动的方式

| 在哪里启动                              | 结束后还在吗                             | 有网络吗 |
| --------------------------------------- | ---------------------------------------- | -------- |
| Codex 沙盒里的命令                      | 命令一结束就被杀                         | 没有     |
| Codex 沙盒外的命令                      | 会话结束后还在                           | 有       |
| Claude Code，沙盒关着（默认），脱离终端 | 退出后还在，放前台、后台命令里启动都一样 | 有       |
| Claude Code，沙盒开着                   | 命令一结束就被杀                         | 没有     |
| **MCP 服务启动，两家的沙盒都开着**      | **还在**                                 | **有**   |

- Claude Code 的文档说，后台任务里用 `setsid` 脱离出去的进程，退出时也会一起停掉 [C1]。我们实测没有停。不要依赖这一点，用 MCP 启动。
- Mac 上没有 `setsid` 命令，要由 Node 的 `detached: true` 来做。
- Mac 上 Codex 用系统自带的沙盒，不像 Linux 那样隔离进程【从源码推断】，所以沙盒里启动的后台进程可能活着却没有网络，提交之后会一直失败。这是最容易误判的情况，所以启动时要自己试一下能不能连供应商，连不上就明说。

### 3. agent 怎样和 studio 说话

**默认的沙盒里，Unix socket 和端口都连不上。** 两者没有差别：

|                              | Unix socket | 本机端口 | 公网 | 能写哪里                 |
| ---------------------------- | ----------- | -------- | ---- | ------------------------ |
| Codex 只读                   | ✗           | ✗        | ✗    | 哪里都不行               |
| Codex 可写工作区（默认）     | ✗           | ✗        | ✗    | 工作区和 `/tmp`          |
| Claude Code 沙盒关着（默认） | ✓           | ✓        | ✓    | 主人能写的地方           |
| Claude Code 沙盒开着         | ✗           | ✗        | 先问 | 工作区和它自己的临时目录 |
| **MCP，两家沙盒都开着**      | **✓**       | ✓        | ✓    | 不受沙盒限制             |

**所以选 MCP，里面走 Unix socket。** socket 只有本用户能连，不用自己造密钥。写在插件里的 `.mcp.json`，两家用同一份：

```json
{
  "mcpServers": {
    "studio": { "command": "sh", "args": ["-c", "exec \"$HOME/.green-fruit/bin/gfs\" mcp"] }
  }
}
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

|             | Mac                                                          | Linux                                         |
| ----------- | ------------------------------------------------------------ | --------------------------------------------- |
| Codex       | `[permissions.名字.network.unix_sockets]` 里写上路径【源码】 | 不支持。只有把整个网络打开才连得上            |
| Claude Code | `sandbox.network.allowUnixSockets`【文档】[C2]               | 不支持。只能用 `allowAllUnixSockets` 放行全部 |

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

|               | Claude Code 2.1.358（公开版）                                  | Codex 0.180.0                            |
| ------------- | -------------------------------------------------------------- | ---------------------------------------- |
| 从 Git 仓库装 | `claude plugin marketplace add`，再 `install`                  | `codex plugin marketplace add`，再 `add` |
| 更新          | `claude plugin update green-fruit@green-fruit`，默认不自动更新 | `codex plugin marketplace upgrade`       |
| 从压缩包装    | `claude --plugin-dir 包.zip`【文档】                           | 解开后当本地目录添加，目录实测过         |
| 装到哪里      | 自己的缓存目录，路径里带版本号                                 | 同左                                     |

安装、认出 Skill、从 0.0.1 更新到 0.0.2，都用真的 Git 仓库实测过。要注意：

- **`SKILL.md` 只用两家都认的字段**：`name`、`description`、`license`、`compatibility`、`metadata`、`allowed-tools` [A1]。
- **Codex 从 0.176 起，默认只把 Skill 的名字给模型看，不给说明**【文档，实测一致】[X1]。所以名字要能看出用途，用户第一次最好自己点名。
- **版本号要改，更新才生效。** 路径里带版本号，所以规则和设置里只写 `~/.green-fruit` 下的固定路径。
- 插件更新和程序更新是两回事。插件只管说明和 `.mcp.json`；程序由 `gfs update` 更新：停止、复制数据库、换程序、迁移、启动，失败就换回去。
- 装好插件后要新开会话，MCP 才会出现。交互式的 Codex 会在后台留一个守护进程，更新之后也要重开。

### 5. 装起来要多少东西

|                                    | Mac Apple 芯片 | Mac Intel     | Linux arm64   | Linux x64     |
| ---------------------------------- | -------------- | ------------- | ------------- | ------------- |
| Node（只留 `bin/node`，约 145 MB） | 31 MB          | 33 MB         | 34 MB         | 35 MB         |
| PostgreSQL                         | 71 MB          | 71 MB         | 14 MB         | 15 MB         |
| FFmpeg 和 ffprobe                  | 57 MB          | 68 MB         | 55 MB         | 65 MB         |
| studio 和依赖（解开 130 MB）       | 约 26 MB       | 约 26 MB      | 26 MB         | 约 26 MB      |
| **下载合计**                       | **约 185 MB**  | **约 198 MB** | **约 129 MB** | **约 141 MB** |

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

  | 下载                    | 可能慢吗             | 国内镜像                                                                |
  | ----------------------- | -------------------- | ----------------------------------------------------------------------- |
  | studio、Linux 的 FFmpeg | **会，在 GitHub 上** | 没有，要自己放一份                                                      |
  | PostgreSQL              | 可能                 | 阿里云和华为云的 Maven 镜像都有，内容一致。npmmirror 上没有 Mac 的 18.7 |
  | Node                    | 可能                 | npmmirror 有，内容一致                                                  |
  | Mac 的 FFmpeg           | 可能，服务器在国外   | npmmirror 只有另一家的 6.1 版，能用 Homebrew 的更省事                   |

  PostgreSQL 和 Node 的四种系统都下载下来核对过校验值，已经写进 `tools.json`。安装脚本按顺序试几个地址，**不管从哪里下载，都核对写在脚本里的校验值**。也要支持从一个现成的压缩包离线安装。

### 6. 许可证

这是工程上的整理，不是法律意见。关键的差别是**谁在分发**：安装脚本让用户从官方地址下载时，我们只要写明用了什么、从哪里来；把文件放进我们自己的包或者自己的下载地址，就要承担下面“自己打包”那一列。

| 东西                        | 许可证                                                         | 脚本从官方下载   | 自己打包                                                                                                                              |
| --------------------------- | -------------------------------------------------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| FFmpeg（带 libx264）        | GPL 3，两家的编译选项都带 `--enable-gpl --enable-version3`     | 写明来源和许可证 | 附许可证全文，并在下载处旁边提供**对应的完整源码**，包括 x264 等依赖和编译脚本 [L1]。**不要打包**                                     |
| libvips 等（在 `sharp` 里） | LGPL 3                                                         | —                | **一定会打包。** 写明用到了它，附 LGPL 和 GPL 全文，保留成可以替换的独立文件 [L2]，并写明源码在哪里。npm 包里只有清单，没有许可证原文 |
| PostgreSQL                  | PostgreSQL 许可证                                              | 写明来源         | 附版权声明。zonky 的包里**没有**，要自己补，连同 OpenSSL、ICU、libxml2 等                                                             |
| Node                        | MIT，另含很多第三方                                            | 写明来源         | 附它自带的 `LICENSE`                                                                                                                  |
| 运行依赖，138 个包          | MIT 87，Apache 2.0 30，ISC 8，BlueOak 6，BSD 4，LGPL 1，其他 2 | —                | 附每个包的许可证，Apache 的还要保留 `NOTICE`。有 10 个包里没有原文，要手工补                                                          |
| 界面里的依赖                | 主要是 MIT 和 ISC                                              | —                | 构建时已经写进 `licenses/scripts.txt`                                                                                                 |
| Inter、Noto Sans SC         | OFL 1.1                                                        | —                | 已经带了许可证全文，不能单独卖字体                                                                                                    |
| 示例插画                    | 自己画的                                                       | —                | 没有要求                                                                                                                              |

- 我们的程序是另起一个进程调用 FFmpeg，没有链接它，通常不会因此变成 GPL。
- **studio 自己还没有写许可证。** 没有写就是保留全部权利，朋友在法律上连使用都没有写明。发布前请主人决定，至少写一句“可以自己使用，不能再分发”。
- 发布包里有一份 `THIRD_PARTY_LICENSES`，由 `packaging/licenses.ts` 生成，网页的“关于”里能打开。没有原文的 10 个包、libvips 里的 28 个库、PostgreSQL 带着的库，原文都从各自的源码里找来，放在 `packaging/licenses`；多了没有找过的，打包会停下。
- 还没有逐个列出的：librsvg 里编进去的 Rust 库，只写明名单在它的 `Cargo.lock`。

### 7. 安全

先查了通用的安全规则。和这里有关的三条：只监听本机；数据库不能为了省事关掉认证；不要自己造认证，要用目标环境里现成的办法。

**已经符合的**：网页只监听 `127.0.0.1`，数据库没有端口，由系统的 `peer` 认人，agent 的 socket 只有本用户能连。

#### 登录和批准：用通行密钥

**建议做。** 要解决的是两件事，一次性登录码只解决前一件：

1. 不想记密码，又不要自己造认证。通行密钥（WebAuthn）是现成的标准，浏览器和系统都带着。
2. **agent 会操作浏览器。** Claude in Chrome 直接用主人已经登录的浏览器【文档】[C3]，所以“在网页上点了批准”不等于主人点的。批准时再按一次指纹，由服务器核对签名，agent 就代替不了。

|                            | 一次性登录码               | 通行密钥                                                                                       |
| -------------------------- | -------------------------- | ---------------------------------------------------------------------------------------------- |
| 免去记密码                 | 行                         | 行                                                                                             |
| agent 用主人的浏览器点批准 | **挡不住**                 | 挡得住                                                                                         |
| 自己造的秘密               | 有                         | 没有                                                                                           |
| 要做的                     | 一个接口，一个临时网页文件 | 一张表，登记、登录、批准三组接口，设置页里管理密钥，网址换成 `localhost`，端到端测试用虚拟指纹 |
| 新的依赖                   | 没有                       | `@simplewebauthn/server` 和 `/browser`，MIT                                                    |

多出来的事不少，但都是常规的，没有难点。小试的服务器部分约 200 行。

**怎样做：**

- **第一次**：在终端里安装时设好密码，用密码登录后登记指纹。这样连“登记码”都不用造，也不会被 agent 抢先。以后再加一把，要先用已有的指纹确认。
- **登录**：按指纹，保持 30 天。登录之后只能看和改内容。
- **这些事要再按一次指纹**：批准花真钱、给额度、改预算上限、改供应商的密钥和地址、把“状态不明”的任务算作没有扣费、加成员、加或删指纹。
- **指纹只对这一次、这一项有效。** 把请求编号、金额和报价的指纹写进验证题，用过就作废。
- 服务器要求“核对过本人”（`requireUserVerification`），只碰一下安全密钥不算。

**实测**，用 Chromium 161 的虚拟指纹，18 项都符合预期：

| 试什么                                            | 结果                                                             |
| ------------------------------------------------- | ---------------------------------------------------------------- |
| 在 `http://localhost:端口` 登记，换一个端口再批准 | 行。通行密钥只认 `localhost`，不管端口                           |
| 用 `http://127.0.0.1:端口`                        | **不行**，浏览器直接拒绝。Firefox 162 也一样                     |
| 转发之后两边端口不同（用转发程序代替 SSH）        | 服务器没有列出这个端口时拒绝，列出之后行。两边用同一个端口最省事 |
| agent 在主人登录着的浏览器里点批准，没有人按      | 等到超时，没有批准                                               |
| agent 用自己的浏览器，自己造一个虚拟指纹          | 没有登记过，签不了；想登记新的，也被拒绝                         |
| 把签名用到另一个请求，或者再用一次                | 拒绝                                                             |
| 改网页，跳过核对本人                              | 服务器拒绝                                                       |
| 同一台电脑上别的本机网页来骗签名                  | 能骗到签名，但来源里的端口不对，服务器拒绝                       |
| 现在的 studio 只把 `APP_ORIGIN` 换成 `localhost`  | 能用，旧网址的写操作会被拒绝并说明新网址                         |

- **两个地址都要监听。** `localhost` 有 `127.0.0.1` 和 `[::1]` 两个地址。只监听前一个时，别的程序可以占住 `[::1]` 的同一个端口，实测 Chromium 会连到它，网址看起来完全一样，骗到的签名服务器也会认。
- **每道验证题要分开记。** 小试里一开始只记最新的一道，结果别的网页一打开，主人的就作废了。
- `gfs.localhost` 这样的网址，在 Linux 的 Chromium 和 Firefox 上能打开。浏览器的 cookie 不分端口，用 `localhost` 时别的本机网页服务也会收到登录用的 cookie；用这样的网址就能分开。等 Mac 上 Safari 的结果再定。

**各种浏览器**【文档】[W1][W2][W3]，没有在 Mac 上试过，检查里有 Safari 和 Chrome：

|               | 能不能按指纹                                               | 存在哪里，换电脑或清数据之后                                                                      |
| ------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Mac Safari    | 能，macOS 13 起。14.3 以前要在点击之后马上调用             | Apple 密码，跟着 iCloud 走。要打开 iCloud 钥匙串，公司管理的电脑可能不让开                        |
| Mac Chrome    | 能                                                         | 可以存 Apple 密码或 Google 密码管理工具，都会同步。只存在 Chrome 里的，清除浏览数据时可能一起删掉 |
| Mac Firefox   | 能，122 起                                                 | Apple 密码                                                                                        |
| Linux Chrome  | 没有指纹。用 Google 密码管理工具的 PIN、手机扫码或安全密钥 | 前一种会同步                                                                                      |
| Linux Firefox | 只能用安全密钥。小试里网址能通过，但没有设备，没有登记成功 | 在安全密钥里                                                                                      |

经 SSH 用另一台机器上的 studio 时，指纹在主人眼前的这台电脑上按，不受影响。

**退路：**

- **没有指纹**：没有登记过的人，批准时再输一次密码。这比指纹弱：在 agent 控制的浏览器里输入密码，它可能看得到。设置页要写明。
- **登记过的人，密码只能登录，不能批准花钱**，否则指纹就白设了。
- **指纹丢了**（换电脑、清数据）：用密码登录后重新登记，并清空供应商密钥，要重新填。这样就算别人拿到密码，也花不了钱。
- **密码也忘了**：在自己的终端里执行 `gfs reset-login`，同样清空供应商密钥。

**挡不住的：**

- 系统弹出的指纹框只写着 `localhost`，不写金额。agent 可以先点批准，主人没看清就按了。网页要用大字写金额和内容；按指纹之前先停一下。
- 1Password 之类的浏览器插件也能存通行密钥，解锁之后可能不用再按指纹【没验证】。登记时认出这几种，提醒主人换成系统自带的。
- 同一个系统用户下的程序能直接改数据库，见下面。

**agent 的通道**，由服务端判断，不靠提示词：

| 要做到           | 怎么做                                                                                                                                                 |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 能提交           | 从 socket 进来的一律是“agent”身份，只列出允许的操作，没列出的都拒绝                                                                                    |
| 不能替人批准花钱 | agent 只能建“等你批准”的请求，里面记下报价的指纹。付费提交只接受网页上按过指纹的主人，并且照现在的办法重新核对报价。主人给过额度的，在额度以内可以提交 |
| 读不到供应商密钥 | agent 的接口里没有任何和密钥有关的操作；现在的接口也只返回末 4 位                                                                                      |

**哪些只能防误操作。** 主密钥、数据库和 agent 都属于同一个系统用户：

- 两家的沙盒默认**都读得到** `~/.green-fruit` 里的主密钥，实测过。有主密钥，又能读数据库，就能解出供应商密钥。
- 不在沙盒里的 agent 可以直接连数据库改内容，或者伪造登录和批准，绕过指纹。
- 同一台机器上的恶意程序也一样，放进系统钥匙串也只是多一道坎。

所以要写明白：**这套办法防的是 agent 误解了意思，和它顺手在网页上点了批准；不防它在沙盒外存心绕过，也不防恶意程序。** 能做的补救，按有用的程度排：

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

- **Mac 上的一切**，等检查的结果，包括真的指纹。
- 真的模型会不会主动用这个 Skill、会不会正确地提交“等你批准”。要用真的登录，会用掉一点额度。
- Claude Code 自动模式对 MCP 工具放不放行。
- 国内的下载速度。
- x64 Linux 上的运行；桌面应用和编辑器插件。
- PostgreSQL 换大版本（18 到 19）。没有 `pg_dump` 和 `pg_upgrade`，到时要另外下载，或者先留在 18。
- 几个月不更新之后，直接更新到最新版。

## 风险

按会不会让整个方案做不成排序：

1. **Mac 没有验证过。** 朋友多半用 Mac。真正能推翻方案的是两件事：MCP 在 Mac 上连不上 socket，或者系统拦下没有公证的程序。三样程序里都有开发者证书的签名，用 `curl` 下载的通常不会被拦；如果朋友用浏览器下载压缩包就可能被拦。**先跑检查。**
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
- [C3] [Claude in Chrome](https://code.claude.com/docs/en/chrome)：“shares your browser's login state”
- [X1] Codex：[Skill](https://learn.chatgpt.com/docs/build-skills)、[规则](https://learn.chatgpt.com/docs/agent-configuration/rules)、[权限](https://learn.chatgpt.com/docs/permissions)、[安全](https://learn.chatgpt.com/docs/agent-approvals-security)，源码 [`rust-v0.180.0`](https://github.com/openai/codex/tree/rust-v0.180.0) 的 `sandboxing/src/seatbelt.rs` 和 `network-proxy/README.md`
- [A1] [Agent Skills 规范](https://agentskills.io/specification)
- [F1] [BtbN/FFmpeg-Builds](https://github.com/BtbN/FFmpeg-Builds)，[martin-riedl.de](https://ffmpeg.martin-riedl.de/)
- [L1] [GPL 3](https://www.gnu.org/licenses/gpl-3.0.html) 第 6 条
- [L2] [LGPL 3](https://www.gnu.org/licenses/lgpl-3.0.html) 第 4 条
- [W1] [WebAuthn 规范](https://www.w3.org/TR/webauthn-3/)：`http://localhost:8000` 是合法的来源
- [W2] [各系统和浏览器的支持情况](https://passkeys.dev/device-support/)，[SimpleWebAuthn：浏览器的差别](https://simplewebauthn.dev/docs/advanced/browser-quirks)
- [W3] [Chrome：通行密钥存在哪里](https://support.google.com/chrome/answer/13168025)

## 附：Mac 检查做了什么

脚本在分支 `prototype/skill-pack` 的 `prototype/mac-check/`。每一步上次符合的就不再做，不符合的写明意味着什么，然后接着做后面的。

| 步骤                            | 检查什么                                                                | 不符合意味着什么                     |
| ------------------------------- | ----------------------------------------------------------------------- | ------------------------------------ |
| 按指纹，Safari 和 Chrome 各一次 | 登记一次，换一个端口批准一次                                            | 这个浏览器要退回密码，别的不受影响   |
| 下载程序                        | PostgreSQL、FFmpeg，对照写死的校验值                                    | 多半是网络问题                       |
| 系统让不让运行                  | 四个程序都能执行，没有被系统拦下                                        | **大问题**：要换来源或者自己签名     |
| 准备 studio                     | 按 `package-lock.json` 装依赖，构建网页                                 | 要看报错                             |
| 数据库                          | 只开 socket，没有端口；一边写一边强行结束，再启动不丢                   | **大问题**：数据库的方案要改         |
| 启动真的 studio                 | 网页能打开，只监听本机，能正常停止                                      | 要看日志                             |
| studio 自己的测试               | 数据库、媒体、接口和模拟视频，556 条                                    | 多半是个别地方要照顾 Mac             |
| Codex、Claude Code              | 用假的模型服务，经 MCP 连上、看图片、启动后台进程；顺便试沙盒里能连什么 | **大问题**：连接或启动的方式要重新想 |

- 先用机器上装好的 Claude Code 和 Codex，在临时的家目录里跑。公司内部的版本、太旧的和没有装的，换成临时下载的公开版。
- Codex 的 `sock` 那一行：Mac 上应该只有 Unix socket 是 ✓，Linux 上全是 ✗。
- 关终端、合盖子、重启写成最后可选的三行。
- 我们在 Linux 上验证过的：用假的 `uname`、`sw_vers` 走过每条分支；用虚拟指纹从零跑通，10 项都符合；Ctrl+C 和关掉终端之后没有留下程序；下载中断、校验值不对、接着上次做都对。`check.sh` 通过了 `shellcheck`，在 bash 3.2（和 Mac 的 `sh` 同一个版本）、dash 和 BusyBox 上都能运行；压缩包用 BSD 的 `tar` 解得开。
- 没有验证的：Mac 自带的 `shasum`、`ps`、`lsof`、`open`、`caffeinate`，只核对过用到的参数。

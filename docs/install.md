# 安装和使用 studio

给第一次用命令行的人看。要做的事不多：打开“终端”，照着下面的命令一条一条复制进去，按回车。每一条都写了会看到什么。

- 支持 Mac（macOS 13.5 以上，Apple 芯片和 Intel 都行）和 Linux（例如 Ubuntu 20.04 以上）。Mac 上还没有实际试过。
- 不需要 Docker，不需要管理员密码。**不要加 `sudo`。**
- 全部放在一个目录里：`~/.green-fruit`（`~` 是你自己的家目录）。不改终端的设置，也不动电脑里原有的程序。

## 安装

你会拿到两个文件，放在同一个目录里：`install.sh`，和名字像 `green-fruit-studio-2026.12.29-0347-deb8f18-linux-arm64.tar.xz` 的压缩包。它们是一对，不能和别的版本混着用。

1. 在终端里进入放这两个文件的目录，例如放在“下载”里：

   ```sh
   cd ~/Downloads
   ```

2. 开始安装：

   ```sh
   sh install.sh
   ```

   它先写明要装到哪里、下载什么、占多少地方，然后问“开始装吗？”。输入 `y` 再按回车才会动手，按别的就什么都不改：

   ```text
   要把 studio 装到 /home/xiaoming/.green-fruit
   不用管理员权限，不改终端的设置，不动系统里的 Node、数据库和 FFmpeg。
   许可是 PolyForm Strict 1.0.0：个人和其他非商业用途可以使用，不能商用，不能再分发。……

     studio               用 ./green-fruit-studio-….tar.xz
     Node 26.15.1         下载 32 MB    来自 nodejs.org
     PostgreSQL 18.7      下载 14 MB    来自 Maven 中央仓库
     FFmpeg               用机器上已有的 /usr/bin/ffmpeg
     Node 和 PostgreSQL 连不上或者太慢时，自动换国内的镜像下载（npmmirror、阿里云、华为云），内容照样核对。

   一共下载 46 MB，装好之后占 402 MB。你的作品以后也放在这个目录里。
   开始装吗？[y/N]
   ```

3. 最后请你设一个登录网页用的用户名和密码。密码至少 15 个字符，输入时屏幕上不显示，是正常的；要输入两遍。

看到“装好了”就行了。

### 中途断了

再执行一次 `sh install.sh`。已经下载好的不会重新下载，会接着装。设密码时想停下，按 Ctrl+C；直接关掉窗口也没关系。

### 下载太慢，或者连不上

Node 和 PostgreSQL 会自己换国内的镜像：官方的网站连不上、说太忙，或者一分钟里平均每秒不到 20 KB，就换下一个，已经下载的接着用。FFmpeg 没有合适的镜像，机器上先装好 FFmpeg 就不用下载它。

都不行时，可以在别的电脑上下载。先列出要哪几个文件：

```sh
sh install.sh --urls
```

在别的电脑上用浏览器打开这几个地址，下载好，拷过来放进一个目录，例如 `~/Downloads/files`，再执行：

```sh
sh install.sh --files ~/Downloads/files
```

文件的内容会照样核对，不对的不会用。机器上已经有 FFmpeg 时，那几个 FFmpeg 的不用下载。

### 装在别的地方

先执行这一条，再安装。目录不要太深，写完整的路径：

```sh
export GREEN_FRUIT_HOME="$HOME/gf"
```

## 每天怎么用

下面都用 `~/.green-fruit/bin/gfs` 这个命令。嫌长，可以先执行一次 `alias gfs=~/.green-fruit/bin/gfs`，在这个窗口里就能只写 `gfs`。提示里写的 `gfs` 也是指它。

### 启动

```sh
~/.green-fruit/bin/gfs start
```

几秒之后会写出网址，一般是 `http://127.0.0.1:4100`，用浏览器打开，登录。登录一次保持 30 天。

- 关掉终端、断开 SSH，它都继续运行。电脑重启之后要再启动一次。
- 已经在运行时再执行也没关系，只是再告诉你一次网址。
- 4100 被别的程序占着时，会自动换一个，写在输出里，以后一直用新的。想自己定：`gfs start --port 4200`，要先停下。

**studio 装在另一台机器上，你是用 SSH 登录过去的**：网页只有那台机器自己能打开，所以要转发。`start` 会写出一条 `ssh -N -L …` 开头的命令。在**你自己的电脑**上另开一个终端，执行它，窗口留着不要关，再用自己电脑的浏览器打开网址。那条命令执行后没有任何输出，是正常的。

### 停止

```sh
~/.green-fruit/bin/gfs stop
```

看到“已经停好了”才是真的停了。如果正好有一份要花钱的请求在等供应商回答，它会等到结果记下来再停，免得漏记已经花掉的钱，这时会每隔几秒写一次在等什么。**不要强行结束它。**可以关掉窗口，它会自己停好。

### 看状态

```sh
~/.green-fruit/bin/gfs status
```

写明有没有在运行、网址、磁盘还剩多少。如果自己停下了，会写是哪一部分、为什么。

### 看日志

```sh
~/.green-fruit/bin/gfs logs
```

出了问题、要请人帮忙时，把这些内容发给他。里面没有密码和密钥，但可能有作品的编号。一直看新的加 `-f`，按 Ctrl+C 结束；只看一部分时写上名字：`gfs`、`database`、`api`、`worker`。

### 忘了密码

```sh
~/.green-fruit/bin/gfs password
```

输入两遍新密码。原来登录着的网页都要重新登录。有几个账号时，在后面写上用户名。

## 接上 Claude Code 或 Codex

要用新一点的 studio：执行 `gfs help`，里面有 `mcp` 这一行的才行。没有的，先照[更新](#更新)做。

装好 studio 之后，可以在 Claude Code 或 Codex 里说着话做漫剧：它读剧本、拆镜头、写角色和地点、改镜头、看候选，你在网页上看，网页马上跟着变。拆剧本不用另外设置语言模型，用的是它自己的额度。

1. 在装了 studio 的这台电脑上，用哪一家就执行哪两条。

   Claude Code：

   ```sh
   claude plugin marketplace add xiehust/green-fruit-studio
   claude plugin install green-fruit@green-fruit
   ```

   Codex：

   ```sh
   codex plugin marketplace add xiehust/green-fruit-studio
   codex plugin add green-fruit@green-fruit
   ```

2. **新开一个对话**，说“启动漫剧 studio”。Codex 里第一次最好写上名字：“用 green-fruit-studio 启动漫剧 studio”。
3. 照它说的打开网页，登录，放在旁边。然后把剧本发给它，说“拆成镜头”。

网页右边会多出一栏“agent 在做什么”：做了哪一步，因为你说的哪句话，不花钱的能改回去。最上面有“让它停下”，点了之后它只能看，等你放开。

**花真钱的它做不了**，会告诉你价格，请你自己在网页上点。密钥、预算上限、成员也只能在网页上改。确认剧本、定稿、选用，要你在对话里说可以，它才做。

### 不想每次都问

两家在用 studio 的工具之前都会问你。可以在问的时候选以后都允许，一个工具只问一次；也可以一次全部允许：

- Claude Code：在 `~/.claude/settings.json` 里加上

  ```json
  { "permissions": { "allow": ["mcp__plugin_green-fruit_studio__*"] } }
  ```

- Codex：在 `~/.codex/config.toml` 的最后加上

  ```toml
  [plugins."green-fruit@green-fruit".mcp_servers.studio]
  default_tools_approval_mode = "approve"
  ```

允许之后，它改作品里的内容就不再先问你，但是照样花不了真钱，做过的都列在右边那一栏。

### 要知道的

- 它写的“你说的哪句话”是它自己填的，看着不对就点“改回去”，再告诉它。
- 给它能操作浏览器的工具时，不要让它碰已经登录的 studio 网页：在网页上，它点的和你点的分不出来。
- 装在别的目录的，要让它找得到：把 `export GREEN_FRUIT_HOME="$HOME/gf"` 写进 `~/.zshrc` 或 `~/.bashrc`，再从新的终端打开 Claude Code 或 Codex。
- 更新 studio 之后，也更新一下插件，再新开一个对话。Claude Code：`claude plugin marketplace update green-fruit`，再 `claude plugin update green-fruit@green-fruit`；Codex：`codex plugin marketplace upgrade`。
- 它说 studio 版本太旧：照[更新](#更新)做，再新开一个对话。
- 它说没有 studio 的工具：先看 `~/.green-fruit/bin/gfs status` 能不能执行。能执行的，在 Claude Code 里输入 `/mcp` 看原因。
- 不想用了，用哪一家就执行哪两条，作品不受影响。删掉 `~/.green-fruit` 之前也要先做，不然每次开对话都会去连：

  ```sh
  claude plugin uninstall green-fruit@green-fruit
  claude plugin marketplace remove green-fruit
  ```

  ```sh
  codex plugin remove green-fruit@green-fruit
  codex plugin marketplace remove green-fruit
  ```

## 备份

```sh
~/.green-fruit/bin/gfs backup
```

把作品、图片、视频、设置和密钥完整地复制一份，每个文件都核对过才说“备份好了”，并写出放在哪个目录。中途要停下几秒到几分钟，看有多少视频，做完会自己再启动。

- 放在 `~/.green-fruit/backups` 里。想放到移动硬盘之类的别处，写上目录：`gfs backup /media/disk`。
- **同一块硬盘坏了，备份也没了**，所以最好再复制一份到别的硬盘。
- **里面有你保存的密钥，不要发给别人，也不要放进公开的网盘。**
- 自己做的备份永远不会自动删，不要的自己删掉整个目录。

## 恢复备份

先看有哪些备份：

```sh
~/.green-fruit/bin/gfs restore
```

会列出每一份是什么时候的、有几部作品、在哪个目录。选一份，把目录写在后面：

```sh
~/.green-fruit/bin/gfs restore ~/.green-fruit/backups/studio-20261229-153000
```

它先核对备份，写明会怎么样，再问“要恢复吗？”，输入 `y` 才动手。要知道的几件事：

- **备份之后做的内容、花的钱，恢复之后都看不到了**，钱不会退。它会列出备份之后提交过几个要花真钱的任务、一共多少钱。
- 现在的数据不会删，挪到 `~/.green-fruit/data-before-restore-…`。**恢复错了能反悔**：`gfs restore` 也会列出它，把它的目录写在后面，就换回来。确定不用了再自己删，里面也有密钥。
- 用户名和密码也回到备份时的。
- **备份里还在排队的真实任务不会自动再交**，因为备份之后可能已经交过、扣过费了。它们会变成“状态不明”：先到供应商的控制台看有没有这个任务，再到“生成记录”里处理。有就填上编号，把结果接回来；没有就确认没有提交，释放预算，要的话重新生成。排队的拆剧本和整理提示词变成“没有成功”，可以重新来一次。交给自己部署的机器的不收钱，不用核对，结束它再生成一次就行。
- 已经交给供应商、有编号的，照常接着等结果。
- 旧版本做的备份会自动升级。比现在的程序新的恢复不了，要先更新 studio。
- 只恢复自己做的备份，不要恢复别人给的，里面的数据库设置可以让电脑执行别的程序。
- 只能恢复到同一种系统上，例如 Mac 上做的不能恢复到 Linux。

恢复的那一份启动不了时，会自动换回原来的。

## 更新

拿到新的 `install.sh` 和压缩包之后，和第一次安装一样，进入放它们的目录：

```sh
sh install.sh
```

它看到已经装过，就会更新：核对安装包，停下，自动做一份备份，换成新的，检查网页能不能打开，再启动。一般一两分钟，中途不要关电脑。

- **哪一步不成，都会自动换回原来的程序和数据**，再启动，并写明原因。
- 中途断电或者被强行关掉也没关系：下次 `gfs start` 时会接着做完，或者换回来。
- 新的一版已经用起来之后，不会再自动换回去。想换回更新之前，自己恢复那份备份。
- 自动做的备份留最近 3 份，在 `gfs restore` 里能看到。它们和现在的数据共用图片和视频的文件，只防更新出错，**不防硬盘坏**：要防硬盘坏，自己执行 `gfs backup`，再复制到别的硬盘。

## 从 Docker 版搬过来

给原来从代码启动（`npm start`）、只有数据库放在 Docker 里的人。作品、图片、视频、花费、账号和密钥都会搬过来。整套都在 Docker 里运行的（`docker compose up`）搬不了，图片在 Docker 的数据卷里。

1. 先停下旧的：到启动它的窗口按 Ctrl+C，等它退出。**数据库的容器不要停**，要从那里读。
2. 旧的里面不能有还没做完的真实任务。有的话会写明几个，要先启动旧的，等它们做完或者取消。
3. 安装时写上旧的代码目录，就是原来执行 `npm start` 的那个：

   ```sh
   sh install.sh --from-docker ~/green-fruit-studio
   ```

   已经装好新的、还没有作品的，用 `gfs import ~/green-fruit-studio`。

最后会写搬过来了几部作品、多少个文件，并自动启动。每张表的条数和内容、每个文件都和旧的核对过。用原来的用户名和密码登录。

- 旧的里面本来就少了图片或视频的，会停下来写明少了哪个。确定找不回来，在后面加上 `--ignore-missing` 再执行一次，别的照样搬。
- 旧的 `.env` 里 `AWS_` 开头的设置不会搬过来，会提醒你写进 `~/.green-fruit/data/options.env`。只有用这台机器的 AWS 身份连接模型的才需要。
- **旧的只读，一点也不改**：容器、数据、代码目录都还在。搬到一半失败，新的会收拾干净，可以再来一次。
- 旧的停在以前的版本也可以，会自动升级。
- **搬好之后只用新的，不要再启动旧的**，不然两边会各改各的。用一阵子确定没问题了，再自己处理旧的。

## 出错怎么办

| 看到什么                       | 怎么办                                                                                  |
| ------------------------------ | --------------------------------------------------------------------------------------- |
| 请不要用 root 或 sudo 执行     | 去掉前面的 `sudo`；用 root 登录的，换成平时用的账号                                     |
| 校验值不对                     | 文件没有下载完整，或者两个文件不是一对。两个都重新下载                                  |
| 安装目录的路径太长             | 照“装在别的地方”换一个短的                                                              |
| 这台机器上缺 xz、libatomic 等  | 是系统自己的东西，要管理员来装。执行它写出来的那一条，再安装。Mac 不会遇到              |
| 另一个窗口正在安装             | 等那个窗口装完；窗口已经关了的，过一会儿再执行一次                                      |
| 找不到 FFmpeg，后台任务起不来  | 原来用的是电脑里的 FFmpeg，后来被卸载了。先 `gfs setup`，它会重新找，没有就问你下不下载 |
| 磁盘快满了、磁盘满了           | 删掉一些别的文件，再 `gfs start`。已经保存的作品不会丢                                  |
| 没有正常停止，可能是电脑重启过 | 直接 `gfs start`，数据会自己恢复                                                        |
| 旧的 studio 还在运行           | 搬过来之前要先停下旧的。刚停下的，等半分钟再试                                          |
| 正在换数据、正在更新           | 没有别的窗口在做，就是上次中断了。执行 `gfs start`，会接着做完或者换回来                |
| 网页打不开                     | 先 `gfs status` 看有没有在运行；用 SSH 的，看看转发的那个窗口是不是关了                 |
| 连着失败，全部停下了           | 照 `gfs status` 写的原因处理，再 `gfs start`；看不懂就把 `gfs logs` 的内容发给我们      |

## 东西都放在哪里

| 在 `~/.green-fruit` 里 | 是什么                                                                               |
| ---------------------- | ------------------------------------------------------------------------------------ |
| `data`                 | **你的作品、图片、视频、设置和密钥。不要删，也不要在运行时复制它，复制出来的是坏的** |
| `data/options.env`     | 少数可以自己改的设置，例如放行本机的模型。里面有说明，改完要停止再启动               |
| `backups`              | 备份，里面也有密钥                                                                   |
| `data-…`               | 恢复或更新时挪开的旧数据，里面也有密钥。确定不用了再自己删                           |
| `logs`                 | 日志，太长时自动只留最近的                                                           |
| 其余                   | 程序和正在运行时用的东西，删掉可以重新装。**先 `gfs stop`，再删**                    |

`data/secrets.json` 里有主密钥，用来解开你保存的供应商密钥。不要发给别人。

studio 直接连模型的供应商，不使用 `HTTPS_PROXY` 之类的代理设置，安装时的下载才用。

谁能打开：网页只有这台机器自己能访问，别的电脑连不上；数据库不开端口，只有你这个用户能用。同一台电脑上的其他用户能打开登录页，没有密码进不去。但浏览器的登录记录不分端口：你登录之后，用同一个浏览器打开这台电脑上别人开的网页（`127.0.0.1` 加别的端口），对方可能拿到你的登录。和别人共用的电脑，不要打开不认识的本机网址。

不想要了：先 `gfs stop`，再删掉整个 `~/.green-fruit`。**作品也在里面，删了就没有了。**

## 许可

studio 的许可是 [PolyForm Strict 1.0.0](../LICENSE)：个人和其他非商业用途可以使用，不能商用，不能再分发，也不能改了再用。以英文原文为准，装好之后在 `programs/current/LICENSE`。

## 用到的程序

安装时从官方地址下载，不行时换镜像，都核对写死的校验值：[Node.js](https://nodejs.org)（MIT 等）、[PostgreSQL](https://www.postgresql.org)（PostgreSQL 许可证，由 [zonky](https://github.com/zonkyio/embedded-postgres-binaries) 编译）、FFmpeg（GPL 3；Linux 的来自 [FFmpeg-Builds](https://github.com/FFmpeg-Builds/FFmpeg-Builds)，Mac 的来自 [Martin Riedl](https://ffmpeg.martin-riedl.de)，只在机器上没有合适的时候下载）。别的第三方程序和许可证写在 `programs/current/THIRD_PARTY_LICENSES`。

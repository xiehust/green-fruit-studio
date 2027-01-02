# 漫剧创作 studio

把一段剧本，或者一本小说里的几章，做成一集漫剧。装在自己的 Mac 或 Linux 电脑上，给想自己做漫剧的人用：拆成镜头，定好角色和地点的样子，一个镜头一个镜头地拍，配上声音、字幕和音乐，导出成一个 1080p 的视频。可以自己在网页上做，也可以在 Claude Code 或 Codex 里说着话让它做，你来拍板。

![画布：左边是剧本、角色和地点的定稿，中间是一集的 8 个镜头各做到哪一步，右边是 agent 刚做了什么、哪一份在等你批准](docs/images/canvas.webp)

<sub>截图里的《灯渡》是为截图编的，画面由程序画出，不是模型生成的；拍的时候接的是假的模型，没有花钱。</sub>

## 成片展示

| [![《晚一点熄灯》的封面：空剧场的舞台上，歌手站在话筒前](docs/images/film-mv.webp)](https://xhslink.com/o/2X1TvbXRcXZ) | [![《逐云》的封面：云海上的片名](docs/images/film-zhuyun.webp)](https://xhslink.com/o/AO9SUHotCGu) |
| --- | --- |
| **[《晚一点熄灯》](https://xhslink.com/o/2X1TvbXRcXZ)**<br>AI 生成 MV。作曲、演唱 YuE 2，视频 MiniMax H3 | **[《逐云》](https://xhslink.com/o/AO9SUHotCGu)**<br>AI 生成仙侠追逐预告片。视频 MiniMax H3，BGM Stable Audio 3 |

## 装起来，说第一句话

Mac（macOS 13.5 以上）和 Linux 都能装，不用 Docker，不用管理员密码。打开“终端”，执行：

```sh
d=$(mktemp -d) && curl -fL --proto '=https' -o $d/install.sh https://github.com/xiehust/green-fruit-studio/releases/latest/download/install.sh && sh $d/install.sh
```

它先写明要装到哪里、下载多少，你同意了才动手。装好之后打开网页就能用，不用登录：这台电脑上能运行程序的人和 agent，都能用它、都能批准花钱，所以几个人共用的电脑请[选要登录](docs/install.md#要不要登录)。然后接上 agent，用哪一家就执行哪两条：

```sh
claude plugin marketplace add xiehust/green-fruit-studio
claude plugin install green-fruit@green-fruit
```

```sh
codex plugin marketplace add xiehust/green-fruit-studio
codex plugin add green-fruit@green-fruit
```

新开一个对话，说：**“启动漫剧 studio”**。照它给的网址打开网页，放在旁边，再把剧本发给它，说“拆成镜头”；手上是小说的，说[“把这本小说改成漫剧”](docs/install.md#从小说开始)。不用 agent 的，执行 `~/.green-fruit/bin/gfs start`，全部在网页上做。

先试用什么账号都不用准备：第一次打开时点“建两部示例作品”，画面和声音用模拟的，不花钱。

## 一集是怎样做出来的

### 1. 剧本拆成镜头

导入 Word、文本文件或粘贴的文字，拆成场和镜头，**台词一个字不改**，每个镜头和原文按颜色对得上。改好、确认之后自动建好一集；剧本以后又改了，逐处对照，只改要改的镜头，还能整个撤销。

![剧本页，浅色：左边是原文，中间是拆好的 8 个镜头，右边是认出来的角色、地点和道具](docs/images/script.webp)

### 2. 角色和地点先定稿

写几句长相和衣服，一次出几套三视图，挑一套定稿；差一点的，用中文写想改哪里再出，也可以自己上传。之后每个镜头都照定稿拍，人才不会变。角色的音色也在这里选。

![角色的造型页：正面、侧面和脸部特写已经定稿，下面是出好的两套三视图](docs/images/references.webp)

### 3. 照着定稿一个一个拍，挑最好的

定稿的图和台词的声音一起交给视频模型。一个镜头可以多出几个候选，和定稿放在一起同步播放着比，按数字键选用。改了台词或定稿，受影响的会标“可能过期”，不会自动重做。在别处做好的视频，也能导入当候选。

![分镜页：一个镜头的两个候选并排，旁边是角色和地点的定稿，下面是整集预演](docs/images/shot.webp)

打斗、走位和复杂的运镜，先让 agent 写一段 **3D 白模**，把动作和镜头按秒排好，说一句“跑慢一点”它就改，不花钱，再照着拍。

![白模：灰色的 3D 小人跑上桥、伸手指向上游，左边是照着它拍的候选](docs/images/previz.webp)

### 4. 歌和配乐

写好歌词和风格，一次出几首带人声的歌；或者写要什么感觉、多少秒，出没有人声的配乐。每一句几时唱都对好，可能没唱准的字会标出来，听过挑一首。也可以上传自己的音乐。

![音乐页：左边是歌词和风格，右边是三首候选的波形，一首标着可能没唱准，一首展开了每一句的时间](docs/images/music.webp)

### 5. 剪成片，导出

给每个镜头裁头裁尾，加字幕、片名和片尾名单，配上音乐；也可以让一首歌当主声，字幕跟着歌走。看到和听到的就是导出来的样子：竖屏或横屏的 1080p MP4，在自己电脑上做，不花钱。还能导出素材包，拿到剪映里接着改。

![成片页：片名“灯渡”盖在开头的画面上，下面是时间线，右边设置字幕、渐变和片名](docs/images/final.webp)

## 让 agent 做，你来拍板

装好插件，上面每一步都能在 Claude Code 或 Codex 里说着话做，从小说改成剧本也行。网页马上跟着变，看得到它做了什么、因为你说的哪句话，不花钱的大多能改回去，也能随时让它停下。

- **要你说可以，它才做**：确认剧本、定稿、选用候选、拿歌词去唱、导出成片。
- **要你在网页上点**：用收费的模型。它提一份，写明做什么、用哪个模型、多少钱，你点批准才提交；也可以先给一笔额度，以内的它直接花。
- **只有你能改**：密钥、预算上限、成员，以及关掉“AI 生成”的标识。

![批准页：agent 提了一份，用 MAGI-2 做 2 个视频，一共 4.20 元，等着点批准](docs/images/approval.webp)

**钱怎样管**：studio 本身不收钱。每部作品先设预算上限，才能用收费的模型，到了就不再提交；会花钱的按钮上都写着金额。用自己的机器和模拟的不收费，不用设上限，也不用批准。供应商有没有收到说不清时，停下来等你核对，不会自动再交一次。

网页不用登录时，“等你批准”挡的是误会，不是存心绕过，见[要知道的](docs/install.md#要知道的)。供应商账户里只充输得起的钱。

## 能接哪些模型

密钥和地址都在网页的“模型”里填，怎样接见[接上模型](docs/models.md)。

![模型页：视频一类，Sand.ai 的 MAGI-2 和 MAGI-2.5 写着每秒多少钱，下面是自己部署的 H3](docs/images/models.webp)

**官方接口，收费**，钱付给供应商：

| 模型 | 做什么 | 大约多少钱 | 真的试过没有 |
| --- | --- | --- | --- |
| [MiniMax](https://platform.minimax.cn) | 配音、出图 | 配音一集 300 字约 0.2 元，出图一张约 0.2 元 | 国内站试过；国际站没有。它的视频接口还没有接 |
| [Sand.ai](https://platform.sandai.cn) MAGI-2 | 视频 | 每秒 0.3 元（批量，最晚 72 小时）或 0.5 元（实时） | 只试过一条 5 秒的 |
| Sand.ai MAGI-2.5 | 视频 | 同上，带白模时白模另收 | 还没有 |
| 语言模型 | 在网页上拆剧本；让 agent 拆就不用接 | 按你接的那一家 | 接 OpenAI 兼容、Anthropic Messages 和 Amazon Bedrock |

**自己部署，studio 不收费**，机器的钱按你自己的开机时间算。[deploy](deploy) 里有在 AWS 上开机的脚本：

| 模型 | 做什么 | 许可的限制，以原文为准 |
| --- | --- | --- |
| [MiniMax H3](deploy/minimax-h3/README.md) | 视频（快的草稿和慢的定稿）、现场声、重说台词 | 不授权在美国、欧盟、英国和韩国使用，生成的内容也是；[商用另有条件](https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/LICENSE) |
| [MiniMax H3-Image](deploy/minimax-h3/README.md) | 出图 | [同上](https://huggingface.co/MiniMaxAI/MiniMax-H3-Image/blob/main/LICENSE) |
| [MAGI-2](deploy/magi2-b200/README.md) | 视频 | [只限非商用](https://github.com/SandAI-org/MAGI-2/blob/main/LICENSE)，生成的视频也受限制 |
| [YuE2](deploy/yue2/README.md#许可) | 带人声的歌 | 非商用；个人创作者例外，做的歌可以发布、可以卖。公司要另外谈 |
| [Stable Audio 3](deploy/music/README.md#许可) | 没有人声的配乐 | 非商用可以；商用先登记，年收入超过 100 万美元的另外买 |

这五个都在真的机器上跑过，试到哪里见[接真实模型的清单](docs/real-models.md)。

## 还想知道的

| | |
| --- | --- |
| 数据在哪里 | 全在这台电脑的 `~/.green-fruit` 里，网页只有这台电脑自己能打开。生成时，用到的文字、图片和录音会发给你选的那家模型 |
| 更新、备份、换电脑 | `gfs update`（会先自动备份）、`gfs backup`、`gfs move`，都在 `~/.green-fruit/bin` 里，见[说明](docs/install.md#更新) |
| 怎样卸掉 | 先 `~/.green-fruit/bin/gfs stop`，再删掉 `~/.green-fruit`。**作品也在里面**。装过插件的，先照[说明](docs/install.md#卸掉)去掉插件 |
| 出错怎么办 | 见[安装和使用](docs/install.md)，或者到 [Issues](https://github.com/xiehust/green-fruit-studio/issues) 告诉我们。现在还是测试版 |
| 改代码 | [从代码启动和开发](docs/development.md)，用词见 [GLOSSARY.md](GLOSSARY.md)，设计见 [docs/design.md](docs/design.md) |

## 接下来

**MV 模式**：照着一首歌切镜头、对口型。[设计](docs/mv.md)定了，还没有做。

## 许可

Copyright (c) 2026 xiehust。用的是 [PolyForm Strict 1.0.0](LICENSE)：个人和其他非商业用途可以使用，不能商用，不能再分发，也不能改了再用。以英文原文为准。

用到的第三方程序按各自的许可，在网页的“关于”里能打开（左下角；要登录的在账号菜单里）；拿进代码里的见 [docs/third-party](docs/third-party)。

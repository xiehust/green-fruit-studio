# 在 AWS 上部署 MiniMax H3（视频）和 H3-Image（图片）

用到时开机（Spot），用完就停。模型和运行镜像放在私有 S3 里，再次开机不用重新下载。有三种机器，用 `H3_MACHINE` 选，不写就是 2 卡的：

| `H3_MACHINE` | 机器                                          | 默认区域               | 做什么                                      |
| ------------ | --------------------------------------------- | ---------------------- | ------------------------------------------- |
| `pair`，默认 | 2 张 RTX PRO 6000，`g7e.12xlarge`             | ca-central-1           | 图片加快速版视频，或者只开原版视频          |
| `video`      | 8 张 H200，`p5en.48xlarge`                    | ap-northeast-1（东京） | 同时出几条视频，见[8 卡视频机](#8-卡视频机) |
| `image`      | 1 张 RTX PRO 6000，`g7e.4xlarge`，128 GB 内存 | ca-central-1           | 只出图片，见[出图机](#出图机)               |

**只有 2 卡的在真机上跑通过。** `video` 和 `image` 都还没有开过机，见[没有在真机上试过的](#没有在真机上试过的)。

2 卡的 2026-12-30 在 ca-central-1 实际跑通，下面没有另外说明的数字都来自那一次。脚本整理好以后又从头开过一次机，试到什么程度如下：

- 试过：`setup.sh`（包括重复运行）、`up.sh --dry-run`（只检查权限和参数，不开机）、`up.sh`、从 S3 取模型和镜像、`status.sh`、`tunnel.sh`、`mode.sh final`、`down.sh`。
- 从 `final` 切回 `draft`：在机器上直接运行 `serve.sh draft` 试过，两个服务都正常；没有通过 `./mode.sh draft` 这个命令试。
- 没有试过：用整理后的脚本从 Hugging Face 第一次下载（当时是用等价的命令下载的）；失败后 30 分钟自动销毁。
- 镜像改为解压到高速盘是最后加的，在开着的机器上试过，还没有随 `boot.sh` 从头跑过。
- 之后为了另外两种机器改过脚本。用假的 `aws` 和 `docker` 逐条对比过，2 卡用法发出的命令没有变，只是多上传几个文件，`setup.sh` 收窄了角色的权限；还没有再开一次机。

**许可**：[H3](https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/LICENSE) 和 [H3-Image](https://huggingface.co/MiniMaxAI/MiniMax-H3-Image/blob/main/LICENSE) 的开源权重不授权在美国、欧盟、英国和韩国使用，个人用也一样，生成的图片和视频也不能在这些地方用，所以 `H3_REGION` 不要选这些地方，`setup.sh`、`up.sh` 和 `copy-models.sh` 遇到会拒绝。商用另有条件，见原文。

## 2 卡：两种模式

| 模式                | 显卡     | 图片，端口 8001 | 视频，端口 8002                 |
| ------------------- | -------- | --------------- | ------------------------------- |
| `draft`，开机后默认 | 各用一张 | H3-Image        | FastH3 Omni：8 步，快，适合草稿 |
| `final`             | 两张合用 | 没有            | 原版 H3：50 步，慢，张嘴更清楚  |

## 开机、使用、停机

前提：AWS 命令行已登录，本机有 `session-manager-plugin` 和 python3，G 系列 Spot 配额至少 48 个 vCPU。

1. `./setup.sh`：只做一次。建存储桶、角色和专用网络，都不按小时收费。看到 `ready` 就算完成，之后重复运行没有影响。建网络时中途失败的，重跑不会补完：先到控制台删掉标签 `Project` 为 `green-fruit-h3` 的专用网络，再重跑。
2. `./up.sh`：开机，**从这时开始计费**。默认约 3 小时后自动销毁，用 `H3_HOURS=5 ./up.sh` 改，只能写整数。报错没有开成时，NAT 网关可能已经在收费：过一会儿再试，或者运行 `./down.sh`。
3. `./status.sh`：看到 `HEALTHY`，而且两个端口都是 200，就能用。看到 `FAILED` 就用 SSM 登上机器读 `/var/log/h3.log`；失败的机器 30 分钟后自动销毁。
4. `./tunnel.sh`：保持运行。图片是 `http://127.0.0.1:18001`，视频是 `http://127.0.0.1:18002`，密钥都不填。
5. `./mode.sh final` 切到原版，`./mode.sh draft` 切回来。正在做的任务会丢，切换后要等 `status.sh` 重新显示 200，约 1 到 2 分钟；`final` 没有图片服务，只看 8002。
6. `./down.sh`：用完马上停。**机器自己销毁或被 Spot 收回之后也要运行一次**，不然 NAT 网关会一直按小时收费。看到 `machine, NAT gateway and address are gone`，再运行 `./status.sh` 只看到 `no machine running`，才算停好；没有看到前一句就过一会儿再运行一次 `./down.sh`。

区域、机型、出价上限、镜像、本机端口都能用环境变量改，见 `common.sh`，每个脚本都要带上同样的值。换区域要在新区域重新运行 `setup.sh`；一台机器的角色是各区域共用的，会改成只能读写新区域的桶，换回来时也要再运行一次。

## 两台一起用

每台机器的名称、角色、专用网络、NAT 网关、状态目录和自动停机的时间都是自己的，可以在不同区域，也可以同时开着。每个脚本只管 `H3_MACHINE` 写的那一台，所以**停机要一台一台停**：

```bash
export H3_HOURS=3
H3_MACHINE=video ./setup.sh && H3_MACHINE=image ./setup.sh   # 各做一次
H3_MACHINE=video ./up.sh    && H3_MACHINE=image ./up.sh      # 开始计费
H3_MACHINE=video ./tunnel.sh   # 视频，http://127.0.0.1:18002，保持运行
H3_MACHINE=image ./tunnel.sh   # 图片，http://127.0.0.1:18001，在另一个终端里
H3_MACHINE=video ./down.sh; H3_MACHINE=image ./down.sh       # 都看到 gone 才算停好
```

- 和 2 卡的一起开时，本机端口会撞上，`tunnel.sh` 会拒绝。给其中一台换一个，例如 `H3_VIDEO_PORT=18012`。
- `video` 和 `image` 的 `setup.sh` 会记下建在哪个区域，以后不写 `H3_REGION` 也找得到；写错了会拒绝，不会说“没有机器”，却让它在别处一直计费。
- 一个区域只有一个桶，几台机器共用，模型只存一份。出图机和 2 卡的都在 ca-central-1，不用另外下载。每台机器的角色只能读自己的脚本，读写自己用的模型。

## 8 卡视频机

```bash
export H3_MACHINE=video
./setup.sh
./copy-models.sh ca-central-1         # 只列出要复制多少、多少钱
./copy-models.sh ca-central-1 --yes   # 真的复制，约 165 GB，见“换区域”
./up.sh --dry-run                     # 看现在的 Spot 价格，不开机
./up.sh
```

要 P5 一类的 Spot 配额至少 192 个 vCPU。出价上限默认每小时 40 美元，没有查到 Spot 的实际价格；按需是 79.12 美元。机型不是每个可用区都有，`setup.sh` 选第一个有的，没有空闲机器时用 `H3_ZONE` 换一个，但专用网络已经建好的要先删掉再重建。

**怎样分 8 张卡**：开机时用 `H3_MODE` 选，开着时用 `mode.sh` 换，正在做的会丢。原版的几种分法用同一份文件，换来换去不用再下载。

| 写法             | 是什么                                            | 依据                                                                        |
| ---------------- | ------------------------------------------------- | --------------------------------------------------------------------------- |
| `full2:4`，默认  | 4 份原版，各 2 张卡，参数和 2 卡的 `final` 一样   | 2 卡 RTX PRO 6000 上实测过；H200 未验证                                     |
| `full4:2`        | 2 份原版，各 4 张卡，把序列分成 4 份（Ulysses 4） | 上游在 4 张 H200 上实测：5 秒、768p、50 步 85.5 秒，没有说用了参考图        |
| `full4tp:2`      | 2 份原版，各 4 张卡，权重分 2 份、序列分 2 份     | 上游在 4 张 RTX PRO 6000 上实测：同样的内容、不带参考图 172 秒；H200 未验证 |
| `fast:8`         | 8 份快速版，各 1 张卡                             | 未验证，见下面                                                              |
| `full2:3 fast:2` | 混着开，只要不超过 8 张卡                         | 未验证                                                                      |

- **4 张卡一组先试 `full4`**，应该最快；显存不够或者出错再换 `full4tp`。注意力有 56 个头，文字编码器 64 个（键和值 8 个），都能被 2 和 4 整除。`full4` 每张卡放一整份 66 GB 的画面模型和四分之一的文字编码器，照上游的实测推算，不带参考图时 90 多 GiB，H200 能用的约 139.8 GiB；`full4tp` 约 66 GiB。带很多参考图时要多少，未验证。
- 只分权重（张量并行 4）没有列：上游说它每一层都要多汇总一次，只在显存不够时用。CFG 并行用不了，H3 没有反向提示词那一路，代码会拒绝。
- **快速版在 H200 上要换一份权重。** 2 卡的用的是 NVFP4，代码只让它在 Blackwell 上跑，在 H200 上会直接报错。所以这里用 BF16 的那一份（约 70 GB）和 cuDNN 稀疏注意力，也没有快速解码器。上游在 8 张 H200 一起跑一条时用过这样的权重和注意力，一张卡一份是照着它和单卡的配方配的，未验证。第一次用到时才下载，下载时原来的几份照常开着；文字编码器和解码器直接用原版里的，逐个文件核对过，内容一样。

**分发程序**：`dispatch.py` 在机器上占着 8002，后面每一份各用一个端口（从 8011 开始），所以 studio 里的地址不变。

- 新的一条交给没做完的最少的那一份，几条同时来也不会挤到一起。之后查询、下载、取消都找原来那一份。
- 它自己不存记录，都是问各份，所以重启之后仍然找得到。某一份重启了，它上面的任务就没了，这是 vLLM-Omni 本来的样子。
- 某一份停了，新的不再给它；已经给它的回答 502，写明是哪一份。**从不重发**：交出去之后没有收到回答的，照实说不知道收下没有。确定没有交出去的回答 429，studio 会自己再试。
- 原版和快速版混着开时，看表单里的 `num_inference_steps`：8 是快速版，别的是原版。没有写、或者写在文件后面的会拒绝。`/v1/models` 这时回答 `H3-mixed`，studio 的“测试连接”会说看不出是哪一种，照镜头里选的交就行。

`./status.sh` 列出每一份有没有准备好、各有几条没做完。`PARTLY` 是有的没有启动成功，其余照常能用。

**比一比两种分法**：`tunnel.sh` 开着时运行 `H3_MACHINE=video ./bench.py --image 正面.jpg`，加 `--yes` 才真的跑。它在 `full2:4` 和 `full4:2` 下各让每一份先做一条热身，再同时做同一条（尺寸、时长、步数、种子都一样），报每一条的耗时，和整台机器每小时能出几秒成片。有没做完的任务时拒绝开始。`--ways full4:2 full4tp:2` 换成比别的。

**启动时**：几份同时从本机盘读同一份只读的文件，主内存里只缓存一份。原版直接读进显存；快速版读的时候每份约占 140 GB 主内存，读完剩约 67 GB，8 份一起最多约 1.1 TB，机器有 2 TB。每份的 `/dev/shm` 是自己的，最多 32 GB。网页端口和几张卡互相通信的端口都写死，各不相同，隔 3 秒启动一份。

## 出图机

```bash
H3_MACHINE=image ./setup.sh && H3_MACHINE=image ./up.sh
```

只下载 H3-Image，在 8001 上，做法和 2 卡的 `draft` 一样。按需每小时 6.04 美元，出价上限默认 4 美元。

**主内存可能不够**：vLLM-Omni 会先把整个模型（约 124 GiB）读进主内存，再把一半移到显卡上，这台机器一共只有 128 GiB。所以 `boot.sh` 在本机盘上加了 96 GB 的交换空间，启动会慢一些。没有在真机上试过；还是被系统杀掉的话，换成主内存 256 GB、同样一张卡的 `H3_INSTANCE_TYPE=g7e.8xlarge`。

## 换区域

模型不用自己搬：桶里没有的，机器开机时会从 Hugging Face 下载，再存进这个区域的桶。但是先从已经有的桶复制过去更便宜，也不占机器的时间：

| 原版和镜像，搬到东京                  | 费用                                                  | 机器要等多久                                          |
| ------------------------------------- | ----------------------------------------------------- | ----------------------------------------------------- |
| 从 ca-central-1 的桶复制，约 165 GB   | 约 3.3 美元，每 GB 0.02 美元                          | 不用开机                                              |
| 开机时从 Hugging Face 下载，约 144 GB | NAT 网关的流量约 8.9 美元，每 GB 0.062 美元，镜像另算 | 2 卡的实测 1.2 分钟，另加解包和上传；这段时间照样计费 |

两种办法之后，东京的桶都要另外付存储费，165 GB 每月约 4.1 美元。`copy-models.sh` 在 S3 内部复制，不经过本机；可以重复运行，已经到了的跳过，中途断了再运行一次就行。快速版的 BF16 不在旧的桶里，第一次用到时从 Hugging Face 下载，东京的 NAT 流量约 4.3 美元。

## 没有在真机上试过的

`video` 和 `image` 从头到尾都没有开过机。分发程序用假的后端测过，脚本用假的 `aws` 和 `docker` 跑过，下面这些只有文档、源码或推算：

- H200 上的一切：驱动、镜像、每一种分法能不能启动、快慢和显存。有依据的是：[系统镜像的说明](https://docs.aws.amazon.com/dlami/latest/devguide/aws-deep-learning-x86-base-gpu-ami-ubuntu-24-04.html)列出了 P5en，驱动是 620；容器里是 CUDA 13，编译时包括 H200 这一代；上游在 H200 上跑过 H3 和 H3-Image，用的是别的版本。
- 8 块本机盘是不是都合成了一块。`boot.sh` 会检查，漏掉的自己合成一块，日志里的 `DISK` 是最后有多大，应该约 28 T。
- 东京有没有 `p5en.48xlarge` 的 Spot、多少钱、要不要申请配额。
- 几份同时启动要多久，会不会互相拖慢；快速版的 8 份能不能一起放进主内存。
- 机器上的防火墙规则、交换空间、用 systemd 开着的分发程序、`mode.sh` 在后台换分法。
- 4 条一起上传时，一条 SSM 通道够不够快。
- 收窄之后的角色权限，够不够 `boot.sh` 用。不够的话，日志里会有 `AccessDenied`。

第一次试的顺序：先开出图机（便宜，也能先验证权限、防火墙和交换空间），出一张图。再开视频机，照默认的 `full2:4`：看 `DISK` 和四份都是 200，交一条 5 秒的，再同时交四条，看 `status.sh` 里是不是各有一条。然后跑 `bench.py`，最后才试快速版和混着开。每一步做完都可以先 `down.sh`。

## 不能放松的

- 机器没有公网地址，安全组没有任何入站规则，服务只监听机器内部的 127.0.0.1，连接只走 SSM 端口转发。服务本身没有密钥，这些是唯一的保护。`up.sh` 发现有入站规则会拒绝开机。
- 几张卡互相通信的端口由 PyTorch 打开，不限定在 127.0.0.1，靠安全组挡着；`video` 和 `image` 另外在机器里加了防火墙规则，只收本机来的连接。
- 往外连走 NAT 网关。账号如果开了“VPC 阻止公有访问”（`block-ingress`），有公网地址的机器连不出去，NAT 不受影响，所以不用去关那个设置。
- 每台机器的角色只能读自己的脚本，读写自己用的模型和镜像，别的模型和别的桶都碰不到，另外带着 SSM 必需的 AWS 托管策略 `AmazonSSMManagedInstanceCore`。这个策略也能读账号里 Parameter Store 的参数，在意的话换一个专门的账号。

## 费用和耗时（2 卡）

| 项目                   | 实测或价格                                                                         |
| ---------------------- | ---------------------------------------------------------------------------------- |
| `g7e.12xlarge` Spot    | 每小时 4.73 美元，前 7 天在 4.12 到 4.73 之间                                      |
| NAT 网关               | 按小时和流量收费。第一次要从 Hugging Face 下载约 330 GB，之后几乎都走 S3，不经过它 |
| S3                     | 模型和镜像约 350 GB，一直收费                                                      |
| 从 Hugging Face 下载   | 快速版和图片模型 1.5 分钟，原版 1.2 分钟                                           |
| 开机到可用，都从 S3 取 | 实测 15 分钟；镜像改为解压到高速盘后，按各步实测推算约 9 分钟                      |
| 服务启动               | 图片约 2 分钟，快速版约 1.5 分钟，原版 1.3 分钟                                    |

| 内容                                          | 出片时间    |
| --------------------------------------------- | ----------- |
| 图片，2720×1536，只有文字                     | 8 秒        |
| 图片，2048×2048 到 2720×1536，2 到 3 张参考图 | 13 到 17 秒 |
| 快速版，5 秒，768p，3 张参考图                | 约 80 秒    |
| 快速版，8.7 秒，两人对话，3 张参考图          | 117 秒      |
| 原版，5 秒，768p，3 张参考图，50 步           | 501 秒      |

- 快速版每换一种尺寸或时长，第一条要先调优，会慢到 120 到 190 秒。
- 每个服务一次只做一件，其余排队。返回里的 `inference_time_s` 包含排队时间。
- 快速版不做分层卸载、整个常驻显存（58 GB）试过，没有变快，所以保留卸载，只占 10 到 30 GB。

## 请求怎么写

**图片**：只有文字用 `POST /v1/images/generations`（JSON），带参考图用 `POST /v1/images/edits`，都直接返回图片的 base64。提示词里按上传顺序写 `<Picture 1>`、`<Picture 2>`。6 步固定，一次一张。

```bash
curl -sS http://127.0.0.1:18001/v1/images/edits \
  -F image=@front.jpg -F image=@face.jpg \
  -F 'prompt=The young woman of <Picture 1> and <Picture 2>, identical face, hair and clothes. Exact side profile view, full body, plain light grey background.' \
  -F size=1536x2720 -F seed=12 -F response_format=b64_json |
  jq -r '.data[0].b64_json' | base64 -d > side.png
```

**视频，照着录音对口型**：`audio_mode` 写 `lock_source`，录音放在 `audio_reference`。

```bash
# 32 kHz 单声道，补静音到比成片略长；见下面“录音”两条
ffmpeg -i voice.m4a -af apad=whole_dur=5.7 -ac 1 -ar 32000 voice.wav
printf '{"audio_url":"data:audio/wav;base64,%s"}' "$(base64 -w0 voice.wav)" > voice.json
curl -sS http://127.0.0.1:18002/v1/videos \
  -F size=1344x768 -F fps=24 -F seed=23 -F 'prompt=<prompt.txt' \
  -F 'input_references=@front.jpg;type=image/jpeg' \
  -F 'input_references=@place.jpg;type=image/jpeg' \
  -F 'audio_reference=<voice.json' \
  -F 'extra_params={"task":"ref2va","duration":5.0,"audio_mode":"lock_source","audio_flow_shift":3.0}'
```

- 返回 `id`，再用 `GET /v1/videos/{id}` 查、`GET /v1/videos/{id}/content` 下载、`DELETE` 取消。
- 原版要另加 `-F num_inference_steps=50 -F flow_shift=12`；快速版的步数是固定的，不要传。
- 竖屏用 `size=768x1344`。
- 提示词用 MiniMax 的[六段格式](https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/docs/VIDEO_PROMPT_WRITING_GUIDE_ref_en.md)，正文英文，台词写成 `<d>[Chinese] 台词</d>`。
- 成片里的声音是模型重建的，听感和时间与原录音一致，但不是逐字节相同。要原声就在后期换回去。

## 踩过的坑

- **没有录音时会乱念**：提示词里 `<d>` 外面的中文也可能被念出来，写明不要念也没用。没有台词的镜头就锁一段静音。
- **录音不够长时结尾有杂音**：服务器补的不是静音，要自己补够。
- **录音太大会回答 400**：`audio_reference` 是表单里的文字，上限 1 MB。用 32 kHz 单声道，超过约 12 秒的降到 24 kHz。
- **成片比要求的长一点**：帧数往上取整到 17n+5，5 秒是 124 帧，6 秒是 158 帧。实际时长看完成后的 `duration_s`，`seconds` 总是 4，不能用。
- **原版一条超过 600 秒，引擎会死掉**：报错是 `RPC call to execute_model timed out`，要重新启动才能用。5 秒、5 张参考图的约 446 秒，还来得及；再带上一段白模视频，每一步从约 9 秒变成约 21 秒，要约 18 分钟。所以 `serve.sh` 把 `VLLM_OMNI_ASYNC_OUTPUT_TIMEOUT` 和 `VLLM_OMNI_DLO_DP_WAVE_TIMEOUT` 都改成 7200 秒。
- **快速版还要一点原版的组件**：它启动时会从 Hugging Face 取约 11 GB。第一次之后 `boot.sh` 会从 S3 放回缓存。
- **`/v1/models` 里的名称是启动时的路径**，不要写死。
- **镜像不要解压在系统盘**：Docker 实际解压在 containerd 的目录里，只改 `data-root` 不够。放在系统盘时，第一次启动容器要等 5 分钟，150 GB 的盘用掉 117 GB；挪到本机高速盘后是 3 秒。
- **镜像按摘要固定**：用的是 vLLM-Omni 12 月 29 日的 nightly，换了要重新验证。
- **Spot 配额只有 48 个 vCPU 时，2 卡的同时只够开一台**：旧的没有完全销毁（可能要 10 分钟）之前，新的会报 `MaxSpotInstanceCountExceeded`。同一个区域再开出图机，要多 16 个。

## 和 MAGI-2 比

用同一个角色、场景和录音各拍过一条。角色和场景都能保持，口型都对得上。

|                                   | 机器费，每小时 | 5 秒左右一条        |
| --------------------------------- | -------------- | ------------------- |
| H3 快速版                         | 4.73 美元      | 80 秒               |
| H3 原版                           | 4.73 美元      | 501 秒              |
| [MAGI-2](../magi2-b200/README.md) | 44.63 美元     | 41 秒（4 秒的镜头） |

## 彻底清理

先给每一台运行 `down.sh`，再到用过的每个区域，手动删掉名字以 `green-fruit-h3` 开头的存储桶、角色和实例配置，以及标签 `Project` 以 `green-fruit-h3` 开头的专用网络。删存储桶会丢掉已下载的模型，同一个区域的几台机器共用一个。本机的 `~/.config/green-fruit-h3*` 也可以删。

## 来源

vLLM-Omni 的 [H3](https://github.com/vllm-project/vllm-omni/blob/main/recipes/MiniMaxAI/MiniMax-H3.md)、[H3-Image](https://github.com/vllm-project/vllm-omni/blob/main/recipes/MiniMaxAI/MiniMax-H3-Image-RTX-PRO-6000.md) 和 [FastH3](https://github.com/vllm-project/vllm-omni/tree/main/recipes/FastVideo) 配方。`fast.yaml` 改自其中的 `fasth3-omni-quantized.yaml`（Apache-2.0）。4 张卡的数字来自 H3 配方里的 `quality` 一节和 [RTX PRO 6000 配方](https://github.com/vllm-project/vllm-omni/blob/main/recipes/MiniMaxAI/MiniMax-H3-RTX-PRO-6000.md)，读取日期 2026-12-30。按需价格和流量价格来自 AWS 公开的价目文件，2026 年 12 月。

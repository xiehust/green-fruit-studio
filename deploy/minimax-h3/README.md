# 在 AWS 上部署 MiniMax H3（视频）和 H3-Image（图片）

用到时开一台 2 卡 RTX PRO 6000（`g7e.12xlarge`，Spot），用完就停。模型和运行镜像放在私有 S3 里，再次开机不用重新下载。
2026-12-30 在 ca-central-1 实际跑通，下面的数字都来自那一次。脚本整理好以后又从头开过一次机，试到什么程度如下：

- 试过：`setup.sh`（包括重复运行）、`up.sh --dry-run`（只检查权限和参数，不开机）、`up.sh`、从 S3 取模型和镜像、`status.sh`、`tunnel.sh`、`mode.sh final`、`down.sh`。
- 从 `final` 切回 `draft`：在机器上直接运行 `serve.sh draft` 试过，两个服务都正常；没有通过 `./mode.sh draft` 这个命令试。
- 没有试过：用整理后的脚本从 Hugging Face 第一次下载（当时是用等价的命令下载的）；失败后 30 分钟自动销毁。
- 镜像改为解压到高速盘是最后加的，在开着的机器上试过，还没有随 `boot.sh` 从头跑过。

**许可**：[H3](https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/LICENSE) 和 [H3-Image](https://huggingface.co/MiniMaxAI/MiniMax-H3-Image/blob/main/LICENSE) 的开源权重不授权在美国、欧盟、英国和韩国使用，个人用也一样，生成的图片和视频也不能在这些地方用，所以 `H3_REGION` 不要选这些地方。商用另有条件，见原文。

## 两种模式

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

区域、机型、出价上限、镜像、本机端口都能用环境变量改，见 `common.sh`，每个脚本都要带上同样的值。换区域要在新区域重新运行 `setup.sh`；角色是各区域共用的，会改成只能读写新区域的桶，换回来时也要再运行一次。

## 不能放松的

- 机器没有公网地址，安全组没有任何入站规则，服务只监听机器内部的 127.0.0.1，连接只走 SSM 端口转发。服务本身没有密钥，这些是唯一的保护。`up.sh` 发现有入站规则会拒绝开机。
- 往外连走 NAT 网关。账号如果开了“VPC 阻止公有访问”（`block-ingress`），有公网地址的机器连不出去，NAT 不受影响，所以不用去关那个设置。
- 机器的角色只能读写这一个存储桶，另外带着 SSM 必需的 AWS 托管策略 `AmazonSSMManagedInstanceCore`。这个策略也能读账号里 Parameter Store 的参数，在意的话换一个专门的账号。

## 费用和耗时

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
- **Spot 同时只够开一台**：旧的没有完全销毁（可能要 10 分钟）之前，新的会报 `MaxSpotInstanceCountExceeded`。

## 和 MAGI-2 比

用同一个角色、场景和录音各拍过一条。角色和场景都能保持，口型都对得上。

|                                   | 机器费，每小时 | 5 秒左右一条        |
| --------------------------------- | -------------- | ------------------- |
| H3 快速版                         | 4.73 美元      | 80 秒               |
| H3 原版                           | 4.73 美元      | 501 秒              |
| [MAGI-2](../magi2-b200/README.md) | 44.63 美元     | 41 秒（4 秒的镜头） |

## 彻底清理

先运行 `down.sh`，再手动删掉名字以 `green-fruit-h3` 开头的存储桶、角色和实例配置，以及标签 `Project` 为 `green-fruit-h3` 的专用网络。删存储桶会丢掉已下载的模型。本机的 `~/.config/green-fruit-h3` 也可以删。

## 来源

vLLM-Omni 的 [H3](https://github.com/vllm-project/vllm-omni/blob/main/recipes/MiniMaxAI/MiniMax-H3.md)、[H3-Image](https://github.com/vllm-project/vllm-omni/blob/main/recipes/MiniMaxAI/MiniMax-H3-Image-RTX-PRO-6000.md) 和 [FastH3](https://github.com/vllm-project/vllm-omni/tree/main/recipes/FastVideo) 配方。`fast.yaml` 改自其中的 `fasth3-omni-quantized.yaml`（Apache-2.0）。

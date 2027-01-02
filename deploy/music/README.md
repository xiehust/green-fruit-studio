# 在 AWS 上部署 Stable Audio 3 Medium（背景音乐）

用英文提示词出纯音乐，可以指定秒数（1 到 380 秒）和种子。用到时开机（Spot），一次出几十条，下载完就停。studio 的“音乐”页能直接用它：开机、连好通道之后，在“模型”→“音乐”里填 `http://127.0.0.1:18003`。一次要很多条的，照下面在命令行里出，再自己到成片页上传。

**整套脚本在真机上用过**，2027-01-02，us-west-2。哪些还没有试，见[没有试过的](#没有试过的)。

## 开机、使用、停机

前提：AWS 命令行已登录，G 系列 Spot 配额至少 8 个 vCPU。本机要有 `session-manager-plugin`、python3、`uv`、`git`、`zstd` 和 Hugging Face 的命令 `hf`。

1. 在 [模型页面](https://huggingface.co/stabilityai/stable-audio-3-medium)登录并同意许可，再在本机执行 `hf auth login`。这一步只能自己做。
2. `./setup.sh`：只做一次。建存储桶、角色和专用网络，都不按小时收费。建网络时中途失败的，重跑不会补完：先到控制台删掉标签 `Project` 为 `green-fruit-music` 的专用网络，再重跑。
3. `./prepare.sh`：只做一次。在本机下载模型、打包 Python 环境，传到桶里，约占 30 GB 硬盘。本机是 Mac 或 ARM 也可以，打出来的总是给机器用的那一种。
4. `./up.sh`：开机，**从这时开始计费**。默认约 2 小时后自动销毁，用 `MUSIC_HOURS=3 ./up.sh` 改，只能写整数。先找 `g7.2xlarge`，各可用区都没有货时换 `g5.2xlarge`。只看价格用 `./up.sh --dry-run`。
5. `./tunnel.sh`：保持运行。地址是 `http://127.0.0.1:18003`。刚开机时会显示几次连不上，约 2 分钟后就好；`./status.sh` 显示 `HEALTHY` 就能用。
6. `./compose.py ~/music`：在另一个终端里运行，照 `moods.json` 出 30 条，见[批量出曲](#批量出曲)。
7. `./down.sh`：下载完马上停。**机器自己销毁或被 Spot 收回之后也要运行一次**，不然 NAT 网关会一直按小时收费。看到 `machine, NAT gateway and address are gone` 才算停好，它会等到真的没有了才这样说，最多约 5 分钟。

启动失败的机器 15 分钟后自动销毁，原因在机器的 `/var/log/music.log` 和 `/var/log/music-server.log`，用 SSM 登上去看。

区域、机型、出价上限、本机端口都能用环境变量改，见 `common.sh`，每个脚本都要带上同样的值。

## 批量出曲

`compose.py` 读一份清单，一条一条地出，存成 `名称.wav`，提示词、种子和秒数记在 `manifest.json`。中断了再运行一次，已经有的会跳过；改了提示词或种子的会重做。

```bash
./compose.py ~/music                    # moods.json：紧张、打斗、温馨、搞笑、悬疑，各 6 条
./compose.py ~/music --list my.json     # 自己的清单，写法照 moods.json
./compose.py ~/music --takes 3          # 每条换种子出 3 次
```

`check.py` 量每一条，写出 `清单.md` 和 `check.json`，再给每种情绪拼一条试听（各取前 15 秒，隔 1 秒，调到一样响）。它只标出来，不删。

```bash
pip install numpy faster-whisper torch transformers   # 放进一个单独的环境
./check.py ~/music
```

- 响度、真峰值、削波、静音和结尾有没有收住，是照声音算的。
- 人声用两个模型找：Whisper 找词，AudioSet 分类模型找没有词的人声。**两个都会看错**，只能说明先听哪几条。拿混进真人说话的样本试过，两个都认得出；没有拿真的歌声试过。

## 直接发请求

```bash
curl -sS http://127.0.0.1:18003/v1/music -H 'Content-Type: application/json' -o calm.wav \
  -d '{"prompt": "warm felt piano, soft strings, 70 BPM, instrumental, no vocals", "seconds": 75, "seed": 7}'
```

- `count` 大于 1 时返回 ZIP，里面是 `种子.wav`，种子依次加 1。同一个种子和设置，单独出和一起出是一样的（在 CPU 上逐字节核对过，显卡上没有比）。
- 一次只做一件，其余排队。返回的是 44.1 kHz、16 位、立体声 WAV，太响的整条调低，不削掉。
- `GET /health` 返回模型、显卡和出曲时最多用了多少显存。

**提示词**：用英文，写风格、乐器、情绪和速度。开头写 `TrackType: Music, VocalType: Instrumental` 是[官方建议](https://github.com/Stability-AI/stable-audio-3/blob/main/docs/guides/prompting.md)。要压在对白下面的，加 `no lead melody, lots of space`。官方写明它不会唱出听得懂的词，但偶尔有含糊的人声质感，所以每条都要听。

## 耗时和显存

| 项目                        | `g7.2xlarge`，RTX PRO 4500，32 GB | `g5.2xlarge`，A10G，24 GB |
| --------------------------- | --------------------------------- | ------------------------- |
| 系统启动到服务可用          | 90 秒                             | 188 秒                    |
| 从 `up.sh` 到本机能用       | 240 秒，其中约 2 分钟在建 NAT     | 没有单独量                |
| 60 秒一条                   | 0.75 秒                           | 1.4 秒                    |
| 120 秒一条                  | 1.15 秒                           | 2.5 秒                    |
| 380 秒一条                  | 3.7 秒                            | 7.5 秒                    |
| 开机后的第一条，另外要多等  | 约 17 秒                          | 约 1 秒                   |
| 出曲时最多用的显存，PyTorch | 5.2 GiB                           | 5.2 GiB                   |

**慢的是下载，不是出曲。** SSM 通道每秒约 0.8 到 0.9 MB，75 秒的一条约 13 MB，要 15 到 18 秒。30 条共 37 分钟的音乐，显卡用了约 24 秒，连下载 8 分 37 秒。

## 费用

| 项目               | 价格                                                           |
| ------------------ | -------------------------------------------------------------- |
| `g7.2xlarge` Spot  | 每小时 1.01 到 1.24 美元，出价上限默认 2 美元                  |
| `g5.2xlarge` Spot  | 每小时 0.68 到 0.84 美元                                       |
| NAT 网关和公网地址 | 每小时约 0.05 美元，不满一小时按一小时算；流量每 GB 0.045 美元 |
| S3                 | 模型和环境约 13.9 GB，每月约 0.32 美元，一直收费，直到删掉桶   |

从 studio 里用也试过：60 秒的一段，开机后的第一段 33 秒拿到，第二段 15 秒。机器没开时提交的会排着，机器和通道都开好之后一分钟内自动接着做。停机到网关也删掉，用了 5 分 25 秒。

照实测的时间推算，开一次 `g7.2xlarge` 出 30 条，约 15 分钟，约 0.3 美元。第一次搭建时两种机型各开了一次，共约 30 分钟，约 0.6 美元。都是照单价算的，以账单为准。

模型和环境在本机下载再传进桶，机器取的时候走 S3 的专用入口，所以不经过 NAT 网关。

## 许可

权重用的是 [Stability AI Community License](https://huggingface.co/stabilityai/stable-audio-3-medium-base/blob/main/LICENSE.md)，全文以它为准：

- 个人非商用可以，全球，没有地区限制。
- 商用要先[登记](https://stability.ai/community-license)；年收入超过 100 万美元的要另外买许可。
- 做出来的音乐归自己，可以公开发布；不能拿去训练别的基础模型，也要遵守它的[使用规范](https://stability.ai/use-policy)。
- 把模型或用到它的服务提供给别人时，要附上许可，并写明 “Powered by Stability AI”。

文字编码器 T5Gemma 另外受 [Gemma 的条款](https://ai.google.dev/gemma/terms)约束。Flash Attention 用的是[社区编译的包](https://github.com/mjun0812/flash-attention-prebuild-wheels)，版本和校验值写死在 `requirements.txt`。

## 不能放松的

- 机器没有公网地址，安全组没有任何入站规则，出站只开 443；服务只监听机器内部的 127.0.0.1，连接只走 SSM。服务本身没有密码，这些是唯一的保护，`up.sh` 发现有入站规则会拒绝开机。
- **不要用模型自带的 `run_gradio.py`**：它写死了 `share=True`，会生成一个谁都能打开的公网链接。
- 服务用一个没有权限的用户运行，除了本机哪里也连不出去。带 `Origin` 的、`Host` 不是本机的请求都拒绝，所以开着通道时，别的网页也用不了它。
- 机器的角色只能读自己那个桶里的脚本、环境和模型，不能写。它没有用 AWS 现成的 `AmazonSSMManagedInstanceCore`，那个策略还能读账号里 Parameter Store 的参数。
- Hugging Face 的登录只留在本机，不进桶，也不进机器。
- 定时销毁写在机器自己的启动脚本第一行，和本机的会话无关。但它**管不到 NAT 网关**，所以还是要运行 `down.sh`。

## 没有试过的

- 等满 2 小时自动销毁，和启动失败后 15 分钟销毁：只看到定时已经排上，没有等到它发生。
- 中途被 Spot 收回。
- 没有货时从 `g7` 自动换到 `g5`：`g5` 是指定机型开的，换的那一步只用假的 `aws` 试过。
- 用 `MUSIC_MODEL=medium-base` 换成基础版：只在本机用 CPU 出过一条。基础版是给训练用的，出曲用正式版。
- 别的区域、Mac 上的 `prepare.sh`。
- 只重做某几秒、往后续写：模型会，这个服务没有做。

## 踩过的坑

- **长的会停在 120 秒**：官方的 `generate()` 不另外写 `sample_size` 时，最多只给 120 秒，也不报错。`server.py` 已经写上。
- **官方的写法会削波**：`generate()` 直接把超过满刻度的削平。`server.py` 先取未解码的结果，自己解码，再整条调低。
- **g7 要用 CUDA 12.8 的 PyTorch**：官方默认的 12.6 不支持这一代显卡。
- **两个模型都指着要登录的那个仓库取文字编码器**，包括不用登录的基础版。`server.py` 改成用一起下载的那一份。

## 彻底清理

先运行 `down.sh`，再手动删掉名字以 `green-fruit-music` 开头的存储桶、角色和实例配置，以及标签 `Project` 为 `green-fruit-music` 的专用网络。本机的 `~/.config/green-fruit-music` 和 `/var/tmp/green-fruit-music` 也可以删。

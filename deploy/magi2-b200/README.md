# 在 AWS B200 上部署 MAGI-2

用到时开一台 8 卡 B200（Spot），用完就停。模型常驻在私有 S3 里，再次开机不用重新下载。
2026-12-29 在 ap-south-2 实际跑通，下面的数字都来自那一次。脚本是事后从当时的命令整理的：

- 试过：`status.sh`、`down.sh` 和 `up.sh --dry-run`。
- 没有试过：两个 `boot-*.sh` 整理后还没有真正开机跑过，所以 `setup.sh` 从头下载模型、`up.sh` 真正开机也都没有走完过一遍，下次用时留意。
- `tunnel.sh`：这次实际用的是整理前的版本，内容基本一样，整理后的没有试过。
- 失败后 30 分钟关机是后来加的，只在本机用假的命令验证过，没有在真的机器上试过。

**MAGI-2 的权重只限非商用。** 营利性公司里的任何使用，包括内部测试评估，都算商用，要先取得 Sand AI 书面授权；生成的视频也受限制。见[许可证](https://github.com/SandAI-org/MAGI-2/blob/main/LICENSE)和[调研](../../docs/research/magi-2-quantization.md#许可证)。

## 开机、使用、停机

前提：AWS 命令行已登录，本机装了 `session-manager-plugin`，区域已开通，里面有默认 VPC 和默认子网。配额要够：P 系列 Spot 至少 192 个 vCPU，下载模型用的普通按需机型至少 64 个。

1. `./setup.sh`：只做一次。建存储桶、角色和安全组，把约 954 GiB 的模型放进 S3。看到 `model ready` 或 `model already in` 就算完成。没有完成时先看“费用和耗时”下面的提醒，不要马上重跑。
2. `./up.sh`：开 B200，**从这时开始计费**。默认约 4 小时后自动销毁（提前 5 分钟），用 `MAGI2_HOURS=8 ./up.sh` 改时长，只能写整数。`./up.sh --dry-run` 只检查权限和参数，不开机。
3. `./status.sh`：看到 `HEALTHY` 和 `health 200` 就能用。看到 `FAILED` 就用 SSM 登上机器读 `/var/log/magi2.log`。**启动失败后 30 分钟自动关机销毁，这段时间照样计费**，不查了就 `./down.sh`；要多留一会儿，在机器上执行 `sudo shutdown -h +60`。看到过 `HEALTHY` 之后服务才出错的不算启动失败，机器会开到原定的时间。
4. `./tunnel.sh`：保持运行。studio 里“自部署 MAGI-2”的地址填 `http://127.0.0.1:18000`，密钥不填，步骤见[用自己部署的 MAGI-2](../../docs/models.md#用自己部署的-magi-2)。
5. `./down.sh`：用完马上停。再运行 `./status.sh`，看到 `no B200 running` 才算停好。

区域、机型、出价上限、镜像、端口都能用环境变量改，见 `common.sh`。换区域时同时用 `MAGI2_BUCKET` 换一个桶名，因为默认的桶名不跟着区域变；不能用 us-east-1，`setup.sh` 建桶的写法在那里会报错。

## 不能放松的

- 安全组没有任何入站规则，服务只监听机器内部的 `127.0.0.1:8000`，连接只走 SSM 端口转发。服务本身没有密钥，所以这条是唯一的保护。`up.sh` 发现有入站规则会拒绝开机。
- 机器的角色只能读写这一个存储桶，另外带着 SSM 必需的 AWS 托管策略 `AmazonSSMManagedInstanceCore`。这个策略也能读账号里 Parameter Store 的参数，在意的话换一个专门的账号。

## 费用和耗时

| 项目                        | 实测                                                |
| --------------------------- | --------------------------------------------------- |
| B200 Spot                   | 每小时 44.63 美元（按需约 161 美元）                |
| 下载模型用的 m6idn.16xlarge | 每小时约 5.4 美元，用了 10 分钟，下载成功后自动销毁 |
| S3 存模型                   | 约 1 TB，一直收费，按 S3 标准存储计价               |
| 开机到能登录                | 2 分钟                                              |
| S3 拷到本机 NVMe            | 2 分钟                                              |
| 拉镜像                      | 8.5 分钟，和拷模型同时进行，是最慢的一步            |
| 启动服务到健康              | 2 分钟                                              |

**下载失败时，那台机器 30 分钟后自动销毁**；一直卡着、没有报错的，最多开满 3 小时。`down.sh` 只管 B200，不会停它，想早点停就到控制台手动终止名为 `magi2-test-download` 的机器。没有停就重跑 `setup.sh`，会再开一台。

合起来开机后约 13 到 15 分钟能用。想更快，先把镜像放到同区域的 ECR（还没试过）。

| 镜头（25 fps、16 步）              | 出片时间    |
| ---------------------------------- | ----------- |
| 启动后的第一条，2 秒               | 54 秒       |
| 4 秒，720p，只有文字               | 32 秒       |
| 4 秒，锁录音，1 张参考图           | 33 到 37 秒 |
| 4 秒，锁录音，3 张参考图           | 40 到 41 秒 |
| 8 秒，两人对话，锁录音，3 张参考图 | 108 秒      |

服务一次只跑一条，其余排队。显存峰值约 172 GB。

## 踩过的坑

- **启动名称对不上**：文档写 `Magi2VideoPipeline`，但 `vllm/vllm-omni:magi-2`（12 月 28 日的镜像）里叫 `Magi2BasePipeline`，照文档启动会报 `not found in diffusion model registry`。`boot-b200.sh` 会自己从镜像里查。12 月 29 日的 nightly 已改成新名称，没有实际启动过。镜像按摘要固定，换镜像后要重新跑一遍验证。
- **区域要先开通**：ap-south-2 默认关闭。没开通时，所有请求都报凭证无效，看起来像登录过期。
- **机型只在部分可用区有**：脚本会自己找一个，但只试这一个；那里没有空闲的机器就报错退出，过一会儿再试。
- **镜像可能还是解压在系统盘**：Docker 实际解压在 containerd 的目录里，只改 `data-root` 不够，做法见 [`deploy/minimax-h3/boot.sh`](../minimax-h3/boot.sh)。这里的脚本还没有改，下次开 B200 时再验证。
- **机器上没有 ffmpeg**：素材在本机处理好再传。
- **Spot 会被收回**：通常提前 2 分钟通知。机器一没，未完成和没下载的任务都没了，旧任务编号也查不到。

## 请求怎么写

接口是 OpenAI Videos 风格：`POST /v1/videos` 提交，`GET /v1/videos/{id}` 查，`GET /v1/videos/{id}/content` 下载。没完成就下载会得到 404 和一段 JSON。

**照着录音对口型**：锁住声音，只生成画面。成片音轨和原录音波形一致，两人对话时也只有说话的人张嘴。

```bash
echo 0 > keep.json
# 44.1 kHz 立体声，末尾补静音到比成片略长
ffmpeg -i voice.m4a -af apad=whole_dur=4.2 -ac 2 -ar 44100 voice.wav
curl -sS http://127.0.0.1:18000/v1/videos \
  -F size=1280x720 -F seconds=4 -F fps=25 -F num_inference_steps=16 -F seed=23 \
  -F 'prompt=The character of ref_1 stands on the platform of ref_2 and speaks in Mandarin Chinese: "末班车，还有七分钟。" The lips move in sync with every word and stay closed during the pauses.' \
  -F 'input_references=@character.jpg;type=image/jpeg' \
  -F 'input_references=@place.jpg;type=image/jpeg' \
  -F 'source_audio=@voice.wav;type=audio/wav' \
  -F 'audio_noise_mask=@keep.json;type=application/json' \
  -F 'extra_params={"first_frame":false,"reference_groups":[{"image":0},{"image":1}]}'
```

- 台词要同时写进提示词。
- 用一张图锁定第一帧：只传一张图，`extra_params={"first_frame":0}`。
- 把录音放进 `input_references` 当参考，只影响音色，不会照着念；不写台词时念出来是乱的。
- 参考图如果是 MAGI-2 用同一个种子生成的，画面会过度锐化、颜色过艳，换一个种子就好。
- 竖屏用 `size=720x1280`。

## 彻底清理

`down.sh` 只停机器。不再需要时，手动删掉名字以 `magi2-test` 开头的存储桶、角色、实例配置和安全组。删存储桶会丢掉已下载的模型。本机的 `~/.config/magi2-b200` 也可以删，里面是填好桶名的开机脚本。

## 来源

- [vLLM 博客](https://vllm.ai/blog/2026-12-29-magi2-day0)
- [B200 配方](https://github.com/vllm-project/vllm-omni/blob/main/recipes/SandAI/MAGI-2/MAGI-2-B200.md)、[请求示例](https://github.com/vllm-project/vllm-omni/blob/main/recipes/SandAI/MAGI-2/MAGI-2-requests.md)

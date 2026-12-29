# MAGI-2 量化部署调研

所有链接的读取日期都是 **2026-12-29**。没有下载权重，没有运行代码，没有租机器，也没有看过或听过生成效果。

说法分三类：**【官方】** Sand AI 公布；**【实测】** 社区或框架团队自己测的，多数只跑了一次；**【推算】** 我用公开数字算的，写明算法。没有标记的是仓库或页面上能直接看到的事实。

**决定要自己部署 MAGI-2 时**，看[在 AWS B200 上部署的步骤和脚本](../../deploy/magi2-b200/README.md)：怎么开机、连接和停机，实测的费用和耗时。没有决定之前先看下面的结论。

## 结论

1. **做漫剧直接用官方 API，不要自己部署。** 国内站 1080p 实时 0.5 元/秒、批量 0.3 元/秒，一分钟成片单次约 30 元或 18 元（不含重做）。国际站条款写明付费生成的结果可以商用，国内站条款没有核对。
2. **开源的正式版不能商用。** MAGI-2（482B）的权重 12-28 刚放出，许可证只允许非商用，公司内部试用也算商用。量化版受同样限制。要靠漫剧赚钱，得先拿到 Sand AI 的书面授权。
3. **开源版和 API 不是同一条流程。** API 有 1080p 超分，开源版没有，最高 720p。网上对 MAGI-2 的评分测的是 API，不能算到量化版头上。
4. **只想个人试玩，现在最值得用的是 NVFP4 权重 + ComfyUI-MAGI2Wrapper。** 有 RTX 4090 实测，5.2 秒 480p、12.5 帧要 12–21 分钟。需要约 290 GB 快速固态硬盘和约 60 GB 内存。
5. **想快一点用 96 GB 的 RTX PRO 6000**，同样的视频约 9 分钟，内存要大（实测用了 178 GiB 内存做缓存）。AWS 上约 0.15 美元/秒，比 API 贵，画面还更小。
6. **纯算力不一定比 API 贵。** 租国内 4090 跑 480p，推算只要 0.07–0.13 元/秒。但画面只有 480p、12.5 帧，一分钟成片要跑 2.4–4.1 小时，也不能商用。
7. **现成配音能不能逐字对口型，官方没有写明。** 这是我们最看重的一项，用之前必须先用 API 实测。

## 1. 模型本身

### 两个版本

|                | MAGI-2（正式版，最新）                                         | MAGI-2-preview                              |
| -------------- | -------------------------------------------------------------- | ------------------------------------------- |
| 发布           | 11-24 上线 API [博客][blog]；权重 12-28 更新 [模型卡][hf-full] | 2026-08 [模型卡][hf-prev]                   |
| 参数量【官方】 | 482B，每个 token 约用 27B（博客写 480B、约 28B）               | 114B，约用 6B                               |
| 结构【官方】   | 40 层，其中 36 层是混合专家；画面、声音、文字在同一个序列里    | 同类结构，另有单独的 1080p 超分模型         |
| 步数【官方】   | 16 步，不用引导（CFG）                                         | 100 步 + 超分 5 步，没有蒸馏                |
| 输出【官方】   | 540p 或 720p，12.5 或 25 帧，最长 30 秒，带立体声              | 最高 1080p，25 帧，固定 10 秒，带声音       |
| 输入【官方】   | 文生、首帧图生、参考图/视频/音频                               | 文生、图生                                  |
| 权重大小       | 965 GB                                                         | 228 GB，全套约 307 GB                       |
| 官方硬件要求   | 8 张约 240 GB 显存的卡                                         | 8 张 Hopper（H100/H200 一代）               |
| 许可证         | [MAGI 社区许可证][lic]，**只限非商用**                         | [Apache 2.0][gh-prev]，声音解码器另有许可证 |

来源：[正式版仓库][gh-full]、[Preview 仓库][gh-prev]。

“前提是否成立”：正式版确实开放了权重，但要注意三点。

- 官方明说开源版“没有单独的放大或补帧步骤” [仓库][gh-full]，而 API 版有专门的 1080p 超分，还会再次参考原图修细节 [博客][blog]。超分权重没有找到。
- 官方没说明开源权重和 API 用的是不是同一个训练阶段，**没查到**。
- 12 月初以前的社区文章和工具，说的“MAGI-2”基本都是 Preview。

### 各部分大小和显存（正式版）

| 部分                   | 文件大小【官方】 | 显存                                                                                       |
| ---------------------- | ---------------- | ------------------------------------------------------------------------------------------ |
| 主干                   | 965 GB           | 原始精度 8 卡，每卡约 146 GB【官方】                                                       |
| 文本编码器 Qwen3.5-27B | 56 GB            | 原始精度 49.30 GiB；W4A8 逐层加载 0.90 GiB【实测】[模型卡][alis-hf]                        |
| 画面编码 Wan2.2 VAE    | 2.8 GB           | 编码参考图时峰值 5.08 GiB【实测】[样片记录][alis-samples]                                  |
| 画面解码 Turbo-VAED    | 0.4 GB           | 整帧 3.48–3.96 GiB，分块 1.44 GiB（640×352）【实测，声音解码也在内】[Alissonerdx][alis-gh] |
| 声音 εar-VAE           | 0.6 GB           | 单独的数字没查到                                                                           |
| 超分                   | 没有             | —                                                                                          |

整机峰值约 195 GB，出现在第一张卡运行文本编码器时；30 秒 720p 25 帧最高约 233 GB。官方说 80 GB 和 141 GB 的卡装不下 [仓库][gh-full]。社区靠量化和卸载绕开了这个限制，见下文。

### 许可证

- **正式版**：个人学习、个人非商业创作可以免费用。任何营利组织的使用都算商用，包括内部选型、测试、评估；靠广告、引流、打赏、会员赚钱也算。不论收入多少，商用都要单独签书面协议。量化版属于“衍生模型”，一样受限。生成结果也受这些限制。见[许可证][lic]第 I.6、III、V 条。有人已经请求放开[企业内部评估][hf-d4]，页面上还没有官方答复。
- **正式版生成的内容不能拿去训练别的模型**（第 V.2 条）。
- **Preview**：主干 Apache 2.0，可以商用。声音解码器 stable-audio-open-1.0 是 [Stability AI 社区许可证][nd-hf]，商用前要另外看条款。
- **官方 API**：付费生成的结果可用于“任何合法目的，包括商业用途” [服务条款][tos] 7.3。这是国际站条款，国内站条款没有核对。

## 2. 量化方案对照

### 正式版 482B

| 方案和制作者                              | 量化了什么                                                  | 主干大小      | 显存                                                                 | 显卡和软件                                                               | 实测速度                                                       | 画质数据                                      | 功能                   | 更新  |
| ----------------------------------------- | ----------------------------------------------------------- | ------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------ | -------------------------------------------------------------- | --------------------------------------------- | ---------------------- | ----- |
| [NVFP4][m-nv]，社区 mesmertech            | 全部 BF16 矩阵                                              | 272.25 GB     | 480p 实测峰值约 12–16 GiB（4090/5090，设置不同）；720p 单步 7.66 GiB | NVIDIA Ampere 或更新，**不需要 Blackwell**；[ComfyUI-MAGI2Wrapper][wrap] | 5.2 秒 480p：4090 21分13秒，5090 29分44秒，PRO 6000 8分39秒起  | 没有和原版对比                                | 文生、图生、参考、声音 | 12-28 |
| [INT4 ConvRot][m-i4]，mesmertech          | 全部 BF16 矩阵                                              | 244.85 GB     | 同上一档，没有单独的完整实测                                         | 同上                                                                     | PRO 6000：11分01秒–11分57秒                                    | 没有对比                                      | 同上                   | 12-28 |
| [W4A8 ConvRot][m-w4]，mesmertech          | 全部 BF16 矩阵                                              | 274.98 GB     | 约 12.5–13.2 GiB                                                     | 同上                                                                     | 4090 25分32秒，5090 31分02秒，PRO 6000 8分48秒起               | 没有对比                                      | 同上                   | 12-28 |
| [INT8 ConvRot][m-i8]，mesmertech          | 全部 BF16 矩阵                                              | 485.84 GB     | PRO 6000 自动设置峰值 85.54 GiB                                      | 同上                                                                     | PRO 6000 720p：5.2 秒 39分08秒，10 秒 51分35秒                 | 没有对比                                      | 同上                   | 12-28 |
| [W4A8][alis-hf]，社区 Alissonerdx         | 376 个张量，敏感层保留原精度；另有 W4A8 文本编码器 18.25 GB | 274.98 GB     | 7.86 GiB（不缓存）–28.33 GiB                                         | [MAGI-2-ComfyUI][alis-gh]，自称支持 8–32 GB                              | 5.2 秒 **640×352**：11.5 分钟（跳步）                          | 权重误差 7.31%；没有和 BF16 比成片            | 文生、图生、参考、声音 | 12-28 |
| [RBA NVFP4][rba]，DAGroup-PKU             | 只量化专家                                                  | 298.29 GB     | 自称单张 96 GB 可跑                                                  | Blackwell；配套[引擎仓库][rba-gh]打开是 **404**                          | 没查到                                                         | 抽查权重误差约 8.2%                           | 没查到                 | 12-28 |
| FP8、MXFP8、NVFP4 专家，[vLLM-Omni][omni] | 只量化专家，加载时转换                                      | 用官方 965 GB | 8×B300：BF16 173.42，MXFP8 114.73，NVFP4 89.41 GiB/卡                | NVFP4 要 Blackwell；FP8 可用 H100/H200；8 卡                             | 见第 3 节                                                      | 平均像素误差（0–255）：NVFP4 7.23，MXFP8 2.37 | 文生、图生、参考、声音 | 12-29 |
| FP8 专家，[SGLang][sgl]                   | 只量化专家，加载时转换                                      | 用官方 965 GB | 4×H200 110.36，8×H200 114.50 GiB/卡（720p）                          | H200、B300；AMD MI355X 另有 4 位权重；驱动要兼容 CUDA 13.4               | 见第 3 节                                                      | 见下                                          | 同上                   | 12-28 |
| FP8、NVFP4，[LightX2V][lx]                | FP8：主干和文本编码器；NVFP4：专家和注意力                  | 用官方 965 GB | 8×5090 峰值 13.25 GiB/卡                                             | 8×H100 或 8×5090；另有昇腾、摩尔线程等国产卡                             | 8×5090：10 秒 720p25 用 252.25 秒，**不含声音** [测试][lx-pr2] | 没有和 BF16 比                                | 文生、图生、参考       | 12-29 |

补充说明：

- **NVFP4 要不要 Blackwell，看软件。** ComfyUI 的做法是把 4 位当存储格式，用时还原成 BF16 计算，所以 4090 也能跑，省的是硬盘读取和显存，算得不更快。vLLM-Omni 直接用 4 位计算，才需要 Blackwell。
- **5090 比 4090 慢，不是显卡的问题。** 两台机器硬盘和主机不同，作者指出 5090 那台平均利用率只有 27.5%，卡在读数据上 [基准][bench]。
- **4090 的数字不一致，都列出来。** ComfyUI 封装作者测 21分13秒 [基准][bench]；另一位用户改了读盘方式后测 [12.3 分钟][shi3z]，每步仍要读约 238 GB。封装更新后，作者推算能到 14–15 分钟，没有跑完整条。
- **Alissonerdx 的“32 GB”“16 GB”数据是在 RTX PRO 6000 上限制显存测的** [测试环境][alis-guide]，不是真的 5090 或 4060 Ti。
- LightX2V 合并到主仓库的那次提交写明“完整推理和性能还没验证” [PR][lx-pr]，252 秒来自它的开发仓库。
- vLLM-Omni 和 SGLang 的支持代码都还在未合并的 PR 里：[13235][omni-pr]、[62561][sgl-pr]。

### 画质掉多少

- **没有人对四种 ComfyUI 量化做过和原版的盲评或成片对比。** mesmertech 四个模型卡都只写“有损，可能影响质量”。
- vLLM-Omni 用同一提示词、同一种子测：两种 BF16 实现之间就差 1.44，NVFP4 差 7.23。作者写明**没有评估声音和口型** [博客][omni]。
- SGLang 的 FP8（同时开跳步）和 BF16 比，720p 的 PSNR 是 18.98–22.96 dB。这说明画面内容已经不同，不等于变差多少。
- **4 位最要当心声音。** SGLang 在 MI355X 上用 4 位权重时，720p 波形相似度从 FP8 的 0.9832 掉到 0.4133；540p 则有 0.9806 [手册][sgl]。它建议有对白时先用 BF16 做对照。
- Alissonerdx 的做法是让声音和文字部分用更高精度，理由是这些 token 的异常值大约有 35 倍 [说明][alis-gh]。

### Preview 114B

| 方案和制作者                                           | 大小          | 显存                                                     | 实测                                                                         | 画质                    | 更新  |
| ------------------------------------------------------ | ------------- | -------------------------------------------------------- | ---------------------------------------------------------------------------- | ----------------------- | ----- |
| [NVFP4][colin]，colinb83，下载最多（页面显示约 18 万） | 71.8 GB       | 常驻要 96 GB；[低显存版][lowmem] 22 GiB + 内存约 131 GiB | PRO 6000：10 秒 1080p 47 分钟；22 GiB 档约 93 分钟，作者注明没在真 5090 上跑 | 专家权重误差 8.13–8.39% | 11-28 |
| [FP8][fp8]，saaivignesh20                              | 主干约 121 GB | 2×H200 每卡 83.2 GB                                      | 10 秒 540p 50 步去噪约 4分39秒                                               | 权重误差 2.62%          | 10-20 |
| [INT8][int8]，appmana                                  | 115.5 GB      | 没查到                                                   | 模型卡写完整生成结果“待补”                                                   | 权重误差 0.73%          | 11-13 |
| [NF4、NVFP4、MXFP4][promc]，promc                      | 专家 56–61 GB | 没查到                                                   | 部分运行程序没公开                                                           | 画质评估“待定”          | 12-17 |
| [NVFP4 打包版][nd-hf]，NeuralDreamer                   | 约 108 GB     | 目标 16 GB + 内存约 128 GB                               | 完整时间没查到                                                               | 沿用 colinb83           | 12-03 |

Preview 的 8 卡量化对比 [feifeibear][feif]【实测】：FP8 提速 1.20 倍，肉眼接近无损；NVFP4 加 4 位注意力提速 2.00 倍，有轻微颗粒。

**不建议再投入 Preview。** 它要 100 步，只能做 10 秒，用户反馈[动作混乱、画质差][prev-d11]，也有人反馈已被 MiniMax H3 超过。

### 没找到的格式和框架

| 对象                             | 情况                                                                                      |
| -------------------------------- | ----------------------------------------------------------------------------------------- |
| 官方量化权重                     | 没有找到                                                                                  |
| GGUF（主干）                     | 没有找到，只有[功能请求][gguf]。文本编码器有 GGUF，封装支持                               |
| NF4、AWQ、SVDQuant（正式版主干） | 没有找到。AWQ、GPTQ 只用于文本编码器                                                      |
| Diffusers                        | 没搜到 MAGI-2 的 PR 或 issue                                                              |
| ComfyUI 本体                     | 只有调用云端 API 的[节点][comfy-api]；本地运行有人[提过需求][comfy-req]，目前靠第三方节点 |
| xDiT                             | Preview 已[合并][xdit]；正式版没查到                                                      |
| FastVideo                        | Preview 的 [PR][fastv] 还开着                                                             |
| WanGP                            | [README][wangp] 只写明支持 Preview：8 GB 显存 + 96 GB 内存                                |
| TensorRT、TorchAO、Nunchaku      | 官方仓库没搜到相关内容                                                                    |

名字陷阱：[GEHIRNS/magi-2.0-9.5B][gehirns] 是一个文字模型的 GGUF，和 MAGI-2 视频模型无关。

## 3. 省显存和提速的办法

| 办法               | 能否和量化一起用   | 实测效果                                                                                                                           | 代价                                                        |
| ------------------ | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| 从硬盘逐层读权重   | 能，单卡方案都靠它 | 720p 单步峰值压到 7.66 GiB [模型卡][m-nv]                                                                                          | 每步读约 240 GB，速度由硬盘决定                             |
| 内存、显存缓存权重 | 能                 | PRO 6000 第一步填满 178 + 74 GiB 缓存用 156.6 秒，之后每步 22.2 秒 [基准][bench]                                                   | 需要大内存                                                  |
| 分块解码           | 能                 | 解码从 3.96 降到 1.44 GiB [Alissonerdx][alis-guide]                                                                                | 影响很小                                                    |
| 跳步缓存           | 能                 | W4A8 下 13.1 降到 8.1 分钟，与不跳步的同一量化版比 PSNR 28.20 dB [Alissonerdx][alis-gh]；LightX2V 跳 6 步快 1.60 倍 [测试][lx-pr2] | 快速动作的轮廓会变软（[Higgsfield][higgs]），对白可能受影响 |
| 稀疏注意力         | 能                 | 8×PRO 6000 + NVFP4：4 秒文生从 128.97 降到 79.32 秒 [vLLM][omni]                                                                   | 画面会变，该例 SSIM 0.677；多参考时有的卡反而更慢           |
| 一次生成多条       | 能                 | 10 条 640×352 共 48.5 分钟，平均 4.8 分钟一条 [Alissonerdx][alis-gh]                                                               | 分辨率低，要等整批完成                                      |
| 先 540p 再 720p    | 能                 | 端到端快 1.63 倍，再加补帧快 2.27 倍 [LightX2V][lx-blog]                                                                           | 只做了一个小实验                                            |
| 少步蒸馏           | —                  | 正式版没有找到；原版已是 16 步。Preview 有[实验性 8 步 LoRA][distill]                                                              | 作者写明不等于原版质量                                      |
| 多卡并行           | 能                 | 见下表                                                                                                                             | 要 4 或 8 卡，内存约 1 TB                                   |

**叠加效果有实测的例子**：8×H200，10 秒 720p25，BF16 269.03 秒 → FP8 加跳步 178.96 秒 → 再加稀疏注意力 115.54 秒 [SGLang][sgl]。各项倍数不能直接相乘，稀疏注意力还会让权重预读跟不上 [vLLM][omni]。

多卡实测（都是 720p、25 帧、16 步，不含加载）：

| 机器           | 方案                       | 视频        | 用时              | 来源                |
| -------------- | -------------------------- | ----------- | ----------------- | ------------------- |
| 8×B300         | NVFP4 专家                 | 10 秒       | 111.58 秒         | [vLLM][omni]        |
| 8×B200         | BF16 + MXFP8 注意力 + 跳步 | 10 秒       | 74–90 秒          | [Higgsfield][higgs] |
| 8×H200         | FP8 + 跳步                 | 10 秒       | 178.96 秒         | [SGLang][sgl]       |
| 4×H200         | FP8 + 跳步                 | 10 秒       | 360.93 秒         | [SGLang][sgl]       |
| 8×H100         | FP8                        | 4 / 10 秒   | 62.16 / 263.30 秒 | [vLLM][omni]        |
| 8×RTX PRO 6000 | NVFP4 专家                 | 4 秒        | 128.97 秒         | [vLLM][omni]        |
| 8×RTX 5090     | NVFP4                      | 10 秒，无声 | 252.25 秒         | [LightX2V][lx-pr2]  |

SGLang 写明 RTX PRO 6000 “没有验证过的配置”，vLLM-Omni 则测过 8 卡，两边不冲突，但要选后者。

## 4. 按显存选

都指正式版、单卡、只能非商用。5 秒请求实际输出 65 帧，即 5.2 秒。

| 显存                     | 建议                                             | 5 秒视频多久                                                                           | 把握 |
| ------------------------ | ------------------------------------------------ | -------------------------------------------------------------------------------------- | ---- |
| 16 GB                    | mesmertech NVFP4 + ComfyUI-MAGI2Wrapper，480p    | **没有完整实测。** RTX 5080 只跑了两步，作者据此推算 16 步去噪 19.9 分钟 [基准][bench] | 低   |
| 24 GB                    | 同上                                             | RTX 4090 **实测 12.3–21.2 分钟**，480p、12.5 帧                                        | 较高 |
| 32 GB                    | 同上；内存有 96 GB 以上可以试 Alissonerdx W4A8   | RTX 5090 **实测 29分44秒**（那台硬盘供数慢）；W4A8 11.5 分钟是 640×352，且是模拟 32 GB | 中   |
| 48 GB                    | 同 32 GB，把更多权重放进显存                     | **没查到实测**，不推算                                                                 | 低   |
| 96 GB                    | NVFP4 或 W4A8 出 480p；要 720p 用 INT8           | PRO 6000 **实测**：480p 8分39秒–10分17秒；720p、12.5 帧 INT8 39分08秒                  | 较高 |
| 80 GB 单卡（H100、A100） | 没有推荐方案                                     | **没查到正式版单卡实测**                                                               | 低   |
| 8 卡，每卡 80 GB 以上    | H100/H200 用 FP8，PRO 6000 用 vLLM-Omni 的 NVFP4 | 4 秒 720p25：8×H100 62 秒，8×PRO 6000 129 秒                                           | 较高 |

先看硬盘和内存，再看显卡。4 位主干约 250–290 GB，内存装不下就每步重读。实测 4090 机器的硬盘有效读速约 5.3 GB/s [shi3z][shi3z]。放在网络盘上会慢很多：封装作者按两步测试推算，网络盘约 48 分钟，本地 NVMe 约 14–15 分钟 [基准][bench]。

## 5. 成本

### 租用价

| 机器                                          | 价格                                | 来源                                                           |
| --------------------------------------------- | ----------------------------------- | -------------------------------------------------------------- |
| AWS g7e.8xlarge，1×RTX PRO 6000，256 GiB 内存 | 5.268 美元/时                       | AWS 按需价，美东（弗吉尼亚），12-28 发布 [价格数据][aws-price] |
| AWS g7e.48xlarge，8×RTX PRO 6000              | 33.144 美元/时                      | 同上                                                           |
| AWS p5en.48xlarge，8×H200                     | 63.296 美元/时                      | 同上                                                           |
| AWS p6-b300.48xlarge，8×B300                  | 142.416 美元/时                     | 同上                                                           |
| 国内 RTX 4090 24 GB                           | 1.87–2.15 元/时                     | [Featurize][feat]、[优云智算][compshare]                       |
| 国内 RTX 5090 32 GB                           | 2.9–3.32 元/时                      | [OpenBayes][openbayes]、[优云智算][compshare]                  |
| 国内 RTX PRO 6000 96 GB                       | 6.19 元/时起（当时售罄）；8 元/时起 | [Featurize][feat]、[OpenBayes][openbayes]                      |

AutoDL 的公开文档只写“以网站现价为准”，没查到价格。

### 每秒视频多少钱【推算】

算法：每小时租金 × 生成秒数 ÷ 3600 ÷ 视频秒数。假设机器一直在跑，**不含**下载、加载、硬盘、空闲和重做。实测机器和租用机器不同，国内机器的硬盘速度没有核对，所以只能看数量级。

| 方案                                                  | 画面              | 每秒                          | 一分钟成片，单次                 |
| ----------------------------------------------------- | ----------------- | ----------------------------- | -------------------------------- |
| **官方 API，国内站** [价格][cn-price]                 | **1080p，25 帧**  | **0.5 元；批量 0.3 元**       | **30 元；18 元**                 |
| 官方 API，国际站 [价格][us-price]                     | 1080p，25 帧      | 0.08 美元；批量 0.05 美元     | 4.8；3 美元                      |
| [WaveSpeed][ws]、[fal][fal]                           | 1080p             | 0.08 美元起；0.10 美元        | 4.8；6 美元                      |
| 国内 4090，NVFP4（12.3–21.2 分钟/条）                 | 480p，12.5 帧     | 0.07–0.13 元（按 1.87 元/时） | 4.4–7.6 元，要跑 2.4–4.1 小时    |
| 国内 8×5090，NVFP4                                    | 720p，25 帧，无声 | 0.16–0.19 元                  | 10–11 元，8 卡整机能否租到没核对 |
| AWS g7e.8xlarge，NVFP4（8分39秒/条）                  | 480p，12.5 帧     | 0.146 美元                    | 8.8 美元                         |
| AWS g7e.8xlarge，INT8（10 秒/条）                     | 720p，12.5 帧     | 0.45 美元                     | 27 美元                          |
| AWS g7e.48xlarge，NVFP4（4 秒/条，开/不开稀疏注意力） | 720p，25 帧       | 0.18–0.30 美元                | 11–18 美元                       |
| AWS p5en，FP8 + 跳步（10 秒/条，开/不开稀疏注意力）   | 720p，25 帧       | 0.20–0.31 美元                | 12–19 美元                       |
| AWS p5en，FP8 + 跳步                                  | 540p，12.5 帧     | 0.032 美元                    | 1.9 美元，但整机起步 63 美元/时  |

**怎么看**：表里的 AWS 8 卡机型做 720p、25 帧，价格是官方 API 的 2–4 倍，画面还更小。国内租卡的算力费可以比 API 低，但分辨率低、要自己维护，而且不能商用。我们的量不大，不值得。

和准备接的模型比：[MiniMax H3](minimax-api.md) 768P 是 0.5 元/秒、直接出 2K 是 0.8 元/秒，MAGI-2 官方 API 用 0.5 元/秒就给 1080p；[HappyWan](video-model-apis.md) 标准版 1080P 是 5 秒 6 元，即 1.2 元/秒。这里只比价格，画质和一致性都没有对比过。

## 6. 适不适合我们

| 需要                 | MAGI-2 的情况                                                                                                                                                                                     | 判断                   |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| 角色、地点跨镜头一致 | 开源版最多 50 图、10 视频、10 音频，按 `ref_1` 引用 [仓库][gh-full]；API 最多 10 图、5 视频、5 音频，合计 20 个 [文档][us-api]。量化版的参考功能有两组社区样片 [样片记录][alis-samples]，没有打分 | 能力对得上，要实测     |
| 按现成配音对口型     | 官方只说模型会自己生成对白并对上口型 [博客][blog]，音频可作参考。**没有写明会照着传入的配音逐字念**                                                                                               | **没说清，最大的风险** |
| 竖屏、横屏           | 9:16 和 16:9 都支持。开源版 720×1280、1280×720；API 1080p                                                                                                                                         | 满足                   |
| 一分钟一集           | 单次 4–30 秒（API），可在一次生成里写多个镜头和时间点 [提示词指南][guide]                                                                                                                         | 满足，要拼接           |
| 写实                 | 盲评得分：文生 1149、第 14 名 [AA 文生][aa-t2v]，图生 1156、第 7 名 [AA 图生][aa-i2v]。**按价格看测的是 API 版**                                                                                  | 可用，不是最强         |
| 动漫                 | 官方承认中远景 2D 动画的局部动作会“过于平滑” [博客][blog]。一家第三方站点的同图测试里，MAGI-2 的动漫镜头[跑出了额外的切镜，背景也漂了][mf-bench]；该站卖 MAGI-2 服务，只有一个样本                | 偏弱，要重点测         |

两条可以试的对口型路线：

1. **API**：把配音作为参考音频，提示词写明由谁说、说什么、几秒开始。看是否漏字、改词、串人。
2. **自部署**：vLLM-Omni 有实验性的“保留原声”功能，把传入的声音锁住，只生成画面 [PR][omni-pr]。它保证声音原样保留，没有保证口型对得上。需要多卡，而且不能商用。

**建议**：把 MAGI-2 官方 API 列为候选供应商，用动漫、写实各一段单人和双人配音实测。通过再接，不为它搭 GPU 环境。

## 7. 坑

**安装和运行**

- `transformers` 必须是 5.17 版：官方和 Alissonerdx 锁定 `5.17.0`，封装允许 5.17.x。容易和 ComfyUI 其他节点冲突，要用单独环境 [说明][alis-guide]。
- 驱动：官方环境是 PyTorch 2.9 + CUDA 13.0 [仓库][gh-full]，Preview 的移植版写明驱动要 580 或更新 [说明][lowmem]，SGLang 要兼容 CUDA 13.4。封装只要求 PyTorch 2.8 以上，没写最低驱动。
- cuDNN 低于 9.15 时，解码会爆显存 [仓库][gh-full]。
- 4 位主干加配套文件要留约 290 GB，从官方原版自己转换要约 1 TB。
- 单卡每步读约 240 GB，一条视频读约 3.9 TB [基准][bench]。对硬盘寿命的影响没有数据。
- 6 GB、8 GB 显卡的完整生成作者写明没验证，“8 GB 能跑”只是限制显存跑了一步。Windows 的 GPU 路径，封装作者也没测过 [封装][wrap]。
- 同一种子也不保证每次结果相同 [基准][bench]。
- 短提示词效果差。官方推荐先用大模型扩写，默认会把提示词和首帧发给外部接口，不设密钥就不发 [仓库][gh-full]。
- 4090 实测的那条视频，声音偏小（平均 −34.6 dB），作者说还没听过 [shi3z][shi3z]。

**真实反馈还很少。** 权重公开才一天，正式版官方仓库没有看到 issue，两个 ComfyUI 节点仓库合计只看到一条提问，问的正是 5090 要跑多久 [issue][wrap-i1]。模型页的讨论主要是[求小模型][hf-d1]。Preview 的反馈见第 2 节。

**文件和代码安全**

- 正式版主干、画面解码器和各家量化主干都是 safetensors，本身不含可执行代码。
- **两个配套文件不是**：`Wan2.2_VAE.pth` 和 `ear_vae_44k.pyt` 是 PyTorch 旧格式，加载方式不当可以执行代码。官方代码读 εar-VAE 时用了 `weights_only=False` [代码][ear-code]；mesmerlord 的封装用的是更安全的 `weights_only=True`，也关掉了 `trust_remote_code`。
- **都要运行仓库自带的代码。** 普通 ComfyUI 和官方加载器读不了这些量化文件，必须装第三方节点，等于让它在你的电脑上执行任意 Python。
- **社区权重能信到什么程度**：mesmertech 和 Alissonerdx 写明了来源、格式和测试条件，可信度较好；但都是一两天内的个人作品，没有第三方复核。RBA 的引擎仓库打不开，先不要用。
- 真要试：放进没有密钥、不连内网的独立机器或容器，固定提交号，不要用 `latest`，并从 Qwen、Wan、earlab 的原始仓库下载配套文件。

## 没查到的

- 量化版和原版的盲评，口型准确率，动漫画质对比。
- 48 GB 单卡、80 GB 单卡的正式版实测。
- 开源权重和 API 版是否为同一个训练阶段，1080p 超分会不会开源。
- 商用授权的价格。
- 官方技术报告，博客只说“随后发布”。

[blog]: https://sand.ai/blog/magi-2
[gh-full]: https://github.com/SandAI-org/MAGI-2
[gh-prev]: https://github.com/SandAI-org/MAGI-2-preview
[hf-full]: https://huggingface.co/sand-ai/MAGI-2
[hf-prev]: https://huggingface.co/sand-ai/MAGI-2-preview
[hf-d1]: https://huggingface.co/sand-ai/MAGI-2/discussions/1
[hf-d4]: https://huggingface.co/sand-ai/MAGI-2/discussions/4
[prev-d11]: https://huggingface.co/sand-ai/MAGI-2-preview/discussions/11
[lic]: https://github.com/SandAI-org/MAGI-2/blob/main/LICENSE
[ear-code]: https://github.com/SandAI-org/MAGI-2/blob/bb7cae9e853ea0e598c585470ec6cc4bbeffaffe/inference/model/ear_vae.py#L323
[tos]: https://sand.ai/terms-of-service/
[guide]: https://sand.ai/resource/magi-2-prompt-guide/
[cn-price]: https://platform.sandai.cn/docs/model-pricing/
[us-price]: https://platform.sand.ai/docs/model-pricing/
[us-api]: https://platform.sand.ai/docs/api-reference/
[ws]: https://wavespeed.ai/models/sand-ai/magi-2/text-to-video
[fal]: https://fal.ai/models/sand-ai/magi-2/text-to-video
[wrap]: https://github.com/mesmerlord/ComfyUI-MAGI2Wrapper
[wrap-i1]: https://github.com/mesmerlord/ComfyUI-MAGI2Wrapper/issues/1
[bench]: https://github.com/mesmerlord/ComfyUI-MAGI2Wrapper/blob/main/BENCHMARKS.md
[m-nv]: https://huggingface.co/mesmertech/MAGI-2-NVFP4
[m-i4]: https://huggingface.co/mesmertech/MAGI-2-INT4-ConvRot
[m-w4]: https://huggingface.co/mesmertech/MAGI-2-W4A8-ConvRot
[m-i8]: https://huggingface.co/mesmertech/MAGI-2-INT8-ConvRot
[alis-hf]: https://huggingface.co/Alissonerdx/MAGI-2-ComfyUI
[alis-gh]: https://github.com/alisson-anjos/MAGI-2-ComfyUI
[alis-guide]: https://huggingface.co/Alissonerdx/MAGI-2-ComfyUI/blob/main/QUANTIZATION_AND_GUIDE.md
[alis-samples]: https://github.com/alisson-anjos/MAGI-2-ComfyUI/blob/main/SAMPLES.md
[rba]: https://huggingface.co/DAGroup-PKU/RBA-MAGI-2-NVFP4
[rba-gh]: https://github.com/AI4AI-for-Anything/RBA-fast-magi-2
[shi3z]: https://github.com/shi3z/magi2-4090
[omni]: https://vllm.ai/blog/2026-12-29-magi2-day0
[omni-pr]: https://github.com/vllm-project/vllm-omni/pull/13235
[sgl]: https://github.com/sgl-project/sglang/pull/62569
[sgl-pr]: https://github.com/sgl-project/sglang/pull/62561
[lx]: https://github.com/ModelTC/LightX2V/blob/main/scripts/magi2/README.md
[lx-pr]: https://github.com/ModelTC/LightX2V/pull/1913
[lx-pr2]: https://github.com/ModelTC/LightX2V-MG/pull/2
[lx-blog]: https://light-ai.top/LightX2V-BLOG/posts/MAGI-2-Inference-Optimization/
[higgs]: https://github.com/higgsfield-ai/MAGI-2
[colin]: https://huggingface.co/colinb83/MAGI-2-preview-NVFP4
[lowmem]: https://github.com/Colnb83/MAGI-2-preview-lowmem
[fp8]: https://huggingface.co/saaivignesh20/MAGI-2-preview-FP8
[int8]: https://huggingface.co/appmana/MAGI-2-preview-int8
[promc]: https://huggingface.co/promc/MAGI-2-preview-quantized
[nd-hf]: https://huggingface.co/NeuralDreamer/MAGI-2-Preview-NVFP4-Comfy
[feif]: https://github.com/feifeibear/MAGI-2-Preview-Quant
[distill]: https://huggingface.co/feifeibear/MAGI-2-Preview-Distill-LoRA
[gehirns]: https://huggingface.co/GEHIRNS/magi-2.0-9.5B
[gguf]: https://github.com/city96/ComfyUI-GGUF/issues/501
[comfy-api]: https://github.com/Comfy-Org/ComfyUI/pull/18030
[comfy-req]: https://github.com/Comfy-Org/ComfyUI/issues/18006
[xdit]: https://github.com/xdit-project/xDiT/pull/1083
[fastv]: https://github.com/hao-ai-lab/FastVideo/pull/2140
[wangp]: https://github.com/deepbeepmeep/Wan2GP
[aws-price]: https://b0.p.awsstatic.com/pricing/2.0/meteredUnitMaps/ec2/USD/current/ec2-ondemand-without-sec-sel/US%20East%20(N.%20Virginia)/Linux/index.json
[feat]: https://www.featurize.cn/vm/available
[compshare]: https://www.compshare.cn/
[openbayes]: https://openbayes.com/pricing
[aa-t2v]: https://artificialanalysis.ai/video/leaderboard/text-to-video
[aa-i2v]: https://artificialanalysis.ai/video/leaderboard/image-to-video
[mf-bench]: https://github.com/magi2free-labs/magi2-benchmarks

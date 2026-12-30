# 自己部署的 MiniMax H3 调研

读取文档和源码的日期是 **2026-12-30**。标着【实测】的，是当天在真的机器上用真的模型试过的；其余来自 vLLM-Omni 的公开文档和源码。官方接口见[另一份](minimax-api.md)，自己部署的 MAGI-2 见[这一份](magi-2-self-hosted.md)。

## 结论

1. **锁住录音能真的对口型**【实测】：成片的声音和录音相关 0.98，延迟 0 毫秒，两句之间的停顿会闭嘴，动漫脸也行。
2. **没有锁录音时，它会把提示词里的中文念出来**【实测】：一个没有台词的镜头，提示词写明没有人说话、中文不要念，它还是念了“二十四岁，黑色长直……”。所以有录音就锁录音，没有就锁一段静音。**提示词里一个中文字都没有时例外**：不用锁，它会照着写的拍出打斗声和环境声，见“声音”。
3. **画面照着中文走**【实测】：站位、转头、推近、眼里有泪光都照做，两个人和地点都保持得住，所以主人写的不用翻译。复杂的打斗另外写一份英文更准，见“提示词”。
4. **H3-Image 出图可以直接用**【实测】：三视图照底图分成三格，换了衣服还是同一个人；照着改一处、换颜色，别的地方看不出变化；地点的全景照着作品的画风。一张 2K 的约 8 到 15 秒，带的参考图越多越慢。
5. 草稿一条 5 秒的约 80 到 90 秒，一种尺寸的第一条约 165 秒；定稿一条 5 秒、4 张参考图的约 8 分钟，用两张卡【实测】。一次做一条。

定稿只试过一条锁住录音的，口型、延迟和结尾都和草稿一样好，景别也更听话。别的都是用草稿试的。

## 许可

H3 和 H3-Image 的开源权重**不授权在美国、欧盟、英国和韩国使用**，生成出来的内容也不能在这些地方用，见 [H3 的许可协议](https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/LICENSE)和 [H3-Image 的许可协议](https://huggingface.co/MiniMaxAI/MiniMax-H3-Image/blob/main/LICENSE)。

## 视频

### 两种权重

|                       | FastH3 Omni（草稿）  | 原版 H3 的 Ref2VA（定稿） |
| --------------------- | -------------------- | ------------------------- |
| `num_inference_steps` | 8，写别的会被拒绝    | 50                        |
| `flow_shift`          | 固定，写别的会被拒绝 | 12                        |
| studio 里的模型       | “自部署 H3（草稿）”  | “自部署 H3（定稿）”       |

接口一样，一台机器一次只能放一种。studio 把它们做成两个能分开选的模型，不自动换：快慢和画质差很多，候选、批准和生成记录上都要写明是哪一种。机器上是哪一种看 `GET /v1/models` 的名称，对不上时提交之前就说，而且不会交上去。名称就是启动时写的路径，例如 `/m/FastH3-Omni`、`/m/H3/Ref2VA`【实测】，会随部署变，认不出来时照选的来。

### 接口

和 MAGI-2 一样直接连 vLLM-Omni：`GET /health`，`POST /v1/videos`，`GET /v1/videos/{id}`，`GET /v1/videos/{id}/content`，`DELETE /v1/videos/{id}`。建任务的表单：

| 字段                                | 填什么                                                                                                      |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `prompt`                            | 见下面的“提示词”                                                                                            |
| `size`、`fps`                       | `1344x768` 或 `768x1344`，24                                                                                |
| `num_inference_steps`、`flow_shift` | 见上面。FastH3 不写 `flow_shift`                                                                            |
| `seed`                              | 每次换一个新的                                                                                              |
| `input_references`                  | 参考图，可以重复，1 到 9 张，先后就是 `<Picture 1>`、`<Picture 2>` 的先后                                   |
| `extra_params`                      | `{"task":"ref2va","duration":秒数,"audio_flow_shift":3}`，锁录音时加 `"audio_mode":"lock_source"`           |
| `audio_reference`                   | 锁录音时才有：`{"audio_url":"data:audio/wav;base64,…"}`，普通的文字字段，只收一段。提示词里不写 `<Audio 1>` |

要留意的：

- **录音不能超过 1 MB。** `audio_reference` 是文字字段，不是文件；服务器用 Starlette 读表单，一个文字字段默认最多 1 MB，超过就是 400。48 kHz 的录音写成 Base64，约 8 秒就会超过。所以改用 32 kHz（成片的声音也是 32 kHz），更长的用 24 kHz，15 秒也装得下。
- **帧数往上取整到 17 的倍数加 5。** 5 秒是 124 帧（5.17 秒）【实测】，6 秒是 158 帧（6.58 秒），13 秒多出 0.67 秒。所以检查收到的文件时，和取整之后的时长比，不和请求的比；多出来的由成片裁掉。
- **回答里的 `seconds` 不能用**：时长写在 `extra_params` 里，`seconds` 总是默认的 4【实测】。看 `duration_s` 或 `num_frames`，没有就按请求的。`inference_time_s` 包含排队，不是出片的时间。
- **提示词的换行要原样发。** JavaScript 的 `FormData` 会把文字里的换行都换成 `\r\n`，所以表单自己拼（`toMultipart`）。

### 声音

- 锁住录音时，成片的声音是模型从录音重建出来的，不是原来的文件。用视频里的声音还是换回原录音，照原来的规矩由 `heard_voices` 比过再定（[ADR 0004](../adr/0004-voice-before-picture.md)）。
- 录音直接放在成片的声音轨上，不会推迟【实测】，所以不像 MAGI-2 那样提醒把镜头加长。
- **录音要自己补静音，补到比成片长。** 文档说不够长的由服务器补，实际上多出来的那 0.17 秒是一下杂音【实测】。帧数往上取整，最多多出 0.67 秒，所以补 0.7 秒。
- **整段没有台词、动作用英文写的，不锁声音**【实测，FastH3】：打斗的一条，脚步、挥棒的风声、相碰和碎石都有，平均 -19.9 分贝，没有人说话；两个镜头的安静场景只有很轻的风声，-48.9 分贝，也没有人说话。同样的动作换成中文，整段都在念那段动作，写明“不要念”也没用。所以提示词里 `<d>` 外面不能剩下一个中文字：人物、地点和画风只靠参考图，光线、站位和机位写在英文里，提交之前程序再查一遍。
- 做好之后后台听一遍里面有没有人说话，见 [ADR 0004](../adr/0004-voice-before-picture.md)。
- **别的没有录音的锁一段静音**，代价是没有环境声。台词只有模拟的提示音时也一样，出来的没有声音，人物基本不开口【实测】，提交之前写明。

### 提示词

照官方的[六段格式](https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/docs/VIDEO_PROMPT_WRITING_GUIDE_ref_en.md)写：`subject_definitions`、`summary`、`retention_analysis`、`detailed_description`、`overall_soundscape`、`non_diegetic_music`。每个人和地点是一个 `<Subject N>`，写明照哪几张 `<Picture N>`；台词写成 `<d>[Chinese] …</d>`，说话的人写 `(S1)`、`(S2)`，编号按开口的先后。

**主人写的画面、外貌和语气直接用中文，不翻译成英文。** 程序写的说明都是英文，景别、运镜、画风这些固定的选项也用英文。官方要求全部用英文，没有照做，理由：

- 翻译要另外请语言模型，会花钱、会等，译错了主人看不出来。现在的提示词由程序拼出，能逐项核对（[ADR 0009](../adr/0009-prompts-are-assembled-from-shot-fields.md)），翻译之后就核对不了。
- 官方说 `<d>` 外面写别的语言，可能会被念出来，实际上真的会。锁住一条声音之后模型不再生成声音，就念不出来了。
- 画面照着中文做得很准，翻译带不来别的好处。

**镜头可以另外有一份英文的拍摄说明**，由 agent 或者主人写，和中文放在一起，中文改了就标成对不上，不会拿去拍。写了的镜头用它，不用中文的画面。有台词的段照样锁录音，用同一段录音、同一个种子，英文和中文各拍一条，一共比了两组【实测，FastH3】：

- 声音没有差别，和录音都是 0.98 到 0.99 像。
- 画面是英文的准：写了的黑铁棒和黄昏的光都在；中文的一组里没有铁棒，另一组换成了木棍，光也没有照着写。
- 口型只有一组能看，两条的嘴都跟着话张合，看不出英文的更差。只是每秒看 6 帧，没有量过同步。另一组写的台词和录音不是同一句话，两条都没有张嘴，不能算。

台词的字不改，只理标点：省略号和破折号换成逗号，去掉波浪号和表情，因为官方说这些可能会念错。

### 参考视频：灰色小人的 3D 动画

同一个 5 秒的打斗镜头，用草稿各出一条【实测】：带着一段灰色小人的 3D 动画（`input_references` 里多一个 `video/mp4`），动作、时间、站位和镜头逐帧对得上，没有带进灰色的方块；不带的，动作按秒写细了也比平常好很多，但是站位和镜头由它自己发挥。studio 里管这段动画叫白模，见 [ADR 0028](../adr/0028-previz-code-runs-in-an-interpreter.md)。

## 图片（H3-Image）

和做视频的是**两个服务、两个端口**，可以只开一个，studio 里也是两个供应商，各填各的地址。

- 没有任务编号，一次请求直接返回结果。studio 只用 `POST /v1/images/edits`：出图总是照着一张图画，三视图照着底图，地点照着画风，所以用不到只有文字的 `/v1/images/generations`。
- 表单：重复的 `image` 文件 1 到 16 张、`prompt`、`size`、`seed`、`response_format=b64_json`，结果在 `data[0].b64_json`。步数固定 6，不收反向提示词，`n` 只能是 1，都不写。
- 用的尺寸 2496x1664（三视图）、2720x1536、1536x2720 都在它建议的几种里，不会再缩放一次。
- 提示词和官方的一样直接用中文拼，“不要出现的”也写在里面。只把“图1”换成开源权重认的 `<Picture 1>`，存下来的就是换好之后的。官方的接口会改写提示词，这个不会。
- **画的时候断开就是没有了**：没有编号，找不回来。不收钱，所以直接算没有画成，请人再出一次，不标成“状态不明”让人去核对，也不自动再交。后台中途停了也一样。
- 提交之前先看 `/health` 和 `/v1/models`。没有开的先排着，30 分钟之内开好就自动接着画。

## 没有验证的

- 定稿不锁声音时的样子：表单和提示词与草稿一样，没有单独试。
- 定稿在没有录音时的样子：照草稿的做法锁一段静音，没有单独试。
- 几个人轮流说话，锁住录音之后会不会每一句都由对的人开口。
- 一段里有几个镜头、中间要切镜的。
- 超过 7 秒的。

## 来源

- [MiniMax-H3 的部署和请求](https://github.com/vllm-project/vllm-omni/blob/main/recipes/MiniMaxAI/MiniMax-H3.md)、[FastH3 Omni](https://github.com/vllm-project/vllm-omni/blob/main/recipes/FastVideo/FastH3-Omni.md)
- [Videos API](https://github.com/vllm-project/vllm-omni/blob/main/docs/serving/videos_api.md)、[Image Edit API](https://github.com/vllm-project/vllm-omni/blob/main/docs/serving/image_edit_api.md)、[H3-Image 的部署和请求](https://github.com/vllm-project/vllm-omni/blob/main/recipes/MiniMaxAI/MiniMax-H3-Image-H200.md)
- 源码：`vllm_omni/diffusion/models/minimax_h3` 里的 `fasth3.py`、`time_request.py`，`vllm_omni/entrypoints/openai` 里的 `serving_video.py`、`protocol/videos.py` 和 `video/generation/helpers.py`

# 自己部署的 MiniMax H3 调研

读取文档和源码的日期是 **2026-12-30**。标着【实测】的，是在真的机器上用真的模型试过的；其余来自 vLLM-Omni 的公开文档和源码，还没有验证。官方接口见[另一份](minimax-api.md)，自己部署的 MAGI-2 见[这一份](magi-2-self-hosted.md)。

## 许可

H3 和 H3-Image 的开源权重**不授权在美国、欧盟、英国和韩国使用**，生成出来的内容也不能在这些地方用，见 [H3 的许可协议](https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/LICENSE)和 [H3-Image 的许可协议](https://huggingface.co/MiniMaxAI/MiniMax-H3-Image/blob/main/LICENSE)。

## 视频

### 两种权重

|                       | FastH3 Omni（草稿）    | 原版 H3 的 Ref2VA（定稿） |
| --------------------- | ---------------------- | ------------------------- |
| `num_inference_steps` | 8，写别的会被拒绝      | 50                        |
| `flow_shift`          | 固定，写别的会被拒绝   | 12                        |
| studio 里的模型       | “自部署 H3（草稿）”    | “自部署 H3（定稿）”       |

接口一样，一台机器一次只能放一种。studio 把它们做成两个能分开选的模型，不自动换：快慢和画质差很多，候选、批准和生成记录上都要写明是哪一种。机器上是哪一种看 `GET /v1/models` 的名称，对不上时提交之前就说，而且不会交上去。名称是部署时的路径，可以随便起，认不出来时照选的来。

### 接口

和 MAGI-2 一样直接连 vLLM-Omni：`GET /health`，`POST /v1/videos`，`GET /v1/videos/{id}`，`GET /v1/videos/{id}/content`，`DELETE /v1/videos/{id}`。建任务的表单：

| 字段                                   | 填什么                                                                                                         |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `prompt`                               | 见下面的“提示词”                                                                                               |
| `size`、`fps`                          | `1344x768` 或 `768x1344`，24                                                                                   |
| `num_inference_steps`、`flow_shift`    | 见上面。FastH3 不写 `flow_shift`                                                                               |
| `seed`                                 | 每次换一个新的                                                                                                 |
| `input_references`                     | 参考图，可以重复，1 到 9 张，先后就是 `<Picture 1>`、`<Picture 2>` 的先后                                      |
| `extra_params`                         | `{"task":"ref2va","duration":秒数,"audio_flow_shift":3}`，锁录音时加 `"audio_mode":"lock_source"`              |
| `audio_reference`                      | 锁录音时才有：`{"audio_url":"data:audio/wav;base64,…"}`，普通的文字字段，只收一段。提示词里不写 `<Audio 1>`    |

要留意的：

- **录音不能超过 1 MB。** `audio_reference` 是文字字段，不是文件；服务器用 Starlette 读表单，一个文字字段默认最多 1 MB，超过就是 400。48 kHz 的录音写成 Base64，约 8 秒就会超过。所以改用 32 kHz（成片的声音也是 32 kHz），更长的用 24 kHz，15 秒也装得下。
- **帧数往上取整到 17 的倍数加 5。** 5 秒是 124 帧（5.17 秒），6 秒是 158 帧（6.58 秒），13 秒多出 0.67 秒。所以检查收到的文件时，和取整之后的时长比，不和请求的比；多出来的由成片裁掉。
- **回答里的 `seconds` 不能用**：时长写在 `extra_params` 里，`seconds` 总是默认的 4。看 `duration_s` 或 `num_frames`，没有就按请求的。
- **提示词的换行要原样发。** JavaScript 的 `FormData` 会把文字里的换行都换成 `\r\n`，所以表单自己拼（`toMultipart`）。

### 声音

- 锁住录音时，成片的声音是模型从录音重建出来的，不是原来的文件。用视频里的声音还是换回原录音，照原来的规矩由 `heard_voices` 比过再定（[ADR 0004](../adr/0004-voice-before-picture.md)）。
- 录音直接放在成片的声音轨上，从头到尾不动，所以按不会推迟处理，不像 MAGI-2 那样提醒把镜头加长。
- 录音比成片短的，服务器自己补静音，不用像 MAGI-2 那样多补半秒。

### 提示词

照官方的[六段格式](https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/docs/VIDEO_PROMPT_WRITING_GUIDE_ref_en.md)写：`subject_definitions`、`summary`、`retention_analysis`、`detailed_description`、`overall_soundscape`、`non_diegetic_music`。每个人和地点是一个 `<Subject N>`，写明照哪几张 `<Picture N>`；台词写成 `<d>[Chinese] …</d>`，说话的人写 `(S1)`、`(S2)`，编号按开口的先后。

**主人写的画面、外貌和语气直接用中文，不翻译成英文。** 程序写的说明都是英文，景别、运镜、画风这些固定的选项也用英文。官方要求全部用英文，没有照做，理由：

- 翻译要另外请语言模型，会花钱、会等，译错了主人看不出来。现在的提示词由程序拼出，能逐项核对（[ADR 0009](../adr/0009-prompts-are-assembled-from-shot-fields.md)），翻译之后就核对不了。
- 官方说 `<d>` 外面写别的语言，可能会被念出来。锁住录音时模型不生成声音，不会有这个问题；没有录音时可能会有，所以提示词里写明中文是说明，不要念。

台词的字不改，只理标点：省略号和破折号换成逗号，去掉波浪号和表情，因为官方说这些可能会念错。

## 没有验证的

- 上面写的全部，包括能不能对口型、几张参考图能不能同时保持。
- 没有录音时，会不会把 `<d>` 外面的中文念出来。会的话，要改成翻译，或者没有录音就不能选。
- 几个人轮流说话、一段里有几个镜头。

## 来源

- [MiniMax-H3 的部署和请求](https://github.com/vllm-project/vllm-omni/blob/main/recipes/MiniMaxAI/MiniMax-H3.md)、[FastH3 Omni](https://github.com/vllm-project/vllm-omni/blob/main/recipes/FastVideo/FastH3-Omni.md)
- [Videos API](https://github.com/vllm-project/vllm-omni/blob/main/docs/serving/videos_api.md)
- 源码：`vllm_omni/diffusion/models/minimax_h3` 里的 `fasth3.py`、`time_request.py`，`vllm_omni/entrypoints/openai` 里的 `serving_video.py`、`protocol/videos.py` 和 `video/generation/helpers.py`

# Amazon Bedrock 上的图片模型

查于 2026-12-29。结论：**角色用 Control Structure，地点用 Style Guide，换颜色用 Search and Recolor**，都是 Stability 的，0.07 美元一张，区域 us-west-2。它们都会在 **2027-05-09** 停用，在那之前要换别家。

来源：Bedrock 官方文档的 [Stability 图片服务](https://docs.aws.amazon.com/bedrock/latest/userguide/stable-image-services.html)、各模型的介绍卡片、公开的价格表。标“实测”的是用真接口试出来的，一共花了 1.75 美元。

## 能用哪些

| 模型                                               | 用来               | 单价（美元）     | 情况                                                       |
| -------------------------------------------------- | ------------------ | ---------------- | ---------------------------------------------------------- |
| `stable-image-control-structure`                   | 照着一张图的结构画 | 0.07             | 用它画三视图                                               |
| `stable-image-style-guide`                         | 照着一张图的画风画 | 0.07             | 用它画地点。画角色不行，不听衣服的描述（实测）             |
| `stable-image-search-recolor`                      | 给一样东西换颜色   | 0.07             | 用它。三格一起变，别的地方不动（实测）                     |
| `stable-image-search-replace`                      | 换掉一样东西       | 0.07             | 不用。去掉腰带时只改了一格，腰带还更粗（实测）             |
| Stable Image Ultra、SD3.5 Large、Stable Image Core | 从文字直接出图     | 0.14、0.08、0.04 | 用不了：`ResourceNotFoundException`，已标为 Legacy（实测） |

- 编号写成 `us.stability.…-v1:0`，在 us-east-1、us-east-2 和 us-west-2 能用。
- **停用**：上面几个的卡片都写着 Legacy，2027-05-09 停用；接口却返回 `ACTIVE`，也不给日期。按卡片的写。Legacy 的模型一段时间不用就可能不让再用：文档写 15 天，错误信息写 30 天。
- 因为这个原因被拒绝时，请求没有执行，不收费。

## 接口

`InvokeModel`，需要 `bedrock:InvokeModel` 权限。请求和回答都是 JSON，图片用 base64。

- 一次一张。没有任务编号，中途断开就拿不回结果。
- 送去的图：每边至少 64 像素，总像素不超过 9437184，长宽比 1:2.5 到 2.5:1。
- 提示词最多 10000 个字符，只认英文；`(词:1.4)` 表示加重。
- `seed` 是 0 到 4294967294，0 表示随机，所以我们不用 0。
- 回答里的 `finish_reasons` 是 `null` 才有图；`Filter reason: …` 是审核没有通过。**这时收不收费，官方没有写**，我们先按扣费记。

## 参数（实测）

|              | 动漫                   | 真人风格                                                           |
| ------------ | ---------------------- | ------------------------------------------------------------------ |
| 三视图       | `control_strength` 0.6 | 0.5；开头写 `three separate photos of the same woman side by side` |
| 三视图不要的 | `3d render, photo`     | `cgi, 3d character, big eyes, doll`                                |
| 地点         | `fidelity` 0.1         | 0.1，再加 `style_preset: photographic`                             |

- `control_strength` 0.35、0.4 时会多画一个人，或者画成背面。
- 底图是 1800×1200，三格宽 500、500、800，中间用 4 像素的黑线隔开。原来用 2400×1200、没有线，8 张里有 3 张在空隙里多画了一个人。
- 裁开时往里收 26 像素，去掉线的痕迹。
- `fidelity` 用 0.3 时，会把参考图的虚焦和暗也带进来。地点的提示词要写 `everything in sharp focus`。
- 颜色会互相串，例如深蓝的头发把高领毛衣也染蓝。所以一次出几张来挑，再用换颜色改。

## 还没有弄清

- 审核没有通过时收不收费，要看账单。
- 程序画的画风图和最后的底图没有全部用真接口试过，试的是同样版式的几张。

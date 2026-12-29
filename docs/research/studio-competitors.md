# 竞品调研：漫剧和 AI 视频 studio

2026-12-29。只看了公开页面、官方手册和官方视频，没有登录试用。结论用在[设计](../design.md#界面)和 [ADR 0012](../adr/0012-canvas-is-a-view.md)。

## 竞品怎么做

| 产品                                          | 做法                                                                                                                         | 我们怎么用                                               |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| **MiniMax Design**                            | 桌面软件。中间是画布，右边是对话助手，下方停靠时间线和播放器；节点自动编组、自动连引用线；生成按钮上直接写消耗，要点头才运行 | 学：下方停靠预演、按钮写价格、自动连线。不学：以对话为主 |
| **剪映 Hub**                                  | 专业版里的无限画布，节点有脚本、图片、视频、音频、成片预览；角色和场景可以锁定复用；结果直接进多轨时间线                     | 学：角色和场景锁定、成片接时间线。精修仍交给剪映         |
| **剪映 AI 文字成片**                          | 左边分镜脚本，角色写成 @ 标签；右边选画面、角色、配音、音乐                                                                  | 学：台词和角色在同一处看                                 |
| **LTX Studio**                                | 贴剧本后先进审核页：设置、角色地点卡、场和镜头，底部一个大按钮放行；一场一行                                                 | 学：先审拆分结果再往下走，一场一行                       |
| **LibTV、TapNow、FLORA、Runway、Figma Weave** | 自由画布，自己连线。LibTV 一集公开工程有 138 个节点，连线糊成一片。TapNow 把等你处理的事集中一处                             | 不学：自由连线。学：“要你处理”清单                       |
| **Google Flow**                               | 没有节点，先给计划卡，可以先看静帧再出视频                                                                                   | 学：先看画面稿再花钱出视频                               |
| **小云雀、即梦短剧工作室**                    | 剧本大纲、资产库、分集视频三步；一个角色分出多套服装；先低价预演再出正片                                                     | 学：三步确认、造型分支、先预演                           |
| **有戏AI**                                    | 概览、剧本、主体、分镜、故事板、成片六个标签，和我们的结构最接近；能导出剪映草稿                                             | 学：标签分步，中间大播放器                               |
| **漫小芽**                                    | 选模型时就写单价和本次预估                                                                                                   | 学：提交前逐项报价                                       |
| **Toonflow**（开源）                          | 供应商卡片，自己填地址和密钥                                                                                                 | 学：供应商设置页的结构                                   |

## 我们可以做得更好的地方

1. **候选并排、同步播放。** 国内几家都没看到，海外只看到两版互相切换或滑动对比。
2. **自动对照定稿。** 逐项标出脸、发型、衣服哪里不一致。看过的产品里都没查到。
3. **用自己的供应商密钥。** 七个画布类产品都没查到，只有开源的 Toonflow 有。

## 来源

- MiniMax Design：[官网](https://design.minimax.io/)、[使用手册](https://my.feishu.cn/wiki/X3pGw8I5Gi6E1fkMqQpcP5ZBnHd)
- 剪映：[Hub](https://www.capcut.cn/pc/features/jianying-hub/)、[AI 文字成片](https://www.capcut.cn/pc/features/ai-text-to-video/)
- LTX Studio：[分镜生成](https://ltx.io/blog/ltx-storyboard-generator-update)、[角色和地点](https://ltx.io/blog/getting-started-with-elements)
- LibTV：[138 个节点的工程](https://www.libtv.com/creation/process?id=61e1fa4f26a74f08ab36d3e024e55d01)、[更新记录](https://www.libtv.com/feature-updates)
- TapNow：[新画布](https://docs.tapnow.ai/en/docs/new-canvas/tour-the-workspace)；Figma Weave：[对比节点](https://help.weavy.ai/en/articles/14046860-compare-node)；Google Flow：[帮助](https://support.google.com/flow/answer/16353334)；Runway：[Workflows](https://runway.com/workflows)
- 小云雀：[总手册](https://www.xiaoyunque.com/tutorials/web-manual)、[智能预演](https://www.xiaoyunque.com/tutorials/short-drama-agent-smart-preview)；即梦：[短剧工作室](https://jimeng.jianying.com/ai-tool/novel)、[第三方测评](https://ai-bot.cn/jimeng-ai-drama-studio-review/)
- 有戏AI：[官网](https://youxi.fullpeace.net/)；漫小芽：[官网](https://www.manxiaoya.com/)；Toonflow：[GitHub](https://github.com/HBAI-Ltd/Toonflow-app)
- MiniMax 文字模型：[价目](https://platform.minimax.cn/docs/guides/pricing-paygo)

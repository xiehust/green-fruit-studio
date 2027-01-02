# 给开发者和 agent 的说明

先读 [GLOSSARY.md](GLOSSARY.md)（用词以它为准）、[docs/design.md](docs/design.md) 和 [docs/adr/](docs/adr/)。启动方法见 [docs/development.md](docs/development.md)。

## 结构

| 目录                 | 内容                                                |
| -------------------- | --------------------------------------------------- |
| `packages/shared`    | 界面和服务共用的输入规则（Zod）、数据类型和中文名称 |
| `packages/db`        | 数据库连接、表的类型、迁移                          |
| `packages/media`     | 媒体文件的存取，图片检查                            |
| `packages/models`    | 模型的能力表、价格、提示词和检查，以及供应商接口    |
| `packages/previz`    | 白模：隔离的解释器、给 agent 用的那套词、动作和画法 |
| `packages/jobs`      | 生成任务的提交、预算、状态变化和读取                |
| `apps/api`           | Fastify 接口服务，也提供构建好的界面                |
| `apps/worker`        | 后台任务进程：提交、查询、下载，准备素材            |
| `apps/web`           | React 界面                                          |
| `apps/cli`           | 安装包里的 `gfs` 命令：安装、启停、备份、更新、搬家 |
| `packaging`          | 打安装包，`install.sh`，许可证原文，Mac 上的检查    |
| `test/support`       | 测试用的临时 PostgreSQL 和接口服务                  |
| `test/agents`        | 用真的 Claude Code 和 Codex 接假的模型来测插件      |
| `docs/readme-images` | 重拍 README 截图的程序，`npm run readme:images`     |
| `plugins`            | 给 Claude Code 和 Codex 装的插件                    |
| `e2e`                | 浏览器端到端测试，语言模型的供应商用假的            |

## 提交前检查

```sh
npm run typecheck && npm run lint && npm test && npm run test:e2e
```

## 约定

- Node.js 直接运行 TypeScript：导入要写 `.ts` 后缀，不能用 `enum` 等需要转换的语法。
- 所有接口默认要求登录（不用登录时见下一条）。公开路由只在 `apps/api/src/access.ts` 的 `PUBLIC_ROUTES` 里列出；只有管理员能用的路由加 `config: { adminOnly: true }`。媒体文件的路由也一样，不能放进公开列表。
- 安装包默认不用登录（`SIGN_IN=none`，[ADR 0026](docs/adr/0026-no-sign-in-on-own-computer.md)）。这时读和写的每一个请求都先过 `own-page.ts` 的 `whyNotLocal`：本机连来的、没有转发、`Host` 是本机的写法、不是别的网站发的。`no-sign-in.test.ts` 照着登记的接口逐条查，新加的自动在里面，不要给哪一条开例外；GET 不能有副作用。启动时只要有一处像是对外的，`config.ts` 就拒绝启动。是谁一律用 `currentUser`，这一次登录用 `request.sessionId`，不直接读 `request.session`，不用登录时没有它。网页上和登录有关的用 `useSession().needsSignIn`；写到“agent 批准不了”时，不用登录的情况要照实说。`gfs` 里用 `needsSignIn(home)`，来回改在 `sign-in.ts`，这个文件不能改名：更新时靠它在不在认出旧版。
- 请求里少了字段或者多了不认识的字段，`errors.ts` 会当作更新之前打开的旧页面，请人刷新。所以主人可能没有选的字段，页面要照样发出去，或者用有自己说明的检查。
- 修改数据用 PATCH 或 POST，不用 GET：跨站请求防护只检查写操作。
- 会被人修改的数据带 `version` 和 `saveId`（产生当前版本的那次保存的编号）。照着作品写：
  - 表里加 `save_id uuid not null`，返回的数据里有 `saveId`，修改的输入用 `versionSchema` 和 `saveIdSchema`。新建时 `save_id` 用 `requestId`。
  - 更新时用 `where version = …`，`version` 加 1，同时写入这次的 `saveId`。任何地方改了内容，包括后台任务，都要两个一起更新：漏了 `version` 会覆盖别人，漏了 `saveId` 会多提示冲突。
  - 版本不匹配时返回 409 和最新内容 `latest`，里面要有这两项。
- 别处改了，打开着的网页一两秒内跟着变（[ADR 0021](docs/adr/0021-pages-follow-changes.md)）：数据库的触发器往频道 `changes` 发 `{"work", "episode", "kind"}`，不带内容；`change-feed.ts` 收下来合并，`routes/changes.ts` 经 `/api/changes` 推给网页；网页由 `live.ts` 连着，`useKeepFresh` 决定要不要重新读。
  - 加了网页上看得到的新表，在自己的迁移里调用 `watch_changes`，照着 `0016_changes.ts` 写；看不到的写进 `packages/db/src/changes.ts` 的 `NOT_WATCHED`。两样都没有，`changes.test.ts` 不过。加了新的一类，也写进 `CHANGE_KINDS`，再让用到它的页面看它。
  - 页面显示服务器上的内容，都要接上 `useKeepFresh`：回到页面、写过之后和别处改了，都走它的同一个 `read`，不要另外去听。`affects` 只写真的会变的那几类，一集里别的镜头做完了也会说一声。`loaded` 传接口返回的那一份，它靠这个知道哪些变化已经在里面。`useBackground` 已经接好，只要写 `affects`。
  - 换上新内容之前等人松开鼠标（`ui/pointer.ts`），`useLatest` 和 `useBackground` 已经做了；另外写读取的也要等。
  - 重新读到的内容会让页面整块换掉时（从没有到有、换成别的一集），对话框和写到一半的表单要放在换掉的那一块外面；地址里没有写明看哪一个的，打开之后要记住，别处变了不能自己换走。
  - 连着的时候定时刷新放慢到 30 秒，断开时照旧，所以两种情况都要能用。端到端测试要看断开时怎样，或者要让页面停在旧的内容上，在打开页面之前调用 `stayBehind`。
  - 一个浏览器只有一个窗口连着服务，别的由它转告：浏览器到同一个地址最多同时开 6 个连接，不能再加别的一直开着的连接。
  - 改了这些，单独跑 `LIVE_LOAD=1 npx playwright test e2e/live-load`，看 60 个任务连着做完时读了多少次、卡不卡。
- 主人在看哪里（`apps/api/src/viewing.ts` 的 `readViewing()`）只放在内存里，由网页说，里面的编号没有核对过，用之前照常读一次。
- 编辑页用 `useVersionedForm` 和 `SaveSection`，照着 `EditWorkPage.tsx` 写，`send` 把收到的 `body` 原样发出去。`toChanges` 只返回和 `saved` 不同的字段，字段名与数据类型一致。遇到冲突时只有保存编号能证明是自己存的，不要比较内容去猜；宁可多提示一次，也不能悄悄覆盖。
- 用了 `useVersionedForm` 或 `useCreate` 的页面，有未保存的内容时，点链接、后退或关闭页面都会先确认，只换地址里问号后面的部分也算，不用另外写。`useCreate` 的第二个参数传表单现在的全部内容，没有表单时传 `null`。两个都不用的表单，自己调用 `useUnsaved`。
- 新建和其他不能重复执行的请求，由界面带上 `requestId`，重试时不变；数据库用唯一约束保证只执行一次，重复请求返回第一次的结果。照着新建作品写（`NewWorkPage.tsx`、`useCreate.ts`、`routes/works.ts`）。没收到回答时，提示“不确定有没有成功”，不能说失败。花钱的请求用 `useSubmission`：没收到回答时，弄清那一份之前不能提交别的，再试也原样重发，因为服务器对同一个编号只认第一次的内容。凡是靠重新读一次来决定能不能花钱的，用 `useLatest` 的 `read`，它返回有没有真的读到；没读到就不能当成没有变化，也不能提交。要问人的事一次问完，不连着弹两个确认框，双击会把两个都点过去。
- 界面的颜色、字号和圆角只写在 `apps/web/src/styles/tokens.css` 的变量里，深浅两色各一套，别处不写死颜色。改颜色后跑 `e2e/shell.test.ts`，它用 axe 在两种颜色下检查每个页面；新页面要加进去，或者照着 `script.test.ts` 用 `e2e/accessibility.ts`。
- 列表里的小图用 `MediaPlayer.tsx` 的 `Picture`、`VideoThumb` 和 `ImageThumb`，它们读 `/api/media/:id/thumbnail`：图片缩小，视频取开头一帧，合成一段的镜头用 `videoAtMs` 取自己那一截的开头，做好后存在媒体目录的 `.thumbnails` 里。没读到时，网好了或回到页面会自己再试。不要在列表里直接放原图或 `<video>`。只有 `THUMBNAIL_WIDTHS` 里的几种宽度。
- 画布（`apps/web/src/canvas`）的位置全部由 `layout.ts` 算出，不保存。加了新的内容，先加进 `/api/episodes/:id/canvas` 和 `layout.ts`，再在 `nodes.tsx` 里画。节点的 `data` 里只放能写成 JSON 的内容，没有变的节点才不会重画；操作放在 `BoardContext`。不能拖的节点 React Flow 不让点，要在 `canvas.css` 里打开 `pointer-events`。进度只用顶栏已经在刷新的那一份（`usePlace`），整张画布只在内容改过之后重新读，任务有进展时不读。按钮放在画布下面那一条（`canvas-dock`），不浮在内容上；只有小地图浮着，盖住制作过程或某一场的标题时会让开。每个镜头算哪一类（已选用、待处理、生成中、还没有）都用 `timelineStateOf`，和整集预演的图例一致。画布上的“白模”标记读 `EpisodeCanvas.previzes`，只有哪一段有、对不对得上，不要把代码和动作读进来；合成一段的只标在第一个镜头上。
- 选中的镜头由右边一栏的 `ShotProvider` 读，画布上展开的制作过程用 portal 放进节点里，两边是同一份。选中的和有没有展开都记在地址那一条里，换不过去时两样都不变。右边收起时只是藏起来，不卸载，写到一半的内容和制作过程都还要用它。画布上不另写会花钱的按钮：“再出几个”去右边的生成，“补齐”打开 `BatchDialog`；按钮上的金额只是先报个数，提交的以报价框里的为准。
- 选中了哪个镜头写在地址里：`canvasPath(集, 镜头)`。集、镜头和画布的地址都用 `links.ts` 里的函数。一个镜头现在怎么样，用 `stages.ts` 的 `lookOfShot`，各处说法一致。写着“有任务等你处理”的地方，旁边都要有直接过去的链接，去哪里用 `attentionPath`；写着“还不能生成”的，要写明缺什么（`reasons`）。会出声的都用 `useOneSound`，同一页里只有一处在响。
- 点了会真的花钱的按钮用 `variant="paid"`，写清金额和能不能取消；模拟的不能用它，链接和只有图标的按钮也不能。“再试上次那一份”这种可能真的花钱的也算。生成视频用 `apps/web/src/generate/GeneratePanel.tsx`，不在页面里另写。它自动带两种保护，不用另外写，也不能绕过：
  - **刚出现、刚能点、刚移了位置或刚换了字的 0.7 秒里，点了不算**，按回车也一样，样子是还不能点（`ui/paid.ts`）。按点下去的时间算，页面卡住半秒以上就重新等。人滚动页面的不算移动；页面自己滚过来的算，所以页面自己滚动都用 `ui/movement.ts` 的 `scrollByPage`，不直接调用 `scrollIntoView`。
  - **不是人自己改出来的价格，先停住**。别的窗口、别的人和外面的 agent 随时会改同一份内容，所以规矩是：
    1. 从模拟变成真的，一律停，不管人同时改了什么。只有报价里真的模型正好是人刚刚在这里亲手选的那个（`isPicked`）才不停；批量里统一选了一个真的模型，也算亲手选的。
    2. 其余的变化，只有能由人这次的改动完全解释的才不停，例如他把时长加了 5 秒，报价正好也多了 5 秒。解释不了的都停，并写明别处变了什么。
  - 付费按钮外面要有 `<PriceHold offer={…}>`（没有就报错），说明会出现在里面内容的上方。`text` 写全模型、个数和价格，`items` 写要做的是哪些。人选的、改的写进 `choice`，它没有变过就都要停；要重新读价格的（保存内容、换模型），读到之后才能变，之前 `text` 给 `null`、按钮不能点，照着 `ShotProvider` 的 `quoted` 写。定价格的每一件事（模型、方式、时长、单价、有几段）都写进 `facts`，加了会影响价格的新内容也要加；人在这里亲手选的、填的写 `isPicked`，别处又改掉之后就不能再算，照着 `GeneratePanel` 的 `factsOf` 和 `ShotProvider` 的 `own` 写。看过真的价格之后换成模拟的，途中别处的改动先不算看过，换回真的时还要说。只改了画面和台词、价格没有变的不停，批量里在按钮上方提一句（`contentFingerprint`）。
  - 批量的选项多，靠 `facts` 比不全，所以报价里每一段都带一个和选项无关的指纹（`batches.ts` 的 `basisOf`），界面写进 `basis`：它没有变，价格的变化就都是人自己选出来的。加了会影响批量里能不能做、要多少钱的内容，也要加进 `basisOf`；它不能看选项，`batches.test.ts` 会把选项都换一遍检查。
  - 所在的内容会整块重建，或者付费按钮会暂时收起来时，在不重建的地方放 `PriceMemoryContext`，照着 `SplitState` 写；平时不在、会自己冒出来的，没有它时在里面记上 `nothingToPay`，照着 `HeldJobsPanel` 写。价格写定了、不会自己变的，用 `FIXED_PRICE`。
- 要不要预算上限，只看这一次有没有收费的（[ADR 0036](docs/adr/0036-free-jobs-need-no-budget.md)）：用自己的机器和模拟的不收费，按钮不能因为没有预算停住，也不提醒去填。有收费的、又没有预算的地方放 `<BudgetMissing>`，`paid` 写明是哪几个，批量里用 `describePaidItems`；管理员当场就能填，存好原来的按钮就能用。页面在写过之后不会自己重新读取的，传 `onSaved`。
- 一个镜头的画面和台词、生成、记录用 `apps/web/src/shot/ShotInspector.tsx`，只要镜头编号。同一页里还要候选的，外面放 `ShotProvider`，里面用 `ShotTabs` 和 `useShot`，两边看到的才是同一份。标签都一直在页面里，没打开的只是看不见；移到某一处用 `JumpButton` 或 `useJump`，会先打开那个标签。地址后面写 `#` 加编号，打开时也会直接到那里。
- 分镜页是 `pages/ShotPage.tsx`，`/episodes/:id/shots` 只负责打开要处理的那个镜头。左边的列表是 `shot/ShotList.tsx`，新建、挪动和删除场、镜头都在这里；它和“下一个要处理的”看到的是同一份 `useEpisodeShots`，哪些算要处理的由 `isTodo` 决定。镜头的任务、报价和模型列表可能没读到（`useShot` 里是 `null`），用到它们的地方显示 `NotRead`，不能挡住画面和台词。左边、中间和右边要一起更新：`ShotProvider` 在页面里任何地方写过之后、列表里这个镜头变了之后、回到这个页面时，都会重新读镜头、任务和报价，加了新的内容也放进那里。别处改过的，没有写到一半就直接换上；分法变了要由人来点，付费按钮不能自己变。
- 只有一个候选的一起选用（`shot/OnlyCandidates.tsx`、`apps/api/src/select-only.ts`）：哪些算，只由 `stages.ts` 的 `onlyCandidate` 决定，界面不另外判断；选用过又取消的不算，那是人看过不要的。服务器锁住这一集再核对，有一段对不上就一段都不选用。
- 分镜页中间的画面有多大，由 `Compare.tsx` 按剩下的高度算：在画面上面加了一条，或者播放那一行变高了，都要算进 `above` 或那个固定的高度（播放那一行固定停在最下面，`SPARE`），不然“选用”和“下一个要处理的”会到屏幕外，`select-only.test.ts` 会检查。
- 几个候选一起放用 `shot/sync-player.ts`，不依赖 React：以有声音的那个为准，别的稍微调快调慢跟上，差不能超过 40 毫秒。读不到的一个记在 `broken` 里，别的不等它。改了它，跑 `e2e/compare.test.ts` 的第一条，它从外面量。候选的编号按生成的先后，数字键和它一致；快捷键在 `useShotKeys.ts`，写字时、打开对话框时和焦点在整集预演里时都不起作用。
- 一次只放一个声音，全部由 `one-sound.ts` 管，不要在别处另外去停。浏览器自己的 `<audio>` 和 `<video>` 会自动接住，不用写什么；要先下载才出声的、声音不从它们出来的，用 `useOneSound` 或 `takeSound` 在点的那一下就占住，它们的 `<audio>`、`<video>` 带上 `MANAGED`。
- “开场站位”是一句普通的文字，只说一段的第一个镜头，给不看英文的模型用。拍的时候站位靠什么告诉模型，只由 `packages/models/src/standing.ts` 的 `standingSourceOf` 认，它真的拼一次提示词来看，别处不照规则猜；镜头页读 `preview.standing`，说法在 `shot/blocking-words.ts`。它空着不等于没有告诉模型：英文的拍摄说明里通常写着，这时不能劝人去填，填了英文就对不上。多了一种告诉模型的办法，加进 `StandingSource`，`standing.test.ts` 会把每个模型都对一遍。
- 按钮、输入框、下拉、菜单、确认框等用 `apps/web/src/ui/` 里的，不要在页面里另写。弹出层、下拉和确认框用的是 Base UI，焦点和键盘由它管。先问一句再做的事用 `useConfirm`，不用 `window.confirm`。`notify` 只说做好了，或者和当前页面无关的失败；要人处理的、不确定的和冲突，写在页面里。
- 新页面在 `pages.ts` 里登记，用到时才下载它的脚本。首页的文字都在 `home/words.ts`，去哪里处理都在 `links.ts`；多了一种要主人处理的事，就加进 `HomeTodo` 和 `apps/api/src/home.ts` 的 `readTodos`；可以不管的，再加进 `dismissalOf`，让人能收起，和钱有关的不能收起。收起是所有成员共用的，收起之后又有新的失败或改动时要重新提醒。没有生成成功的由 `failures.ts` 列出，内容改过或又提交过就不再提。
- 首页按 `updated_at` 和各种记录的时间找“上次做到哪里”。加了主人会改的新表，或者只删不改的操作，都要让 `readChangedAt` 和 `readEpisodes` 看得到。只是先后变了的不算，由 `moveAfter` 写明移动的是哪一个。
- 密钥之类的内容不放进 `useVersionedForm` 和 `useCreate` 的表单，表单的内容会拿去比较、合并和说明冲突。照着 `models/useProviderEditor.ts` 写：表单里只放一个记号，每改一次换一个数（只记“填了没有”会分不出换了一把），发出去时才换成真的，保存或放弃后立刻清空。它没有“改回去”可以提交，所以没收到回答之后又不换了时，用 `useVersionedForm` 的 `settle` 先弄清上次换成了没有，再保存别的。输入框不用 `type="password"`，浏览器会提出保存密码；用 `className="secret"` 遮住内容。
- 模型页（`apps/web/src/models`）分语言、图片、视频、配音四类，地址是 `/models/类别`，展开一家的连接时后面接它的编号。类别、每种接口能提供哪几类、一家停用会影响哪些用途，都在 `kinds.ts`；加一类就从 `MODEL_KINDS` 开始，再给 `PurposeCards.tsx` 加用途的卡片，给 `ProviderSection.tsx` 加它的模型表。停用、删除、换连接之前要用 `usesOf` 列出影响，加了会用到供应商的新用途，也要让它数得到。
- 从别的页面去设置模型时，链接用 `links.ts` 的 `modelSettingsPath(类别, 现在的地址)`，设置好之后会给出回来的按钮。只认作品、画布、镜头和设定的地址，参数只认 `?episode=` 加一个编号，见 `models/describe.ts` 的 `returnPath`。
- 新建作品时没有写明视频模型的，照整个 studio 的默认（`video_default` 表）来，它可能是会花钱的。只能用模拟的地方，例如示例作品，要自己写明 `videoModel`。
- 单价存的是每百万 token 多少分人民币。美元换算和常用模型的官方单价在 `models/unit-price.ts`，官方单价只用来提醒填错，不参加计算。
- 顶栏的步骤在 `shell/steps.ts`，画布是总览，用 `isOverview` 和后面的步骤隔开；左边窄栏的入口在 `shell/Rail.tsx`，都是加一项就行；没做好的页面不加。页面用 `Page` 或 `Workspace` 排版。属于某部作品、地址里又没有作品编号的页面，读到内容后调用 `useEnterWork`，顶栏才知道在哪里。`useBackground` 只用在顶栏和侧栏，没读到时用 `NotLoaded` 写明。左边有列表的页面放进 `App.tsx` 的 `WorkspaceLayout` 里，换一项时列表才不会重建。
- 存成 JSON 的内容后来加了字段时，旧的数据里没有它。读出来先补齐，照着 `completeConnectionTest` 写，不要让页面自己去判断。页面显示出错时由 `PageBoundary` 接住，写中文、能重试；页面里有自己的列表时，把右边的内容单独包一层。
- 没有保存、没有做成的提示要在看得见的地方：表单用 `SaveSection`，其余用 `Problem`。测试时用 `toBeInViewport`，`toBeVisible` 在屏幕外也算通过。
- 内容安全策略不允许写在网页里的脚本和样式，也不允许 `data:` 字体，不要为界面放宽它。
- 白模（`packages/previz`，[ADR 0028](docs/adr/0028-previz-code-runs-in-an-interpreter.md)）：
  - agent 的代码只在 `sandbox.ts` 的解释器里跑，外面套着 `thread.ts` 的线程，环境变量是空的。不往里面放任何能碰到外面的函数，不要改用 `node:vm`、`eval` 或网页自己去跑。交出来的由 `readScene` 从头核对，里面检查过的不算数。
  - 词都在 `vocabulary.ts`，解释器里外用同一份，所以它不能导入别的文件，`kit.ts` 只能导入它。加一个动作或选项：先写进 `vocabulary.ts`，再在 `acting.ts`、`routes.ts` 或 `items.ts` 里做，写进插件的 `references/previz.md`，`reference.test.ts` 会照着它一样一样地跑。兵器碰到人停在哪里在 `clashes.ts`。
  - `index.ts` 网页也用，不能导入 Node 的东西；要用线程和解释器的从 `@green-fruit/previz/node` 导入。
  - 画法只有 `render.ts` 一份，网页、拼图和后台的视频都用它，不要另外用 WebGL 画。改了它或者动作，以前存下的每一帧不会变，画出来的颜色和影子会变；`Track` 的写法只能加可选的内容，不然以前的打不开。
  - 存下的一版不能改。用哪一版只由 `in_use` 决定，换、去掉和新存都用 `replaces` 核对，写法在 `apps/api/src/previzes.ts`。白模照着哪几个镜头、几秒切记在 `shots` 里，对不上时由 `describeMismatch` 说明。哪些草稿能清由后台的 `pickOldDrafts` 决定，主人看过的（`seen`）、照着拍过的不清；新的让主人看到它的地方，也要记上。
  - 拍的时候：快照里是 `snapshot.previz`，没有时不写这一项。能照着拍的模型在 `PromptSpec.marks.video` 里写明怎样指它，没有写的只把按秒动作（`beatsIn`）放进提示词，并提醒这一次不带。带着时，站位、景别、构图和运镜都不写镜头里的，免得和白模打架；加了这类字段，也要在这时去掉。任务里记的是哪一版（`request.previzId`），后台用到时由 `renderPreviz` 画成视频，排在参考图后面。
  - 跑代码和画拼图都排同一个队（`thread.ts` 的 `inTurn`）。agent 的一步占着数据库连接和停下用的锁，里面要算很久的，都要接上 `request.stopSignal`，不然“让它停下”停不下来。
  - 后台只画正在用的那一版的视频，换掉了就停。
- 舞台、空景和开场图去掉了（[ADR 0037](docs/adr/0037-the-stage-is-removed.md)），不再加回来，也不在界面和给 agent 的说明里提去舞台。以前的数据都留着：
  - `stages`、`picture_choices`，任务表里 `image_target` 是 `plate` 和 `opening` 的，不删、不改，也不写删它们的迁移；读 `shot_id` 的地方说的是配音和视频，看不到开场图，它在 `opening_shot_id`。删场和镜头之前要看有没有，用 `old-pictures.ts` 的 `countPictures`；换剧本的撤销要把它们接回来。
  - 更新之前排着的出图由后台的 `findRemoved` 结束并写明原因；等着批准的由 `approvals.ts` 说明不能再批准；agent 以前记下的 `stage`、`pick` 两种改回去的办法照样认；旧链接由 `OldStagePage.tsx` 转到分镜。
- 从选好的开场图开始拍（[ADR 0035](docs/adr/0035-videos-start-from-the-opening.md)）：
  - 能不能、为什么不能、带不带空景，只由 `segments.ts` 的 `planOpening` 算（`content.opening`）。真的要这样拍看 `isUsed`，这时台词只能照标准音说：看缺不缺配音之前先看它，不能催人配音。主人选的记在 `shots` 的 `from_opening` 和 `opening_plate`，不改 `version`。
  - 要发出去的照旧用 `snapshotToFilm`；和存着的哈希比，用 `isSameContent`，不要只比 `snapshot`。快照里有 `opening` 的，比较过没过期时照 `openedOf` 拼现在的那一份。
  - 现在不再出新的，只有以前选好的。agent 平常不从它开始拍，主人点名才行（ADR 0034 的“后来”），说法在 `agent/tools/openings.ts`。主人选过的镜头，agent 照老办法拍，不动他选的：读镜头、进展、还差谁的标准音时，接口看到是 agent 就给 `readSegments`、`readMissingVoices` 传 `withoutOpenings`，报价和提交由工具填同名的一项，批准时照着它做。加了会因为开场图变得不一样的读取，也要这样传。网页上照旧。
  - 请求怎么拼在 `segment-video.ts` 的 `prepareFromOpening`，提示词在 `self-hosted-h3.ts` 的 `writeFromOpening`，说法是在真的机器上试出来的。静止视频由后台的 `holdOpening` 做，帧数和请求的要一样，用 `filmedFrames`。
  - 再有模型能这样拍，写 `opensFrom` 和 `PromptSpec.opening`；不能的写 `whyNoOpenings`。
- 界面读取数据用 `useLoad` 和 `LoadedView`，分开显示“没有数据”和“读取失败”，读取失败时不显示表单。
- 属于某部作品的表都带 `work_id`，并放进外键：`foreign key (work_id, xxx_id)`，由数据库拒绝跨作品引用。照着 `0002_characters_and_locations.ts` 写。
- 归档和删除作品（[ADR 0029](docs/adr/0029-archived-works-are-guarded-by-the-database.md)）：
  - 归档的不能改，由数据库在一处拦（迁移 0032 的 `guard_work`），接口里不用另外判断，`errors.ts` 统一回答 `work_archived`。加了属于作品的表，在自己的迁移里调用 `guard_work`；归档之后照样要写的，例如后台收回结果，写明是哪一种写，整张表都能写的再写进 `packages/db/src/archive.ts`。加了写的接口，在 `archive-writes.test.ts` 里写一个平常会成功的请求，或者写明为什么不用拦。
  - 列全部作品、跨作品加总或者提醒的地方，都要去掉归档的（`works.archived_at is null`）；花过的钱照算，用 `home.ts` 的 `costs`，它连删掉的作品也算在内。
  - 后台不交归档的作品里还在排队的，收回结果不受影响。加了新的一种“等着交”，也要这样。
  - 网页上，归档的作品里 `ui/` 的按钮、输入框和菜单默认都不能用（`ui/locked.ts`）。只看不改的，例如播放、展开和重新读取，写 `unlocked`；不用 `ui/` 的，和拖动、快捷键，自己用 `useLocked`。`e2e/archive.test.ts` 会把每一页能点的都点一遍，看有没有发出写请求。
  - 删除在 `deletion.ts`，有哪些表问数据库，加了表不用改它。会引用别的作品的文件、或者全部作品共用的内容，要在那里留下来。别处不能设 `studio.deleting`。迁移里可以照常改归档的作品，`migrate.ts` 写明了是在升级。删除的接口只登记在网页那一份，不要挪进 `addRoutes`。
- `version` 和 `saveId` 只管文字。参考图每次更换都是新的编号，换图时用 `replaces`、定稿时用 `imageIds` 核对，不改 `version`，所以换图不会和正在编辑的文字冲突。生成段另选的视频模型也一样，用 `replaces` 核对。
- 镜头和场记录的是造型和地点的编号，生成时只读它们的当前定稿（`readSegmentSnapshot`），不读正在改的内容；生成任务和候选记录用到的那一版 `approved_references`。定稿写入后，数据库拒绝修改和删除。撤回另外记在 `withdrawn_approvals`，所以要“现在的定稿”时读 `standing_approvals`，不直接读 `approved_references`；用它生成过的不能撤回。
- 集、场、镜头的 `id` 和镜头的 `number` 永久不变，先后只存在 `position` 里，用 `ordering.ts` 改，不动 `version`。引用它们时不要用位置。
- 每个镜头都属于一个生成段（`segments`），新建时各自一段；确认拆分稿时，太短的会合成一段，所以不能假定一段只有一个镜头。段内镜头的先后以 `shots.position` 为准。
- 会改段里有哪些镜头的操作，都先用 `lockSegments` 锁住作品、场和段，锁住之后再读和核对，不能先核对再锁；提交任务锁的是作品。合成一段和拆开只用 `apps/api/src/regroup.ts`，界面用 `apps/web/src/segment/RegroupDialog.tsx`。不再用的段不删，`retired_shots` 不为空；按编号读写 `segments` 时都要排除它，为它花钱、选用它的候选都要拒绝（[ADR 0016](docs/adr/0016-regrouping-keeps-old-segments.md)）。
- 画风类型有三种：`anime` 是二维的，`anime_3d` 是三维动画，`realistic` 是真人。提示词里和画风有关的都写成 `Record<StyleType, …>`，漏了一种过不了类型检查；二维还是三维只看它，不从画风描述里猜。`style-prompts.test.ts` 锁着每一处的写法：改了二维和真人的，以前出的图和新的会接不上，真的要改时看过不同再用 `-u` 更新；加了新的写进画风的提示词，也加进去。
- 供应商的限制和写法只放在 `packages/models`，不写进镜头规则、数据库约束和界面。提示词只由它拼出，改了拼法也要让 `checkPrompt` 能查出错误。会写进提示词的文字字段都要加进 `mapTexts`，否则里面的角色名不会替换（[ADR 0009](docs/adr/0009-prompts-are-assembled-from-shot-fields.md)）。
- 调用外部程序时只传它需要的环境变量，不把整个 `process.env` 交出去，里面有主密钥和数据库密码。
- 媒体文件只通过 `@green-fruit/media` 读写，视频之类的大文件传流，不整个读进内存。先 `write` 写好文件，再在事务里加 `media_files` 记录；写库出错时不删文件。来自外部的图片（包括 AI 生成的）都先过 `inspectImage`，音频和视频先过 `inspectAudioVideo`。引用媒体文件的新表要加进 `clean-media.ts`。
- 删除媒体文件只用 `packages/jobs` 的 `removeIfUnreferenced`，不直接调用 `media.remove`。它在删之前马上用一条查询核对全部记录，有任何记录引用就不删；分几次读会漏掉正在移动的引用。查不出来、拿不准的都留下，以后由 `media:clean` 清理。不通过外键、直接记下文件编号的新表，要加进 `findUnreferenced`。换掉一个结果之前，先确认新的更好（`keepRejected`）。
- 生成任务的状态只用 `packages/jobs` 的 `transitions` 改：先核对现在的状态，再在同一个事务里改状态、费用并留下记录。联系供应商之前必须先 `startSubmitting`；供应商的错误只有 `RejectedError` 和 `RetryLaterError` 表示确定没有执行：前者结束任务，后者回到排队自动再试；其中 `NeedsTopUpError`（余额不足）会让同一个供应商其余排队的也停下，提醒主人充值。停下的再交之前，都先用 `readHeldReasons`（`apps/api/src/held-content.ts`，后台也用它）核对：超过 24 小时、内容或价格变了，就用 `askToConfirm` 等主人确认，不能直接交；镜头已经删掉的只能取消，不能确认。取消还没有交出去的，用 `cancelHeld` 或 `cancelQueuedOf`，把没有取消到的几个也告诉人。停着的（`isPaused`）等不到结果，界面上不能写成正在生成，用 `PausedJobs` 写明怎么办；`jobs.input` 里加了会发给模型的内容时，也要加进那里的 `keyOf`。这一套只管视频，`holdQueue` 不停图片和整理提示词，它们没有生成段可以核对。其他都当作不知道结果，标为状态不明，不自动重交；只有供应商书面保证重复提交只算一次的（`repeatable`），才在限定时间内用同一个账户再交。先联系供应商、再写回来的步骤，都传入发出请求时的任务（`Sent`），状态和编号变了就丢弃（[ADR 0006](docs/adr/0006-no-automatic-resubmission.md)、[ADR 0010](docs/adr/0010-jobs-are-the-only-ledger.md)）。
- 拿到供应商结果之后，只能用 `apps/worker/src/results.ts` 的 `saveResult` 保存；没有编号的先 `receiveResult`。不要在别处写文件后直接入库，否则中途失败会丢掉已经付费的结果。接真实接口前先看[清单](docs/real-models.md)。
- 提交会花钱的请求都要经过 `submitJobs`，由它检查并占用预算。收不收费只由 `packages/jobs/src/paid.ts` 的 `findPaid` 认：模型表里不收钱、交给的是主人填了地址的自部署机器、报价是 0，少一样都当作收费；有一个收费的，整份就要有预算上限，agent 提的还要批准。`isFreeJob`、报价里的 `free` 只用来写给人看，不能拿来放行。加了一种不收费的，要想好这三样怎么对，在 `own-machine.test.ts` 里加上，数据库的 `is_on_own_machine` 也要另写一条迁移认得，两边不一样时那里的测试会不过。界面带上看过的报价的指纹，内容或价格变了就不提交。真实视频的指纹里还有报价时看过哪些任务（`readPendingVideos` 的 `seen`），所以又提交过一个之后，不管做完没有，旧页面都不能再提交。拆剧本也一样，每一集都带上看到的最近一次拆分（`lastJobId`），对不上就不提交。锁住作品之后，`submitJobs` 的 `recheck` 再报一次价：报价和提交之间内容刚好被改掉的，不能照旧的交。镜头的配音和视频用 `apps/api/src/submission.ts` 的 `submit`，它先用 `lockContent` 锁住报价时看的内容（集、场、段、镜头、台词、角色、造型、地点，先后不能换），报价多看了一种内容，也要加进去；新的会花钱的提交也要传 `recheck`。提交时把完整快照存进 `jobs.input`，执行时只读它，不读镜头现在的内容。
- 一次给很多镜头报价和提交，用 `packages/shared/src/batch.ts` 的接口和界面的 `<BatchDialog>`，不在页面里另写。能做什么、多少钱、不能做的原因，都由 `apps/api/src/batches.ts` 的 `planBatch` 一次算出，报价和要建的任务来自同一次计算；新的原因要给出去哪里处理（`BatchPlace`）。一批就是同一个 `request_id` 的全部任务，不另外存。缺配音的段这一次只做配音，不自动接着出视频，提交前后都写明还有第二步；配音好了，画布的“下一步”和下面那一排的按钮会醒目地写着接着生成视频（`canvas/second-step.ts`，两处同一份）；第一步选的做法由 `batch/carried.ts` 按范围记着，那几段都交完之前一直接着用，但不算这次亲手选的，变成真的花钱时照样先停住；看过、点过的价格也记着（`PriceHold` 的 `onSeen`），没有变过的再打开不用又停一次。要做的镜头里有写了还没保存的，框里会先问（`UnsavedChoice`），没有选之前不能提交；没保存的镜头由 `ShotProvider` 用 `ReportUnsaved` 登记，别的能改镜头内容的表单也要登记。这一次不会做的镜头不问。只读的 POST 请求给 `api` 传 `isRead`。
- 会改“拆剧本”默认模型的端到端测试，和要看全部作品的首页测试，用 `test.use(inStudio(…))` 换到 `e2e/studios.ts` 里的另一套 studio。主要的那一套一直用模拟的，别的测试靠它。测试途中不启动或停止容器，会让别的测试正在打开的页面失败。要改接口的回答，用 `e2e/support.ts` 的 `changeAnswer`，不自己写 `route.fetch()`：页面会自己再读，测试做完时正好读到一半就算失败，还可能算到下一条头上。
- 剧本页（`apps/web/src/script`）的保存都在 `breakdown-editing.ts`，不依赖 React：先用 `applyOperations` 在界面上算出来，再依次发给服务器。改了它，照着 `apps/api/test/breakdown-editing.test.ts` 加一条，那里接的是真的接口。
  - 页面上的操作用 `useRewriting` 的 `act`，会让正在改写的镜头消失时它先问；要关掉表单的先调用 `leave`。对话框和表单用 `tryRun`：没做成时返回原因，写在里面，不关掉，填的内容留着。
  - 没有存上的、冲突的都写在 `EditNotices` 里，它不跟着镜头滚走，新的修改也不能清掉它。没收到回答时先按 `saveId` 在历史里查清楚。会新建东西的、碰到的东西在别处变过的，不提供“再做一次”，把写的内容列出来（加了新的操作，也写进 `lost.ts`）。
  - 撤销只撤这个标签页里做的（`own-saves.ts`），不能撤掉别处的改动；撤不了的按了要说明原因。退回以前的任何一版用“以前的版本”。正写着时别处确认了，先不换成只读的。
  - 改写镜头的表单和对话框只记主人改过的字段和它原来的内容（`edits.ts`，对话框用 `useEdits`），不和现在的内容比较去猜改了什么；两边都改了就让主人选。
  - 动作里的字，只有整段照抄原文、前后都是句子的分界、主人又没有改写过（`isRewritten`）时，程序才能去掉；其余的不动，记进 `leftover` 提醒主人看。还没有人念、正在问主人的字，问清楚之前仍算叙述，留在动作里。
- 剧本页加了新的问题，要在 `IssuesPane.tsx` 的 `KINDS` 里写图标和合在一起时的说法；有几种办法、程序又没有倾向的，按 `undecided` 显示。
- 剧本的原文写入后不改。拆分稿里的台词只存在原文的哪里，文字用 `lineText` 取；要改拆分稿，就在 `breakdown.ts` 加一种操作，在 `breakdown-edit.ts` 实现，不接受整份内容。核对和编辑都是 `packages/shared` 里的纯函数，界面和服务器用同一份。模型来读、程序来审：哪些是标题和台词、谁说的，都听模型的，程序不猜也不改，只保证引用逐字一致，并按冒号、引号和括号的位置逐字对账，没有去处的字列出来问主人。发现认不出的写法时，不要加认词的规则，把它加进 `test/support/random.ts` 的 `TRICKY`，看它会不会被问到；猜格式的规则只给模拟的模型用（`packages/models/src/format-rules.ts`）。加了新的操作或问题，也加进 `test/support/breakdowns.ts` 的随机操作：它检查原文不会丢、台词不会变，每个处理办法都真的有用（[ADR 0015](docs/adr/0015-breakdowns-point-at-the-script.md)）。
- 换剧本（[ADR 0017](docs/adr/0017-changing-the-script-of-an-episode.md)）的比较和修改都是 `packages/shared` 里的纯函数：`planRescript` 找出要决定的，`applyRescript` 按决定算出改好的一集，`apps/api/src/rescript-write.ts` 只负责写库。
  - 不确定的写进 `problems`，不给“照新的改”，不要加认词的规则。没有做成要决定的一处，也要进 `unaffected`：`rescript-random.test.ts` 会查每一处不同都列了出来，没有动过的镜头一个字不变，换回旧剧本不再问。
  - `shot_sources` 的段落编号按 `episodes.script_episode_id` 那份剧本算。会过期多少只在事务里真的改一遍再比较，不另算；预览和确认用同一个 `apply`。
  - 确认和撤销都先用 `lockEpisode` 锁住，锁住之后再读和核对。合成的一段要分开时，由 `rescript-write.ts` 的 `SegmentSplitter` 处理，规则和 `regroup.ts` 一样。
  - 撤销靠 `rescript-undo.ts` 存下的整行。场、段、镜头或台词的表加了换剧本会改的列时，要加进它的 `COLUMNS` 和 `ADDED_LATER`，以前换过的才照旧能撤销；加了引用镜头、段或台词的表时，要在 `readLinks` 里记下，删掉的才接得回来；里面有花过钱的结果的，也要加进 `whyNotUndo`，它们挂在换剧本时新加的镜头、段或台词上时不能撤销。
  - 镜头在哪一场由 `rescript-scenes.ts` 按标题算，一段里几个人的话由 `rescript-speech.ts` 只按引号和“称呼：”对，定不下来的不猜。没有冒号的称呼由 `rescript-names.ts` 照着旧的一段里认好的台词来认，不另加写法。改了它们，用 `SEEDS=2000` 跑 `rescript-follow.test.ts`：全部照新的改完，要和直接照新剧本做的一样。
  - 比较在接口服务里直接算，写满 8000 字的一集也要在一秒左右算完：一段拆给很多镜头时只逐字比一遍，按编号查表，不在循环里找。
  - 对照页在 `apps/web/src/rescript`：决定和写过的内容确认之前只在页面上（`useDecisions`），按 `key` 记，重新读取后仍然对得上；决定过的一处变了，就要重新决定，写过的留着，不退回默认的办法。会照着决定删掉或盖掉的内容，都要算进它的 `seenOf`。预览要带 `seen`，别处改过就先重新读。换掉主人写过的之前先问。新的一种差异要在 `words.ts` 和 `ChangeCard.tsx` 里写明，也加进 `collect`。
  - 只拆几段的任务 `input.only` 不为空，读整集的拆分任务时用 `isPartialSplit` 去掉它们。
- 模型拆剧本的回答只由 `packages/models` 的 `readAnswer` 读取，它不相信任何字段。改了提示词或格式，就把 `BREAKDOWN_PROMPT_VERSION` 加 1。拆分任务的回答先用 `saveAnswer` 存下，再由 `concludeBreakdown` 建成拆分稿；存下之前，核对出什么错都不能抛出。它没有“状态不明”，中断就是失败；一直处理不了的，`recoverInterrupted` 试满次数后也标为失败。花费按 `job_answers` 里每一次的用量逐次算，没有给用量、或者给的离谱（`isPlausibleUsage`）的，按一次预计。
- 上传的剧本只用 `apps/api/src/script-file-thread.ts` 的 `readUploadedScript` 读：解析在单独的线程里，超过时间就结束，排队有上限，对方断开就不再读。`script-files.ts` 限制解压后的大小、标签的个数和层数，并拒绝 DOCTYPE。
- 用正则处理用户的文字之前先限制长度，不写连着的两段 `\s*`，也不在循环里反复找到行尾：接口服务只有一个线程，算几秒就会挡住所有人。加了新的，在 `script.test.ts` 的“特别长”里加一条。循环里找名字用 `mentionFinder`，不反复调用 `mentionedNames`；新的问题和办法会在 `breakdown-limits.test.ts` 里用到上限的拆分稿试一遍，编号里不要接上个数不定的内容。
- 接口里要知道对方断开了没有，用 `apps/api/src/on-closed.ts` 的 `onClosed`，不直接监听 `reply.raw` 的 `close`：查登录和数据库的时候就断开的，之后再监听收不到，占的名额永远还不回来。
- 后台逐个处理任务时，一个出错就记日志、接着处理下一个，不能让它挡住别的。来自供应商的数字写库前要封顶。
- 候选就是成功的任务，不另存一份。自己上传的录音也是一个成功的配音任务（`addRecording`），花费 0，`input.uploaded` 为真，和角色的音色没有关系。人上传的音频先用 `convertRecording` 转成 WAV，不直接保存原文件；同时转换几个、最多收几个都有上限，见 `routes/recordings.ts`。没有选用时，录音排在生成的配音前面。选用（`selections`）和“继续用”的确认（`accepted_changes`）只增不改，都不影响 `version`。
- 有没有过期每次现算，不存状态：`compareSegments` 比较任务快照和现在的内容。镜头、场、定稿或作品加了会写进提示词、或会发给模型的字段时，也要加进去；换上或加进来的东西，把它自己的内容用 `within` 记下，否则确认之后再改不会提示。并在 `candidates.test.ts` 的两张表里各加一条：会过期的，和不该过期的（[ADR 0011](docs/adr/0011-expiry-is-computed-from-snapshots.md)）。
- 一次要看很多镜头时，用 `readStages` 或 `readSegments` 一批读完，不要一个镜头一个镜头地查；查询次数不能随数量增加，`home-speed.test.ts` 会检查。`jobs.snapshot_hash` 只用来跳过没有改动的候选，不能拿它判断过期：不同时照样用 `compareSegments` 细看。
- 出图（[ADR 0018](docs/adr/0018-character-views-come-from-one-sheet.md)）：用哪个模型、参数和提示词的检查在 `packages/models/src/image.ts`，提示词由 `image-prompt.ts` 直接用主人写的中文拼，不请语言模型整理。接新的一家时加进 `IMAGE_MODELS`，并实现 `ImageVendor`。供应商处理了但没有给图时抛 `NoImageError`，不能当成没有扣费。候选是整张图，只在 `apps/api/src/routes/images.ts` 放进图位时才裁，裁出来的文件用 `derived_from` 记住来自哪张。模拟的图不看提示词；真实的图不照着模拟的图画。美元价格用 `usdCentsToCents` 折算。花钱的按钮都先过 `usePayConfirm`：上一次还没有结果、状态不明或没有保存下来时要先问；第一次把图发给一个站点时也要写明发给谁，和“同意花钱”分开记。
  - 图1 永远是要照着画的那一张，图2 往后是同一个人已经定稿的样子（`findPeople`）。每张参考图都要算进报价和指纹，也要列在批准页上，主人去掉的用 `without` 发给服务器。出图的模型跟着供应商的站点走，用 `findImageModel(id, region)` 找，不能只看编号。
  - 自动选底图在 `guess-sheet.ts`：只认这个人自己现在的年龄，别人的、以前的都不算，认不准的选成人。改了它，把新的说法加进 `image.test.ts`。主人在网页上选过的（`looks.picked_sheet`，选的时候就存，不等出图），谁来出图都用它，没有选过的才自动选；两样都算进报价的指纹，所以提了之后又换过的不能照旧的出。用哪张、是谁选的要写在报价和批准页里，agent 出图时没有人在旁边看着。agent 不能替主人选。
  - 报价照真的花过的 token 倒推（`minimax/image-model.ts` 的 `ESTIMATES`），宁可报高。改了送去的图多大（`REFERENCE_FIT`、`EDIT_FIT`）或者提示词的写法，要重新试过再改。
  - 以前用 Bedrock 出图留下的，只能看、不能再做：`image_prompt` 任务、`final_input`、“供应商太忙”（`isBusy`，结束时都经过 `stopAfterBusy`）和去哪里核对账单。读内容一律用 `imageInputOf`。这些数据的样子在 `test/support/old-bedrock.ts`，改了读法就跑用它的测试。
  - 花费按回答里的用量算，用量没有给或者离谱的按报价。模型改写过的提示词存进 `revised_prompt`。
- 底图和自带的画风图也由程序画：改 `apps/worker/art/sheets.ts`，再执行 `npm run demo:draw -- sheets`。
- 端到端测试里的 Bedrock（语言模型）是假的（`e2e/api.ts`、`e2e/worker.ts`）。用真实图片模型的测试放在 `IMAGES` 这一套 studio，在提示词里写上 `e2e/image-cases.ts` 里的字，就遇到那种情况。
- 接新的模型时实现 `VideoVendor` 或 `SpeechVendor`，登记在 `packages/models/src/registry.ts`，`simulated` 填 `false`。视频按任务自己的模型、生成方式和供应商（`provider_id`）处理，用 `videoModelOf` 和 `modeOf` 找，不能假定只有一个模型。照着 `packages/models/src/sand-ai` 写，并在 `test/support` 加一个按官方文档写的假服务器。模拟的花费和真实的分开算，界面上凡是模拟的金额都要写明“模拟，没有花钱”。
- MiniMax（`packages/models/src/minimax`，[调研](docs/research/minimax-api.md)）一家可以提供几类，整个 studio 只有一个，密钥只填一次；出图也用它，以后的视频也是。站点存在 `providers.region`，两个站点不一样的都写在 `sites.ts`，用到价格、音色的地方都要带上站点。错误码只在 `api.ts` 里分类：确定没有执行的才能释放或再试，不认识的一律当作不知道结果。
- 配音用真的还是模拟的，由角色的音色决定（`speechModelOf`），所以一段里可能两种都有，报价、批准和说明都要分开写。音色的编号存在角色里，`voices.ts` 只加不删；现在能不能用由 `voiceProblem` 决定。配音没有“停着等”的状态：余额不足时，同一家排着队的一起结束并释放（`failQueuedOf`）。试听是 `voice_sample` 任务，全部作品共用，只有主人能做。
  - 每句怎么念（念法）的取值、换算和说法都在 `packages/shared/src/delivery.ts`，写成供应商认得的在 `minimax/delivery.ts`。没有设的一律不写进请求、快照和指纹，这样以前的配音不会过期。它只影响配音：台词里不能混进加的声音，视频的快照和提示词里也不能有；加的声音在第几个字，改台词的字时用 `moveSounds` 跟着挪。用不用得上看 `followsDelivery`。视频里少了加的那一声，不能算话没有说完：`voices.ts` 把它大约在哪里交给比对的程序。
  - 网页上选音色用 `voices/VoiceField.tsx`。选项很多的下拉用 `ui/SearchSelect.tsx`，能打字找，打开时停在选中的那个。镜头里一句一句的“重做”和下面的“生成”是几个付费按钮，共用一个 `PriceHold`（`Speech.tsx` 的 `offerOf`，写的是这个镜头全部真的配音各多少钱），看过的价格记在 `ShotProvider` 的 `useSpeechMemory`，和生成视频的分开。
- 自己部署的模型（`packages/models/src/self-hosted`，[MAGI-2 调研](docs/research/magi-2-self-hosted.md)，[H3 调研](docs/research/minimax-h3-self-hosted.md)）真的生成，但不收钱：`simulated` 是 `false`，`free` 是 `true`。要不要用付费的按钮和确认，看 `isPaidModel`，不看 `simulated`；防重复提交照旧。金额写“不另外计费”（`formatPrice`），由模型的 `free` 决定，不看金额是不是 0；分开合计时用 `billingOf`。换模型、改分法之后会从不花钱变成真的花钱的，包括撤销，都要先写明（`describeTurnsReal`）。机器平时是关着的，也可能一直出错：
  - 提交之前先用 `checkMachine`：没有开抛 `MachineOffError`，等它；地址或密钥不对抛 `RejectedError`，马上结束。`POST` 回答 5xx 是状态不明，不重交。
  - 交出去之后查不到进展的，都经过 `apps/worker/src/video.ts` 的 `waitForMachine`：原因和开始的时间记在 `jobs.stall`、`stalled_since`，人已经要取消的马上结束，到时间用 `stopFree` 停下，之后能接着查。编号查不到时先 `confirmLost`，连续几次才算。新的一种出错也要走这里，不能一直等。
  - 界面用 `job.stall`、`describeStall` 和 `activityOf` 的 `off`、`stalled`，各处说法一致，不显示进度条，也不算“生成中”（`isIdle`）；`job.canEnd` 时给“结束，不再等”。写时限用 `MACHINE_WAIT_MINUTES`，不另写数字。
  - 一段里有的有录音、有的没有时，录音用不上，用 `unrecorded` 写明，不能悄悄丢掉。
  - 没有设置过时，`readVideoModels` 不列出它。
  - 是不是自己部署的看 `isSelfHosted`，不写某一种接口的名字。再加一个跑在 vLLM-Omni 上的，只写它的 `VideoKit`（表单、时长怎么读、机器上是不是它）和 `PromptSpec`，登记在 `self-hosted/index.ts` 和 `registry.ts`；连接、查询、取消和时限都在 `vendor.ts`、`server.ts`，不另写。
  - 出图也能用自己部署的（`self-hosted/h3-image.ts`）。会不会花钱看 `ImageModel.free`，任务看 `isFreeJob`，页面上用 `isPaidModel`，不看 `simulated`。它没有编号：断开、出错都算没有画成，不标成状态不明，也不自动再交。提示词里的“图1”用 `markPictures` 换成它认的写法，换好再存。
  - 英文的拍摄说明（`packages/shared/src/english.ts`，存在 `shots.english`）：和它一起存下写的时候看着的中文（`source`），中文改了就算对不上，由 `staleSources` 判断，别处不另外比。哪些能用、缺什么只由 `packages/models/src/english.ts` 的 `pickEnglish` 决定；看英文的模型写 `readsEnglish`，不看的用 `withoutEnglish` 去掉，报价和过期才不会跟着变。不锁声音时（`isHeard`）提示词里不能有英文以外的文字，加了会写进提示词的内容，要想好这时怎么办，`checkPrompt` 会拦。写了英文的镜头不写白模的按秒动作，画面照样照着白模。没有白模时，写了英文的镜头也不自动加景别和运镜，免得和英文打架；`source` 里记着它们，改了就算对不上。以前写的没有记，不能当成改过。英文提到了谁没有在这个镜头出场，用 `findAbsent` 找，有画外音的不算；agent 存的时候只看正文和现在的称呼，旧名和写在声音里的，到生成之前才说。
  - H3 的草稿和定稿是两个模型，接口和机器是同一个；提交之前用 `mismatch` 核对机器上是哪一种。成片的长度按 `outputSeconds` 核对，录音照 `lockedSound` 准备。它平常总要锁一条声音，没有录音就锁静音（`locksSilence`），不然会把提示词里的中文念出来；只有 `isHeard` 时不锁。
- 歌和配乐（[ADR 0040](docs/adr/0040-songs-are-made-on-the-owners-machine.md)，以后的 MV 见 [docs/mv.md](docs/mv.md)）是任务表里的 `song`、`score` 和 `song_parts`（对歌词、分人声），属于作品，不属于镜头：
  - 有哪些模型只写在 `packages/models/src/music.ts` 的 `MUSIC_MODELS`。接别家的：加一行，在 `openMusicVendor` 和 `apps/api/src/music.ts` 的 `checkModel` 里按接口分开，实现 `MusicVendor`；收费的 `free` 填 `false`，网页上的按钮要换成付费的那一套。自部署的再加一个，还要另写迁移让 `is_on_own_machine` 认得。没有模拟的。
  - 机器的接口是 `deploy/yue2` 和 `deploy/music` 的 `server.py`，改了要照样能用旧的：`/health` 里没有 `listens` 的是旧服务，不发它不认识的字段。假的在 `test/support/music-machine.ts`，改了接口一起改。
  - 收到的整份先存进数据库，再由 `apps/worker/src/music.ts` 拆开。zip 只用 `readZip` 读，写明要哪几个、各多大；每句的时间只用 `readListening` 读，不对就当作没有对成，歌照样留下。
  - 存的都是和上传的音乐一样的 WAV，所以选用就是在 `musics` 里加一行，和任务的结果是**同一个文件**：删音乐时不能删还有任务引用的。歌词的时间、人声和伴奏在 `song_details`，主键是声音文件，候选和选用之后是同一份。
  - 可疑的字由 `packages/shared/src/music.ts` 的 `findDoubts` 算，网页和 agent 同一份，都写成“可能”。歌词存主人写的，发出去才用 `toModelLyrics` 换写法。
- MV（[设计](docs/mv.md)，[ADR 0039](docs/adr/0039-a-music-video-follows-its-song.md)）是另一种作品，`Work.kind` 是 `mv`，数据库里叫 `works.work_kind`：
  - 切点的规矩都在 `packages/shared/src/song-cut.ts`，网页、接口和 agent 同一份：首尾怎样接、吸到哪里、算不算切断字、要拍几秒、唱的是哪几句、换歌时怎样挪、拍好的视频放哪一截（`cutInVideo`）。写只用 `apps/api/src/song-cut.ts` 的 `writeSongCut` 和 `chooseSong`，总是整支一起写，返回的 `before` 交回去就能撤销。要去掉的镜头写进 `removes`（用 `removedFrom`），带着看到的 `seen`；镜头、场或段上加了主人会写的、会花钱的内容，也要算进 `readCutShots` 的 `seen`，加了引用它们的表，也要在 `readLinks` 和 `restoreShot` 里接回来。页面发的版本号是改之前看到的那一版（`useCutting` 的 `change` 自己记着），不能换成最新的。
  - 一个镜头独占一场。漫剧才有的事，在接口里用 `requireSeries` 拒绝，写明在 MV 里去哪里做；加了会新建、挪动或删除集、场、镜头和台词的接口，也要想好 MV 能不能用。给人看时用 `bySection` 按歌的段落分组，不说第几场、第几集；集的名字用 `episodeLabel`，第三个参数写 `kind`。
  - 时间表由 `followSong` 照切点排，镜头不跟着台词延长，也不跟着裁切变短（`EpisodeTimeline.followsSong`）；歌词在那里现算成“唱的台词”，不写进 `lines`。
  - 用哪首歌照旧在成片的设置里，只能由 `chooseSong` 换，成片页改不了（`requireSameSong`）。
  - 照着歌的哪一截拍的记在快照的 `span` 里，切点在拍好的范围里挪不算过期。导进来的平常不会过期，在 MV 里要看它对不对得上歌，由 `importedMismatch` 算。
  - 顶栏的步骤在 `shell/steps.ts` 的 `MV_STEPS`，页面在 `apps/web/src/mv`。改切点都经过 `useCutting`：先在页面上改，再一版一版地发，没收到回答的用同一个编号再发。
- 一集的时间怎么排，只写在 `packages/shared/src/timeline.ts`：每句说之前停多久由主人写（`pauseMs`，快照里和平常一样时不写），台词念不完时镜头延长，视频长了裁掉、短了停在最后一帧，合成一段的各用自己那一截。整集预演和成片用同一份，视频请求里台词的时间也由它的 `layOutLines` 排，不要在别处另算。没有选用时该看哪个候选，用 `stages.ts` 的 `pickCandidates`。
- 视频里的人声是不是我们的配音，由后台比（`apps/worker/src/voices.ts`，算法在 `packages/media/src/voice-match.ts`），记在 `heard_voices`；以前的视频也由它自己补上（[ADR 0004](docs/adr/0004-voice-before-picture.md)）。改了算法就把 `VERSION` 加 1，全部重新比。波形对不上的，再由 `voice-respoken.ts` 当作照着重新说了一遍找一次，算不算由 `isRespoken` 决定，界线怎么量的写在 ADR 0004，改了要重新量。声音用视频的还是用配音，由 `timeline.ts` 的 `voiceOf` 认，整段一起；主人自己选的由 `final-cut.ts` 的 `applyVoices` 换上，看时间表之前都要先过它（`applyFinal` 连裁切一起做）。别处只用 `playsVideo(voice)` 看放的是不是视频的，不要另外判断；一句录音是完整的、只剩一部分，还是不是它，用 `heardAs`。候选上的 `soundNotes` 写明没有说完的。没有台词的视频由 `talking.ts` 听有没有人说话，记在 `talk_ms`；拿不准的算没有，照样放，吼叫、哭笑和喘气不算说话，算不算由 `timeline.ts` 的 `isTalking` 决定。哪些镜头没有声音用 `isQuiet`，成片里放不放由 `playsOwnSound` 决定（`ambienceOf` 是 `clear` 的平常就放），别处不另外判断。`playsVideo` 时，放 `picture.soundId`，不再放台词的 `speech`；一句话可能说到下一个镜头里去。测试只用程序合成的声音（`test/support/voice.ts`），真人的录音不能放进仓库。
- 现场声和环境声（[ADR 0030](docs/adr/0030-location-sound-is-another-job.md)）是任务表里的 `sound`，不另开一套提交、批准和取消：
  - 现在怎么样、能不能做、为什么做不了，都由 `apps/api/src/sounds.ts` 的 `planSounds` 算，网页、agent、批准和自动补用同一份。用哪一条永远是最新做好的能用的那一条，`readFieldSounds` 和 `readBeds` 只读它。主人听过留下的跟着声音的编号走（`ShotCut.fieldId`），放不放用 `playsField`，换用 `chooseField`。交上去了还没有结果的用 `isSoundPending`，停着的不能写成正在做。
  - 后台走视频的那几步（`video.ts`），只有 `materials.ts` 的 `readRedo` 另外准备：哪几段在说话从原来的视频里量（`packages/media/src/location-sound.ts`），不从台词的时间算。取出来的声音由 `voices.ts` 处理好再存，里面的人声已经去掉，别处不用再管。
  - 哪个模型能做看 `VideoModel.sound`，提示词也在那里写，里面只能有英文。
  - 环境声怎样铺、怎样渐变只在 `packages/shared/src/bed.ts`，写成音量的折线（`Cue.levels`），预览的 `sounds.ts` 和导出的 `mix.ts` 都照着它放，不另外算渐变。叠在配音下面的 `Cue` 写 `layer`。
  - 英文的拍摄说明可以只有 `sound`，这时拍的时候当作没有写英文（`pickEnglish`）。锁着配音的视频，`sound` 不影响它过没过期，见 `changes.ts` 的 `englishOf`。
  - 读任务表时，`segment_id` 和 `location_id` 上现在也有 `sound` 的，只要视频或图片的，写明 `kind`。
- 照角色的标准音重说台词（[ADR 0031](docs/adr/0031-lines-are-respoken-in-the-characters-voice.md)）也是 `sound` 任务，多一列 `speaker_id`，一个人一条：
  - 只要现场声的，写明 `speaker_id is null`，不然会把重说的算进去。现在怎么样、能不能做由 `apps/api/src/revoicing.ts` 的 `draftVoices` 算，接在 `planSounds` 里；报价和提交时 `voices` 不能和 `fields`、`beds` 一起写。
  - 台词、几时说都照拍好的那条视频的快照，不读现在的；现在的改过就不让做。提示词里 `<d>` 以外只能有英文，语气用 `english.tones`，它不进视频的快照，所以不会让视频过期。
  - 听写和相似度由后台在 `apps/worker/src/revoicing.ts` 做，结果存 `heard_voices.speech`，**存的是量出来的，算不算有问题每次由 `judgeSpeech` 判断**，改界线不用重新听。`problems` 只有编号和数字，能写进给 agent 的说明；有台词内容的在 `details`，只放进 `data`。
  - 核对没有过的由 `retryOnce` 自动换种子再做一次，`voice.retryOf` 记着是照哪一条自动做的，不会再有第三次。主人听过选定的（`isKeptVoice`）不自动重做，自动重做的、补着核对以前的，也都不替换它，由 `readCombined` 去掉；他自己再点的才换。改了它，记得批准时的说明也写着。
  - 几个人的接成一条存在 `revoicings`，选哪几条在 `combineTakes`，成片用哪一条在 `readRevoiced`。放不放由 `final-cut.ts` 的 `applyVoices` 决定，主人选过的跟着 `soundId` 走，别处不另外判断。
  - 听写在单独的进程里（`packages/media/src/ears-child.ts`），用 `openEars` 打开，没有模型时是 `null`，要写成“没有核对”，不能当成核对过了。测试给假的 `openEars`，不用真的模型；换了模型或者对字的办法（`speech-check.ts`），拿真的片子重新量，数字写进 ADR。
  - 不先配音、照标准音直接拍的（[ADR 0032](docs/adr/0032-lines-are-filmed-in-one-go.md)）：能不能这样拍由 `segments.ts` 的 `speaking` 算，和用哪个模型无关的写在 `missing`。`snapshot` 永远是照配音拍的那一份，`spoken` 是照标准音说的，要发出去的用 `snapshotToFilm`；比较过没过期，照候选自己的 `snapshot.voice` 挑哪一份。看缺不缺配音之前先看 `speaking.isUsed` 和 `isStuck`，照标准音说的不能催人配音。它的任务里是 `request.voice`，拍好之后视频自己算那个人的一条，后面都走上面这一套。几时说只是估的，真的时候由听写记下，别人的几句在 `speech.others`，请他们重说时照它。还有人没有照自己的标准音说过时，先放视频自己的声音，由 `Revoiced.isPartial` 写明；前一个人没有说完、后一个人就开口的，由 `findCutOff` 找出来，不自动放。写给人看的话，先看 `picture.isNative`：它没有声音不是因为没有配音，不能催人去配。
  - 标准音做一段、定稿都只有主人能做（`apps/api/src/reference-voices.ts`），agent 只能看。一个人到哪一步由 `voiceStepOf` 算，网页上的说法在 `voices/words.ts`，都围着“音色”说，不让主人先学“标准音”这个词。
  - 还差谁的标准音由 `apps/api/src/character-voices.ts` 算，设定页、顶栏、首页、画布和 agent 用同一份：只算挡着镜头的（`lacksVoice`）。写着“还没有定稿的标准音”的地方都用 `voicesPath` 带到设定页那一块，问题的 `kind` 写 `voice`，`id` 是作品的编号。一起做是页面一个人一个请求，一个失败不影响别人。
  - 点一次做好几个人的声音在 `voices/usePrepare.ts`：没有试听的音色先做试听（花钱，同一个音色只交一次），再各做一段，停在等人听。走到哪一步只看服务器上的；还要给谁做、没收到回答的请求编号记在 `sessionStorage`，刷新之后接着做，不自动再交花钱的。要多少钱、为什么做不了，由 `voices.ts` 的 `readAuditions` 算在 `SpeakerVoice.audition` 里。
- 整集预演用 `apps/web/src/preview` 的 `<EpisodePreview>`，放在换镜头时不会重建的地方，例如 `WorkspaceLayout` 的 `footer`。**播放不能换页面选中的镜头**：换了的话，手边的付费按钮会变成另一个镜头的，点下去就花错钱。`onShotChange` 只在人自己选的时候调用；页面要标出正在放哪个，用 `usePlayingShot`，样子要和选中分得清。播放器（`player.ts`）不依赖 React，以声卡的时钟为准；视频一直静音，配音和视频自己的声音都由 `cues.ts` 列出、`sounds.ts` 放。改了它，跑 `e2e/preview-playback.test.ts`，它从外面量换镜头晚了多少、声音和画面差多少，机器很忙时不准，要单独跑（GitHub 上带 `@单独跑` 标记的不和别的一起跑，再有这样的测试也加上）；再用 `PREVIEW_LONG=1` 跑 `e2e/preview-long.test.ts`，看 60 个镜头时内存会不会涨。别的页面要打开全屏的预演，用 `useFullPreview`，写明从哪个时间开始：顶栏的总是从头，窄条和抽屉放大时接着现在的位置。页面里有这一集的窄条或抽屉时，它会先让那里停下，关掉后让那里停在看到的地方。
- 成片（[ADR 0024](docs/adr/0024-final-cut-follows-one-plan.md)）：
  - 每一刻看到什么、听到什么，只由 `packages/shared/src/final-cut.ts` 的 `planFinal` 算，预览和导出都照它做，不要在别处另算。加了新的设置：写进 `finalFields` 和 `DEFAULT_FINAL_SETTINGS`，读以前存下的由 `completeSettings` 补上；再写进计划，两边都要做到。
  - 视频铺满画面还是整个放进去、四周补黑，只由 `packages/shared/src/framing.ts` 的 `fillsFrame` 决定，预览和导出都用它。
  - 裁切由 `applyCuts` 做，`/api/episodes/:id/timeline` 已经裁过，`/api/episodes/:id/final` 里的没有裁过，页面照着正在改的设置算。能裁多少用 `trimLimits`，不能裁到台词。
  - 字幕断行在 `caption.ts`，字宽取自字体；不能用分词，也不能用别的各处可能不一样的东西。换了字体要重新取字宽。画图在 `packages/media/src/caption.ts`，网页用 `/api/captions` 拿到的和导出叠上去的是同一张。不要为了画图放开 SVG（`image.ts`）。
  - agent 能放主人电脑上的一段音乐（`edit_final` 的 `music.file`）：文件由 `gfs mcp` 用 `owner-file.ts` 的 `readOwnerMusic` 读，和这一步一起经 `door.ts` 的 `/tools/:name/file` 交过来，再走网页上传的同一个接口，不另写核对的规矩。编号从内容算出（`final.ts` 的 `idOf`），所以同一个文件不会存两份。
  - 上传的音乐、录音和视频都经过 `uploads.ts` 的 `storeUpload`。音乐的文件头正好 44 字节，网页的 `preview/music.ts` 靠它按位置读。
  - 成片页改了什么，正在放的预览马上换上（`revision`）；别处改的仍然等人点，时长变了的先停下。字幕、音乐和渐变要和正在放的画面用同一份计划。停着时不盖黑，不然看不到裁在哪里。
  - 导出：接口在 `routes/exports.ts`，活由后台的 `apps/worker/src/exports.ts` 做，编码在 `packages/media/src/export-video.ts`，混音在 `mix.ts`。不进 `jobs`，不花钱。只照 `exports.plan`（`ExportPlan`）做，不读现在的内容；计划里加了会影响画面和声音的，要让 `compareExports` 说得出哪里不一样。改了画面或声音的做法，跑 `e2e/final-export.test.ts`，它把导出来的和预览逐帧比。
  - 素材包里有哪些文件、叫什么、说明写什么，都在 `packages/shared/src/pack.ts`，名字一律过 `toFileName`；`writeZip` 会拒绝跑到别的目录去的和重名的。
  - 导出做到一半的放在媒体目录的 `.exports` 里，名字对、帧数也对的小段才能接着用。有一个镜头或者音乐做不出来时抛 `SourceError`，写明是哪个、为什么、怎么办；先试过 FFmpeg 自己是好的，才怪到镜头上，不然主人会白花钱重新生成。重启之后除了小段，别的都删掉重做。做完、取消、失败都要删掉。备份不带它，恢复之后从头做。
  - 裁切跟着候选走，换了候选就不用，用 `unusedCutOf` 写明；换回来还在。
- 导入的视频、歌和片名（[ADR 0038](docs/adr/0038-videos-made-elsewhere-become-candidates.md)）：
  - 导入的是 `model` 为 `imported` 的成功的视频任务，用 `addImportedVideo` 写，文件先过 `packages/media/src/import-video.ts` 的 `convertVideo`。`input.request` 里没有提示词，`video_mode` 是空的；读视频任务的地方要认得，认它看 `input.imported`，界面看 `candidate.imported`、`picture.isUploaded`。它不会过期，由 `compareCandidates` 分开，别处不另外判断。能收的格式和上限在 `media.ts` 的 `VIDEO_IMPORT_…`。
  - 主人电脑上的视频由 `gfs mcp` 的 `importVideos` 一个一个读、一个一个交，每个是一步，编号从内容算出（`content-id.ts` 的 `idOf`）。
  - 时间对到帧上只用 `packages/shared/src/frames.ts`。存的是整数毫秒；几十个镜头累加时用 `exactLength`，不把取整过的直接加。裁切用 `snapTrim`，页面和 agent 同一份；`tailMs` 是负的表示结尾多放。一集每秒几帧在 `timeline.frameRate`，导出计划里用 `planFrameRate` 读，没有写就是 25。
  - 音乐是不是主声只用 `isSong` 认。镜头自己的声音、现场声放不放，`playsOwnSound`、`playsField` 都要把 `music` 传进去。
  - 唱的台词在 `packages/shared/src/lyrics.ts`：排过之后那一句有 `sung`，没有 `speech`，不能当成没有配音。服务器上哪几句是唱的用 `sung.ts` 的 `readSung`，镜头里看 `content.sung`、`LineSpeech.sung`。加了催人配音的地方，都要先去掉它们。画外唱的在 `content.sungOffscreen`：`snapshot` 里没有这几句，镜头照平常拍；`content.shots` 里还有，比较、报价和发出去的都只看 `snapshot`。
  - 歌词对好的时间搬到台词上，只用 `packages/shared/src/song-times.ts` 的 `lyricsFrom`，只认一字不差的；网页和 agent 同一份，要的内容是 `FinalView.musics` 的 `phrases`。歌有没有放出来由 `gapsOf` 的第三个参数说，生产的几处都要给。
  - 转换时画面和声音不能各自挪，晚出来的用 `leadMs` 补。成片里的小段叫 `part-`，编码的写法改了、和以前的接不上时要换名字。
  - 片名和名单的位置、大小和渐变只在 `packages/shared/src/titles.ts`，图由 `caption.ts` 的 `drawTitle` 画，预览和导出同一张。
- 示例作品的内容和建法在 `apps/api/src/samples`，网页第一次打开时的按钮（`POST /api/samples`）和 `npm run demo:create` 用同一份，都走平常的接口，不直接写库。
- 示例作品的插画和“模拟画面”的标记由 `apps/worker/art` 里的程序画出，画好的图片提交进仓库。不要直接改图片：改程序，再执行 `npm run demo:draw`（用 Playwright 的 Chromium），把图片一起提交。只用自己写的画法，不放第三方图片。
- 模拟视频（`packages/models/src/simulated`）和真的供应商一样，只从提示词得知每张图是什么。改了提示词的拼法，`simulated-direction.test.ts` 会查出它看不懂的地方。
- 金额一律是以分为单位的整数，字段名以 `Cents` 结尾。
- 用户输入的文字用 `textSchema()`，整数要有上限，否则会在写库时才出错。
- 迁移只能追加，已合并的不改；几个分支同时在做时编号先分好，合并的先后不一定照编号，所以不能依赖还没有合并的另一条；同时更新 `packages/db/src/schema.ts`。
- 服务器自己的密钥（数据库密码、`SESSION_SECRET`、主密钥 `SECRETS_KEY`）只从环境变量读取，新变量写进 `.env.example`（不含真实值）。日志和错误信息里不能出现密钥、密码和它们的哈希。
- 供应商的密钥由主人在网页里填，加密存在 `providers` 表（[ADR 0013](docs/adr/0013-provider-keys-in-database.md)）。只用 `@green-fruit/models/text` 的 `sealKey` 写、`connectionOf` 读，解密后只留在内存里；接口只返回末 4 位。密钥会发到哪里（接口类型、鉴权方式、地址、区域）写在附加的校验内容里，增加会影响去向的设置时，也要加进去，并要求重新填密钥。
- 访问由人填写的地址，只用 `packages/models/src/text/connection.ts` 的 `withConnection`，不直接用 `fetch`：它在建立连接时检查实际的 IP，不跟随跳转。供应商返回的下载地址也一样，还要先用 `downloadProblem` 核对域名。只有自己部署的模型（`allowsLoopback`）能直接连写明是本机的地址，别的都要在 `MODEL_ALLOWED_HOSTS` 里放行，不要放宽。
- 使用语言模型：用 `openDefaultTextModel` 打开某个用途的默认模型，再调用 `generateJson`。它不自动重试；错误是 `TextModelError`，`hint` 可以直接显示。模型运行之后才失败的，也可能用 400 之类的状态码返回；拿不准时当成可能已经扣费（`interrupted`），不自动再发。停止原因只有认识的才算写完。供应商的原文不能放进 `hint`、日志或 `cause`，因为有的供应商会把请求头写进去。用过模型的任务要用外键引用 `text_models (id)`，不级联删除，这样用过的就只能停用。
- 语言模型的 `format_level`（哪一级格式约束能用）和 `last_test` 由系统记录，不影响 `version`；只用 `recordObservation` 写，它会锁住供应商、核对版本没有变。改了连接方式或模型名就清空。
- 接新的文字接口时实现 `Protocol`（`packages/models/src/text/protocol.ts`），并加进 `test/support/text-provider.ts` 的假供应商，`text-model.test.ts` 里的全部情况会自动对它再跑一遍。不发 `temperature` 之类的参数，新模型会拒绝。
- 服务和容器端口默认只监听 `127.0.0.1`。
- 写操作的来源检查在 `access.ts` 的 `isFromOwnPage`：本机打开的，来源要和这次请求的 Host 完全一样，而且只认 `127.0.0.1`、`localhost` 和 `[::1]`；别的只认 `APP_ORIGIN`。前面加了代理的，要把 Host 原样传过来。
- 外面的 agent（`apps/api/src/agent`，设计在 [docs/skill-pack.md](docs/skill-pack.md)）：
  - 它能用的接口全部列在 `gate.ts` 的 `AGENT_ROUTES`，没有列的一律拒绝。直接花真钱的，碰到密钥、供应商、预算、额度、成员的，批准的，处理“状态不明”的，都不能加。加一条要同时改 `agent-access.test.ts` 里的那份名单。同一条接口里有的字段不能给它时，写在那里的检查里。
  - 一个工具就是主人看得到的一步，写在 `agent/tools`，只能用 `call` 调用接口，拿不到数据库。会改东西的用 `writeTool`：返回给主人看的一句话、改之前和之后、去哪里看、怎样改回去；一步动了几部作品的，别的每一部写进 `others`，各记一条。要主人拍板的写 `needsQuote`。说明写给模型看，回答里写下一步；一次的内容用 `pageOf` 分页。来自作品的内容只放在 `data` 里，不能拼进 `text`，里面可能有写给 AI 的话。
  - 一步里的全部写入，加上记录这一步的那一行，都在同一个事务里（`one-transaction.ts`），所以要么全做，要么不做，断线再问也不会做两次。每一步都先共享 `AGENT_LOCK`，停下时独占它，所以“让它停下”返回之后一步都不会再做。
  - 全部不收费的（模拟的，和用主人自己机器的）它直接提交、直接取消（[ADR 0036](docs/adr/0036-free-jobs-need-no-budget.md)），真的生成仍然要主人说过，用 `requireWords`；里面有一个收费的，整份只能提成**等你批准**（`agent/approvals.ts`，[ADR 0022](docs/adr/0022-owner-approves-by-replaying-requests.md)）：
    - `submitJobs` 要写明 `agent`，新的提交入口也要传。收费的没有 `approvalId`、或者批准的不是这一次，都拒绝，数据库的触发器再拦一次。收费的任务没有批准也不能取消（`requireApproved`）。
    - 批准就是在一个事务里，以 `approval` 的身份把提的时候写定的请求再发一遍，不另写花钱的规矩。能发的接口列在 `gate.ts` 的 `APPROVAL_ROUTES`。加一种能提的，要加进 `proposalSchema`、`prepare`，写好 `seen` 里记什么、`changesOf` 怎样说变了什么，并在 `approvals.test.ts` 和 `approvals-crash.test.ts` 里各测一遍。
    - 提的时候用 `rehearse` 真的做一遍再撤销，给人看的价格和内容都从建出来的任务里读，不另算。
    - 额度（`agent/allowances.ts`，[ADR 0023](docs/adr/0023-allowance-approves-on-the-spot.md)）是当场替主人批准那一份，不另走一条花钱的路。用掉多少只从任务加总，不存。给、改、收回和花之前都先 `lockWork`，锁住之后再读还剩多少。只管新的提交。
    - 批准、不批准、给额度、改和收回的接口只登记在网页那一份（`approvalRoutes` 和 `allowanceRoutes`），不要挪进 `addRoutes`。
  - 成片的三个工具在 `tools/final.ts`：还差什么和改了什么的说法都在 `packages/shared/src/final-words.ts`，和网页同一份，只有编号和个数的才写进 `text`。关掉“AI 生成”由 `gate.ts` 拦，工具里没有这一项。它开始的导出用那一步的编号做 `requestId`，让它停下时靠这个找出来（`agent/exports.ts`）。
  - 看候选用 `contact-sheets.ts` 拼成一张图。每一格是哪一张，由 `composeSheet` 写在画面上面的一条里，不挡住画面，编号旁边的文字里带 `jobId`：只用文字说“第几行是第几张”，agent 真的认反过。图里、文字里和 `data` 里都照编号从小到大排；图里看得到的，`data` 或文字里都要有它的 `jobId`。和候选有关的回答和参数都带网页上的编号，用 `numbered` 算（按生成的先后），选用时用 `requireNumber` 和 `jobId` 核对，不然主人说“用候选 2”会选错。
  - 改回去走 `undo.ts`：核对保存编号还是不是 agent 写完的那一次，不是就说明，不硬改。凡是会删掉东西的，先在 `lockUndone` 里把会动到的锁住，再看主人有没有在上面加过任何东西，加过就不删：能在上面加的新内容，都要算进 `readState`。自己建了哪些、改了什么，由写的那个接口返回，不比较前后两次读到的，中间可能有别人写的。那里的几种办法存在数据库里，只能加，不能改意思。
  - 新加的表照别的表一样，在迁移里调用 `watch_changes`，类别用 `agent`；右边一栏和“去看”靠它马上更新，不定时读取。主人在看哪里由 `viewing.ts` 记在内存里，只在 `studio_status` 里给，而且只给主人自己的。
  - 插件在 `plugins/green-fruit`，Claude Code 和 Codex 用同一份。里面有两个 skill：`green-fruit-novel` 把小说改成剧本，到存进 studio 为止；`green-fruit-studio` 从剧本往后做。两份的 `description` 要分得清谁先谁后，改了其中一份就把另一份也看一遍。`SKILL.md` 只写怎样做、什么时候停下来等主人，细节放 `references`，怎样调用写在工具自己的说明里，不写两遍；每次改了插件，`plugin.json` 的 `version` 要加，不然更新不会生效。`.mcp.json` 里不写 `${…}`，Codex 不展开它；接不上时由那段 `sh` 自己回答为什么，靠 `apps/cli/src/mcp.ts` 在不在认出旧版，所以这个文件不能改名。Codex 只等 MCP 服务一秒，慢的电脑光启动 Node 就不止，所以 `gfs mcp` 先由 `mcp.sh` 应答 Codex 的头两问，再换成 Node：回答是打包时真的问一遍存下的，`mcp.sh` 里不拼别的内容，只认 Codex 的写法和一个协议版本。`test/agents` 里的 Codex 换了版本，写法或协议变了，那里的测试会不过，因为给它的 Node 故意慢 3 秒，要照新的改。Node 那边，`gfs mcp` 在 `main.ts` 里单独走，不加载别的命令；用旧协议的，`mcp.ts` 先自己应答“你好”和工具清单（读 `agent-tools.jsonl`），答完才加载 MCP 的程序库，由 `mcp-server.ts` 接手，所以 `mcp.ts` 里不能导入任何程序库；改了工具之后，用 `npx vitest run apps/cli/test/mcp.test.ts -u` 重新生成 `agent-tools.jsonl`。改了工具、插件或 `gfs mcp`，先 `npm ci --prefix test/agents`，再跑 `npm run test:agents`：它用真的两家接假的模型，从剧本做到导出。新的命令和设置也写进 `docs/install.md`，网页上的在 `AgentSetup.tsx`。
  - 不花钱、agent 也能做的事，网页上缺了条件时写明可以让它做，照着 `AgentCanSplit`；从代码启动的没有给它用的门（`canConnect`），就不写。
  - `gfs mcp`（`apps/cli/src/mcp.ts` 和 `mcp-server.ts`）只转发，不放规矩；标准输出只能有 MCP 的内容。例外是启动 studio，和 `apps/cli/src/novel` 里读小说、核对笔记和剧本的四个工具（[ADR 0027](docs/adr/0027-novels-are-adapted-by-the-agent.md)），它们自己做；放进成片的音乐（`withMusic`）和要导入的视频（`importVideos`）也由它读，读完交给 studio，能不能用由 studio 决定：
    - 都只读，不能加会写文件的。主人的文件只用 `owner-file.ts` 的 `readOwnerFile`、`readOwnerMusic` 和 `readOwnerVideo` 读，不要另外开文件；放宽它能读的位置和格式之前先问主人。
    - 认章节的规则在 `headings.ts`（一行像不像标题）和 `chapters.ts`（前后接不接得上）。认不出一种新写法时，在 `novel-chapters.test.ts` 加一条再改；正则只看 60 个字以内的行。
    - skill 里教的剧本写法、笔记的写法，要和这里认的一样，`plugin.test.ts` 会把说明里的例子真的核对一遍。
    - 核对剧本用的是真的拆剧本的程序，不另写一份规则。只有多长是自己估的，依据写在 `script-check.ts`；改了要拿真的拆好、改好时长的几集重新量。
    - 工具的格式改了之后，和 `agent-tools.jsonl` 一起用 `-u` 重新生成 `novel-tools.jsonl`。全部工具的说明合起来不能超过 32000 字，`mcp.test.ts` 会查；现在空着的约 1500 字是留给 MV 的，别的先从已有的里省，或者并进已有的。要主人原话、先问再做这类规矩不能省。参数的格式都经过 `describeInput`，它去掉对模型没有用的部分。
- 安装包（`apps/cli`，说明在 [docs/install.md](docs/install.md)）：
  - 只读写 `Home` 里列出的地方，测试用 `test/support/home-test.ts` 的临时目录，不碰真的 `~/.green-fruit`。给人看的错误抛 `Problem`，写明怎么办。
  - 会改变状态的命令都用 `withOperation` 排队；要独占数据的先 `lockStudio`。锁是系统的文件锁，进程一结束就放开，不要换成记编号的文件。
  - 上次留下的后台可能还拿着已经花了钱的结果。它的编号一直记在状态文件的 `leftovers` 里，等它退出了才能去掉，新的后台也才能启动；找它们用 `findServices` 或 `findLeftovers`，不要只看 `parts`。
  - 不删 `postmaster.pid`：里面的共享内存编号能挡住上次还没有结束的子进程。编号被别的程序占着时，由 `disownLockFiles` 改写。
  - 停止时先停后台，数据库最后停；后台没有时间限制，不能强行结束它，它可能正在等一份已经花了钱的结果。
  - 换掉整份数据只用 `swapData`；更新的每一步先用 `writePending` 记下，断电之后由 `finishPending` 接着做完或换回来。`pending.json` 和 `state.json` 新旧两版程序都要读，只能加可选的内容。
  - 更新时最后才启动后台。在它之前失败的，原样换回来；它启动过的，照恢复备份处理。
  - 恢复备份之后，还没有交给供应商的真实任务一个也不能自动再交，由 `settleRestored` 改成要人处理的。加了新的任务种类或新的“等着再交”的状态，也要在那里处理。给人看的说明里，自己部署的（`isFreeJob`）和要花钱的分开写。
  - 换电脑（`move.ts`、`backup.ts` 的 `--portable`，[ADR 0025](docs/adr/0025-portable-backups-are-rows.md)）和从 Docker 版搬过来，读写和核对都用 `tables.ts`。它从数据库里问有哪些表和列，新加的表不用另外写；自己算出来的列只核对、不写；不要用自动编号的列（`serial`、`identity`），它会拒绝。`data` 里的新文件会自动带上。
  - 搬走之后留下 `moved.json`，这一套不能再启动。新的会启动它、或者往里面放内容的命令，先调用 `refuseIfMoved`。换了电脑就用不了的新设置，例如用本机身份的，加进 `left-behind.ts`。
  - 从 Docker 版搬过来（`import.ts`）对旧的只读，照旧数据库执行过的迁移建一个结构一样的，逐表核对之后才升级，所以合并过的迁移不能改。测试用的旧数据在 `test/fixtures/studio-0010`。
  - 读自己的网页用 `readLocal`，不用 `fetch`：设了代理时，`fetch` 连本机的也交给代理。
  - 更新时，管理进程在全部能用之后清掉 `pending.json`。从那时起新的一版可能已经有新做的内容，绝不能再自动换回去，换之前都要先看它还在不在。
  - 传给服务的环境变量由 `serviceEnv` 列出，新的设置加进 `OPTION_NAMES`；新的数据文件放在 `data` 里，备份才会带上。
  - 听写的模型不是非要不可：没有下载成只说一声，不能让安装、更新和启动失败（`ensureSpeechModels`）。测试里写 `SPEECH_MODELS=none`，不然会真的去下载。
  - 下载的程序写死版本、大小和校验值，在 `tools.json`。运行时要用的文件放在各包的 `src` 或 `assets` 里，别处的不会打进包；新的依赖要有许可证原文，包里没有附的，从它的源码里找来放进 `packaging/licenses`，否则打包会停下。
  - `install.sh` 只用 POSIX 的写法，Mac 和 Linux 自带的命令都要认。变量后面紧接着中文时写成 `${name}`：Mac 自带的 `sh` 会把中文当成名字的一部分。
  - 改到安装和 `gfs` 的，看 GitHub 上“Mac”那一项：它在真的 Mac 上用一遍（`packaging/check`）。主人会用到的新命令，在那里也加一步。
  - 发布见 [docs/releasing.md](docs/releasing.md)。能写仓库的权限只在 `release.yml` 的 `draft` 里，那一步不取代码、不装依赖，也不执行打好的包。`latest.json` 旧的程序也要读，只能加可选的内容；安装和更新的那一条命令写在好几处，`plugin.test.ts` 会检查一样不一样。
- 测试写行为，用真实 PostgreSQL，不用内存替代品，也不模拟数据库。查两边同时发生时，用 `test/support/overlap.ts` 的 `slowly` 和 `overlap`，它等到一边真的被另一边挡住，不要靠等多少毫秒。平常用 Docker 里的；`npm run test:bundled` 换成安装包自带的，两种都要通过，所以测试里连数据库用 `postgresEnv` 和 `addressOf`，不能假定有端口。
- 依赖写固定版本，提交 `package-lock.json`。
- 不查看、不复制 moyin-creator 的代码和提示词（[ADR 0001](docs/adr/0001-independent-implementation.md)）。

# 镜头、生成和选用

## 禁止：画开场图，从开场图开始拍

**你不得用图片模型给镜头画开场图，也不得从开场图开始拍。** 一个镜头、整批都算；`fromOpenings` 平常一概不填，也不要劝主人做。现在已经不再出新的，只有他以前选好的。

为什么：开场图上的人是贴在背景最前面的，没有前后遮挡，所以开车的人会坐到车头上，吃饭的人会悬空坐在椅子外面；视频又锁住这一帧，从头错到尾。同样的镜头只给人物图和场景图、把坐在哪写进 `english`，姿势是对的。

- **平常这样拍**：人物的定稿图和场景图（地点的定稿图）由程序自动带给视频模型，别的都写进 `english`。有这两样就能拍，不算“还差开场图”。
- **不在禁止之内**：造型和地点的图照常用图片模型出，见 [settings.md](settings.md)。
- **例外只有一个**：主人在对话里点名，某几个镜头要从他以前选好的那张开始拍。先把上面这个毛病告诉他，他还要，就只做他点名的那几个：`scope` 填 `segments`，`fromOpenings: true`，`videoModel: self-hosted-h3`，先 `quote` 看还差什么。他说“都做好看点”“你来定”不算点名。
- 他以前选过开场图的镜头，你照样能拍：`fromOpenings` 不填或者填 false，这一次就不用那张图，照平常的办法拍，不用取消选用，也不用为它补英文和标准音。`quote` 会说是哪几个，告诉他一声。他自己在网页上拍，还是会从那张开始。
- 已经从开场图拍坏了、要照平常的办法重拍的：把 `english` 改好，写清坐在哪、被什么挡住。原来的候选就算可能过期，再填 `remakeExpired: true` 重拍，这一次不会用那张图。

## 改镜头

主人说的“镜头 3”是编号，用 `read_episode` 找到它的 `shotId`，再 `read_shot`。

- `read_shot` 会给出真正发出去的提示词，和不能生成的原因。改完再读一次，看原因没有了、提示词里说的就是主人要的。
- 站位写清开场时每个人在画面的哪一边、面向哪里。几个人同场的，照下面“几个人同场”那一节写。
- `blocking`（开场站位）是给不看英文的模型的一句中文。写好了 `english` 的，站位照 `english`，它空着就行，不要去补：补了 `english` 就对不上，要重写。
- 主人说“太暗了”“再近一点”这种，先想是哪一项：景别、运镜、动作、站位，还是地点的光。会影响整个地点或角色的，先问是只改这个镜头，还是都改。
- 动作按秒写，比笼统一句好很多，不做白模的镜头也这样写。写在 `action` 里：“0 到 1.5 秒，林晚推开门，雨水溅进来；1.5 到 3 秒，她看见空椅子，停住；3 到 5 秒，慢慢走过去坐下”。首尾相接，铺满时长；几个镜头合成一段的，从整段的开头算。一秒里只放一件事，台词几秒开口照 `pause` 留出来。
- 台词之间的节奏用每一句的 `pause` 调：说之前停几秒，平常 0.3。笑点之前等一拍的写 1 左右，抢话的写 0。改了会影响视频里开口的时间，所以在生成视频之前定好。
- 几个挨着的短镜头可以用 `arrange_shots` 合成一段，一起生成更连贯，但一处不满意要整段重做。先问主人。
- 删除只能由主人在网页上做。

## 几个人同场，镜头来回切

左右一反，看的人就分不清谁在跟谁说话。没有程序替你检查，全靠每个镜头写得一样。写这一场的镜头之前，先给全场定一句英文，写齐四样：谁在画面左边，谁在右边，各朝哪边，镜头都在哪一侧。例如：

`Staging for the whole scene: 林晚 on the left of the frame, facing right; 周野 on the right of the frame, facing left; the camera always stays on the window side of the table.`

- **每个镜头的 `english` 都照这一句写**，不要换说法。镜头都在两个人连线的同一侧，左右才不会反；要从背后或者过肩拍，也在这一侧挪。
- **只拍一个人的镜头也要写**他在哪一边、朝哪边，例如 `on the left of the frame, facing right, looking at someone outside the frame`。对面那个人不在画面里，就不提名字。
- **过肩的**，近处那个人写进 `cast`，写明他的背影在哪一边，例如 `周野's shoulder and back are out of focus on the right edge`。
- **每个镜头再写四样**：景别；坐在哪里、站在哪里；脚在地上，例如 `both feet on the ground`；画面里正好几个人，例如 `exactly two people`。
- **有人要走到另一边**，就写出他走过去的那几秒，之后的镜头照新的左右写。不写的话，接起来像突然换了位置。
- 以后补镜头、改镜头，先用 `read_shot` 看同一场别的镜头写的是哪边，照着它。看候选时也看左右反没反。

## 把镜头写活

写成固定机位、站着说话的镜头，拍出来人就站着不动。`action` 和 `english` 都照下面写。例子是 `english`，前一句是呆的，后一句是改好的。

- **第一次出场要有设计**：先露局部，从遮挡后面出来，或者镜头追上去，最后才给脸。一开始就要说话的镜头不这样写，脸要看得到。
  - `林晚 stands in the doorway.`
  - `Close on wet boots stepping over the threshold; the camera rises past a dripping coat hem and stops on 林晚's face as she pushes back her hood.`
- **说话时手上有事**：做的事和情绪有关，开口前后都在动，嘴不要挡住。台词的字不写进来。
  - `周野 stands and talks to 林晚.`
  - `周野 wrings out his soaked sleeve, leans across the counter toward 林晚 while he talks, then slaps the wet cloth down.`
- **听的人有反应**：写清哪一下让她变了，变成什么样。
  - `林晚 listens.`
  - `林晚 keeps wiping the glass; halfway through his words her hand stops, her eyes lift to him and her jaw tightens.`
- **相邻镜头要换**：机位、景别、镜头怎样动，至少换两样；不要连着两个固定机位。左右站位不换。
  - `Medium shot of 林晚. / Medium shot of 周野.`
  - `Over 周野's shoulder, the camera pushes in on 林晚 as she backs away. / Low angle from the floor: 周野 strides past the lens and the camera whips round after him.`
- **打斗写全四步，镜头跟着力走**：为什么动手，从哪里发力，碰到哪里，之后人和东西怎样了。
  - `林晚 and 周野 fight.`
  - `周野 grabs the bag. At 1 second 林晚 twists her hips and drives her elbow into his ribs. At 2 seconds he crashes backwards through a stack of crates, splinters flying. The camera lunges in with the elbow and drops with him to the floor.`
- **一段里有先后**：用 `then`、`as`、`At 2 seconds` 接起来，从特写拉开也写在里面。不写 `Static`、`locked off`、`stands still`；要安静，就写镜头慢慢推近，人还有小动作。只有特写例外：再推近容易推过头，只剩下巴，所以写镜头不动，或者写明整张脸一直在画面里，例如 `Her whole face stays in frame.`
  - `Static shot. 林晚 sits by the window.`
  - `Extreme close-up of a trembling cup; the camera pulls back to 林晚 by the window. At 3 seconds a car horn sounds and she turns, tea spilling over her fingers.`

`english` 里提到的、画面里看得到的每个人，都要在这个镜头的 `cast` 里，先加进去再写；只露背影的、在旁边听的也算。不在画面里的不要加，加了就会被画出来：改写成不提名字，例如 `turns toward the door`；在这个镜头里有画外音的可以提。`edit_shot` 会说谁还没有加。

一个镜头只放一两件大的，5 秒里放不下就拆成两个镜头。写了 `english`，景别和镜头怎样动就只照它，`size` 和 `cameraMove` 不会再加进去，所以都要写进 `text`，两边写成一样。用别家的视频模型时，选了 `cameraMove` 会自动写成“缓慢”：要快的就把它设成 null，写在 `action` 里。

## 坐着、躺着、在车里怎么写

姿势和遮挡全靠 `english` 的 `text`，按这几样写，一样都不要省：

- **景别写在最前面**：`Medium shot.`、`Close-up.` 这样开头。只写镜头靠近、不写景别，近景会拍成全景。
- **坐在、躺在什么上**：哪一把椅子、哪个座位；臀部和背靠着什么，脚在哪里。
- **什么在人前面，挡住哪里**：引擎盖、仪表台、桌面、被子，写明它比人离镜头近，挡住腿，还是挡到腰、胸口。
- **不许怎样也写明**：没有人坐在桌子上，没有人悬空。
- **谁在哪一边**：桌子的哪一边、哪个座位，从镜头看在画面左边还是右边。和同一场别的镜头写成一样。
- **几个人、几把椅子**：写总数，空着的也写明，例如 `the back seat is empty`。
- **从哪个方向看**：镜头在车外还是车里，在桌子哪一边，多高。不要正对着近处那个人的背，他会挡住对面的人：近处那一边空着不坐人，或者镜头放高一点、偏到桌子的一角。
- **一天里什么时候的光**：例如 `late night`、`early evening`，光从哪里来。和地点的定稿图不同时一定写明，不然会照图上的光。

坐车：

```text
Medium shot. Late night, not the daylight of the location picture. 林晚 and 周野 sit inside a parked car; exactly two people, the back seat is empty. The camera is outside, in front of the car at windshield height, looking in through the glass. The hood and the dashboard are closer to the camera than the people and completely hide their legs. Both are seated deep in the car seats, hips on the seat, back against the seat back, seat belts fastened. On the right of the frame 林晚 is in the driver's seat, the steering wheel in front of her chest and both hands on it. On the left of the frame 周野 is in the passenger seat, turned toward her. No one sits on the hood. The only light is the blue glow of the dashboard and a street lamp through the side window. At 1 second 林晚 tightens her grip on the wheel; at 3 seconds 周野 looks away to the side window. The camera slowly pushes in toward the windshield and stays outside the car.
```

围桌吃饭：

```text
Medium wide shot. Early evening, warm light from a lamp above the table, dark blue sky in the window. 林晚, 周野 and 沈青 sit on chairs around the same square wooden table and eat; exactly three people and three chairs. Everyone's hips are on a chair seat, back against the chair back, feet on the floor, and the table hides their legs. 林晚 is on the far side, facing the camera. 周野 is on the left side, in profile, facing right. 沈青 is on the right side, in profile, facing left. The near side, closest to the camera, is empty and has no chair. No one sits on the table and no one floats in the air. The camera is on the near side, slightly higher than their heads, looking down across the table. At 1 second 林晚 puts food into 沈青's bowl; at 3 seconds 周野 stops his chopsticks in mid-air and looks at her. The camera slowly pushes in and everyone stays in frame.
```

写好之后自己念一遍，照着能不能画出每个人坐在哪里、哪一截看不见；画不出来就是还没有写清。

## 打斗和环境声（自部署的 H3）

`read_shot` 里有 `english` 这一项时，用的就是它。中文是给主人看的，也以中文为准；`english` 是给模型看的同一个镜头。

- 打斗先写好中文动作，主人认可之后，再写 `english`：`text` 按秒写谁做什么，连同站位、景别、镜头怎样动和光线；`sound` 写听得到什么，例如脚步、兵器相碰、碎石、风声。除了角色的称呼，一个中文字都不能有，会被念出来；也不要写引号和对白。
- **整段没有台词、每个镜头都写齐了 `english`**，做出来才有打斗声和环境声。缺一样就没有声音，`notes` 会写明缺什么。
- 照配音拍的有台词的段，拍出来只有配音，没有打斗声（照标准音说的声音都有）；`english.text` 在那里让画面更准，`english.sound` 留着补声音时用，也要写，见下面。所以有台词的和纯打斗的不要合成一段：用 `arrange_shots` 的 `split` 拆开，或者先把台词挪到前后的镜头。
- 和白模一起用时，画面、站位和运镜照白模，动作的说明和声音照 `english`，白模里的按秒动作就不发了。所以先定好白模，再照着它写 `english`；白模改了动作，`english` 也跟着改，程序看不出这两样对不对得上。
- 改了中文、景别或者运镜，`english` 就对不上了，不会拿去拍。跟着重写，不要只改一半。
- 成片里，没有台词的镜头平常就放视频自己的声音。怒吼、喘气、哭笑也照放，要有就写进 `sound`。`read_final` 说像是有人在说话的，先不放：请主人听一遍，他说没有，再用 `edit_final` 的 `ownSound` 打开，不然重新生成。放多响是 `ownSoundVolume`。
- 导出之前，把 `read_final` 列出的没有声音的镜头，连编号一起告诉主人。没有音乐时，放到那里会突然安静下来。

## 补声音（自部署的原版 H3）

锁着配音拍的视频，除了人声都是绝对的安静，主人不要音乐时整集听起来是断的。补的时候画面和配音都不变：**现场声**一段一条，和画面对得上，例如脚步、衣服、碎石；**环境声**一个地点一条，垫在它的全部镜头下面。

1. 有台词的镜头也写 `english.sound`：看得见的动作按先后写发出什么声音，再写这个地方一直有的，例如 `boots crunching on gravel, a cloak snapping, steady cold wind`。用 `edit_shot` 只填 `english.sound`、不填 `text`，照配音拍好的视频就不会过期。照标准音直接拍的，声音已经在里面，不用补，改了反而会过期。
2. 用 `save_location` 给每个地点写 `sound`：没有人的时候听得到什么。只写英文，不写人声、脚步和音乐。
3. 视频选用之后，`quote` 填 `scope` 和 `sound: missing`，看能补几条、哪些做不了和为什么（没有列完时，`scope` 换成 `scene` 一场一场地看）；再用 `generate`，参数一样。用主人自己的机器，不收费，他说要做就直接提交，不用批准；每条比拍一段快一些。
4. 做好了成片里自动用上，不用选。换了候选要再补。`quote` 写着里面像是有人在说话、没有用的，请主人在成片页听那个镜头：他说没有，用 `edit_final` 的 `fieldSound` 打开，不然再补一次；主人听过留下的不会再重做。写着要主人处理、机器没开、等着的，照原因告诉他。写的声音改过、主人不满意的，用 `sound: remake`，`scope` 只填那几段。
5. 太响太轻用 `edit_final` 的 `fieldSoundVolume` 和 `bedVolume` 调，一个镜头不要就填 `fieldSound: false`。
6. 导出之前再读一次 `read_final`，把没有声音的、只有人声的镜头连编号告诉主人。

主人想以后都自动补，请他在作品设置里打开，你不能替他开。

## 照角色的声音重说（自部署的原版 H3）

配音每句分开做，锁进视频时又被 H3 重新合成一遍，同一个角色前后常常不像一个人。把拍好的视频照角色的**标准音**重说一遍，画面不变，台词和现场声一起出来；这时配音只用来定音色。主人说声音前后不一样、不像同一个人时用它。重说过的不用再补现场声，所以要重说的先重说。拍的时候就照标准音说的，念错了、不像的也用它补，画面不用重新拍。

1. 每个说话的角色都要有定稿的标准音，`read_settings` 填 `characterId` 看 `standardVoice`。你听不到声音，做一段、听过定稿都由主人来：用 `show_owner` 的 `voices` 带他去设定页的“角色的声音”。
2. 有台词的镜头，用 `edit_shot` 写 `english.tones`：每句一条英文的语气，照剧情和 `tone` 写，例如 `quiet, holding back anger`；`english.sound` 也写上。只写这两样，照配音拍好的视频不会过期；照标准音直接拍的，拍的时候就用了它们，改了会标成可能过期，只是想换语气时，不用重拍画面，照下面重说就行。
3. `quote` 填 `scope` 和 `sound: revoice`，看能重说几段、哪些做不了和为什么；主人说要做，再用 `generate`，参数一样。先拿一两段给他听，再做整集。不收费，不用批准，但一段里几个人说话就做几条，每条和拍一段差不多久，先告诉他。
4. 做好之后程序会听写核对，没有问题的自动放进成片，没有过的自动换种子再做一次。再 `quote` 一次：写着核对没有过、没有核对的，先不放（没有配音的没有别的声音能放，写着“先放着”），`heard` 里是听写出来的字。请主人在成片页听那个镜头：他说对，用 `edit_final` 把 `voice` 填成 `revoiced`，把他的原话填进 `owner_words`；不对就再做一次：核对没有过的用 `sound: revoice`，没有核对的用 `sound: revoice_all`，`scope` 只填那一段。写着他选的是放别的声音的，做好了也不会自动换上，要他说换。
5. 他还是喜欢原来的，把 `voice` 填成 `files` 或 `video`。标准音换过的写着“照的是以前的标准音”，要不要用 `sound: revoice_all` 重说由他定。
6. 台词在拍好之后改过的，嘴形对不上，要先重新拍。

## 生成

1. `quote` 看能做几个、哪些不能做和为什么。能补的先补好。
2. 有台词的镜头看怎么拍，`notes` 和 `read_shot` 里每句的 `speech` 会写明：
   - **照标准音说**（用自部署的原版 H3 时平常就是它）：不用配音，不要替他提配音。先补齐两样：每个说话的角色有定稿的标准音，由主人在设定页“角色的声音”里做、听过定稿；每个镜头写好 `english` 的 `text`、`sound` 和 `tones`。然后直接拍，画面和声音一次出来。先拍一两段给他听，再拍整集。一段里有几个人说话的，拍好之后照“照角色的声音重说”把别人的重说一遍：写着“还有人没有照标准音说”时，成片先放视频自己的声音，不要去配音，所以能拆开的先用 `arrange_shots` 拆成一段一个人。
   - **照配音拍**（别的模型，或者主人这样选）：分两次，先配音，再视频。用真的声音时，配音之前先定好每句怎么念，见 [voices.md](voices.md)。真实的视频等配音都好了再提，见 [spending.md](spending.md)。
   - 要换拍法，请主人在镜头的“生成”或者作品设置的“台词怎么拍”里选，你不能替他换。
3. `generate` 之后用 `check_jobs` 等，每次最多等 50 秒。几分钟还没有好，告诉主人在等什么，先做别的。
4. 没有做成的，把原因告诉他，不要自己反复再交。写着“状态不明”的，由主人在网页上处理。

## 看候选

`view_candidates` 把定稿和每个候选的几帧拼成一张图，每一格上面写着是候选几，照它说，不要自己数。每个候选都对照定稿看：

- 是不是同一个人：脸、头发、衣服。
- 坐着的有没有坐在座位上，该被桌子、车头挡住的有没有挡住。
- 人数、左右位置、手，有没有凭空多出来或者消失的。
- 动作有没有做出来，和前后镜头接不接得上。

照着白模拍的，再和 `view_previz` 同一秒的画面比：站位、动作的先后、镜头远近对不对，有没有把灰色的小人和方块带进来。

你看到的只是几帧，看不出动作顺不顺、声音对不对，所以请主人自己放一遍。写给他时用候选的编号，和网页上是同一个，每个一两句，再说推荐哪个、为什么。都不行就直说，讲清楚要改哪里再出。

编号按生成的先后，晚做好的一个可能插在中间，后面的都会变。工具说编号对不上时，先把现在各是几号告诉主人，问他要哪一个。

写着“可能过期”的候选，说明做好之后内容又改过：告诉主人改了什么，由他决定继续用还是重做。

## 台词的声音

模型有时原样留下配音，有时照着重新说一遍，快慢不一样。程序认得出来的，成片直接放视频自己的声音；重新说的那几个，`read_final` 会写明是哪些镜头，个别字换了程序听不出来，请主人导出之前听一遍。认不出来的，`read_final` 会说口型可能对不上，这时放的是配音：

1. 你听不到声音，所以请主人在成片页听那个镜头。那里能选“只放视频的”，也能拖每一句的时间，他自己调最快。
2. 他说视频里说的就是这几句、要你来换，就用 `edit_final` 把 `voice` 填成 `video`。时间不填，用程序估的；他说字幕早了或者晚了，再用 `lines` 调，单位是视频的第几秒。
3. 他说念的不是这几句，就留着配音，或者重新生成。

# 白模：用 3D 小人定动作和运镜

打斗、走位、几个人的先后、复杂的运镜，光写文字，模型会自己发挥。先写一段白模：灰色场景里几个小人，按秒把动作和镜头排好，主人看着改，不花钱。两个人站着说话之类的不用做。

## 怎样做

1. `read_shot` 看动作、台词和时长，`view_previz` 看这一段有几个镜头、各从几秒到几秒。白模是整段的，时长和切镜跟着镜头走，要改先用 `edit_shot` 改镜头。
2. 写好用 `save_previz` 存，看返回的拼图：谁在哪一边、动作在第几秒、有没有出画、镜头对不对。先自己改几轮，看不清的那几秒用 `view_previz` 的 `times` 细看，想知道站得对不对、碰没碰到，用 `side` 从旁边或上面看，不用为了检查去改镜头。
3. 像样了用 `show_owner`（`previz`）带主人去看，说一句你是怎样排的。他能播放、逐帧、自己转着看。
4. 他说“跳高一点”“镜头再低一点”，只改那一两个数，用 `edits`，别的都不动。改完说改了哪个数、从几改到几。每次存都把他这次说的话填进 `owner_words`：为同一句话存的几版算一版，太久的草稿会清掉，他看过的和每句话最后的一版都留着。

## 照着它拍

- 现在用着的那一版，生成时自动带上。收参考视频的只有自部署的 H3，和官方的 MAGI-2、MAGI-2.5；只有 MAGI-2.5 要为它另外收费（每秒 0.3 元，批量 0.18 元），报价里已经算上；别的模型 `read_shot` 的 notes 会写明不带，这时只有按秒动作写进提示词，仍然有用。
- 带着它时，站位、景别、构图和运镜都照它，镜头里写的这几样不再写进提示词。外貌、光线、表情、道具的样子还是靠文字和定稿，`action` 用一句话说这一段在演什么。
- 有台词的照样锁录音、对口型：开口的那几秒让镜头看得到脸，别的人不要挡在前面。
- 拍出来的动作可能慢几分之一秒，要紧的动作在结束前半秒做完，切镜前后也不要卡得太死。
- 改了镜头的时长、分法之后，白模对不上就不能生成。照新的时间改好再报价。
- 出来的候选动作不对，先看是白模排得不清楚，还是模型没有照做：前一种改白模，后一种再出一个。

## 写法

一段 JavaScript，每句写完就算数，写错了会说是第几行。第一个参数都是 `[从第几秒, 到第几秒]`，从这一段的开头算。

坐标的单位是米：x 往右，z 朝着正面的镜头。`[x, z]` 是地上的位置，`[x, 高度, z]` 写明多高。人平常 1.7 米，走路每秒 1.5 米，跑每秒 3～5 米。

```js
const wukong = person('孙悟空', { color: 'orange', at: [-4, 0] });
const bone = person('白骨精', {
  color: 'white',
  height: 1.8,
  at: [2.7, 0],
  face: wukong,
});
wukong.hold('staff', { hands: 2 });
rocks([-9, -7], [12, -5], { count: 9, height: [3, 6] });

wukong.run([0, 2], [0.4, 0]);
wukong.jump([2, 3.2], [1.5, 0], { up: 1.6 });
wukong.swing([2.2, 3.3], 'overhead', { against: bone });
bone.block([2.4, 3.1], { high: true });
bone.kneel([3.2, 3.6]);

camera(1, { look: wukong, angle: -35, distance: 5, height: 0.8 })
  .to([0.5, 3], { look: [wukong, bone], angle: 30, distance: 5.5 })
  .shake([3.2, 3.6], 0.5);

beat([0, 2], '孙悟空压低身子冲向白骨精');
beat([2, 3.2], '高高跃起，双手抡棒过头，砸下');
beat([3.2, 5], '白骨精举双臂硬接，被压得单膝跪地，两人僵住');
```

### 人

`person(名字, { color, height, at, face })`。名字写角色的称呼，颜色挑和他衣服接近的，每人不一样：orange white blue green purple yellow red pink brown black tan navy。模型看颜色认谁是谁，颜色近不容易认错。`face` 和别处的方向都可以写 `'left' 'right' 'camera' 'away'`、一个人（一直对着他），或者度数（0 朝右，90 背对镜头）。

换地方的一个接一个写，时间不能重叠，首尾相接就不会停顿：

- `walk` `run` `sneak`：`(时间, 去哪里, { via: [经过的点], face, gap })`。去哪里可以写人，停在他面前 `gap` 米（平常 0.8）。倒着走、横着走时写 `face`。
- `jump(时间, 落在哪里, { up, flip })`：`up` 是跳多高，`flip` 是 `'front'` 或 `'back'` 翻跟头。原地跳不写去哪里。
- `fly(时间, 落在哪里, { up, spin })`：被打飞，摔在地上。

别的可以叠在上面，做完停在那个样子，直到下一个动作：

- `turn(时间, 方向)`，`look(时间, 谁或哪里)` 只转头，不能写 `'camera'`，要看镜头就写镜头那边的一个点，例如 `[0, 1.6, 9]`。
- `crouch({ depth })` `kneel({ both })` `sit({ height })` `fall({ to: 'back' 或 'front' })` `stand()`：时间都写在最前面，例如 `crouch([1, 1.4], { depth: 0.6 })`。坐之前站在椅子前面。
- `punch(时间, 'straight' 'hook' 'upper', { hand, at: 谁.head })`，`kick(时间, { leg, height, style: 'front' 或 'side' })`，`hit(时间, { from: 'front' 或 'back', amount })` 挨一下。`amount` 都是幅度，平常是 1。
- `swing(时间, 'overhead' 'left' 'right' 'up' 'thrust' 'spin', { amount, against })` 挥兵器，`left` 是往他自己的左边扫，平常一直挥到底，从人身上穿过去。要架住、打中，写 `against: 谁`：碰到他或者他手里的东西就停在那里，他被压下去，兵器也跟着压；没有碰到时会提醒差多远。
- `block(时间, { high })` 格挡，拿着兵器的用兵器挡：从上面砸下来的写 `high: true`，左右扫过来的不写。要在打到之前挡好，挥到大约六成就会碰到。
- `point(时间, 谁或哪里)`，`reach(时间, 谁或哪里, { hands })`。

手里的东西：`谁.hold('staff' 棍 'blade' 刀剑 'stick' 短棒 'jar' 罐子 'ball' 'box', { hands: 1 或 2, size, color, hand })`；放在地上的用 `item(哪一种, { at })`。`give(时间, 谁)`、`throw(时间, 谁或哪里, { up })`、`drop(时间)`、`take(时间, 东西)`，接的人自己会伸手。

不够用时自己摆关节，度数，没写的部分不管：

```js
wukong.pose([1, 1.5], {
  body: { lean: 20, side: 0, turn: 30 },
  rightArm: { raise: 120, side: 10, bend: 40 },
  leftLeg: { raise: 60, bend: 80 },
});
wukong.pose([2, 4], (u, t) => ({ head: { turn: Math.sin(t * 6) * 25 } }));
```

`body` 是 `lean` 往前弯、`side` 往右弯、`turn` 往左转；`hips` 是 `down forward pitch roll turn`；`head` 是 `nod turn tilt`；胳膊是 `raise` 往前抬（180 举过头）、`side` 往外张、`bend`、`twist`；腿是 `raise side bend`；`weapon` 是兵器指着哪里：`raise` 0 是平着朝前、90 朝上，`side` 往右。给一串样子就平均分在这段时间里。

### 场景

只放影响动作和构图的，都是灰的方块：`box([x, z], { size: [宽, 高, 深], turn })` `wall(从, 到, { height })` `slope(低的一头, 高的一头 [x, 高度, z], { width })` `stairs(从, 到, { width, steps })` `rock([x, z], { size })` `rocks(一个角, 对角, { count, height })` `tree([x, z], { height })` `pole(一头, 另一头, { width })`。都能写 `color`。不写高度的走位会自己踩上台阶、坡和方块。会动的在后面接 `.move([1, 2], { to, turn, fall, grow })`，写要变的就行：`to` 挪到哪里，`turn` 原地转到多少度，`fall` 往哪个方向倒下（树、柱子、墙被撞倒），`grow` 从 0 伸到几成；第一次就写 `grow: 0` 是从整根缩回去。

### 镜头

第几个镜头就写 `camera(几, …)`，每个镜头都要写。

- `look`：画面正中看着谁、哪里，或者 `[甲, 乙]` 两人中间；`{ at: 甲, up: 0.4 }` 再往上一点。看着人就会跟着他走。
- `angle`：0 是正面，90 在右边，180 在背后。改它就是环绕。`distance`：远近，改它是推拉。`height`：镜头离地多高，0.5 是低机位，4 是俯拍。
- `lens`：24 很宽，35 平常，85 是特写。`roll`：歪多少度。
- 固定不动、只摇的，用 `at: [x, 高度, z]` 代替前面三个。
- `.to([a, b], { 只写要变的 })` 慢慢变过去，可以接好几个；`.shake([a, b], 0.5)` 震一下。

两人对打时把 `angle` 放在同一边，左右才不会反过来。大动作留够 `distance`，跳起来头不要出画。

### 按秒动作

`beat([a, b], '这几秒发生什么')`。照着白模写清楚：谁、做什么、碰到什么、结果怎样，用角色的称呼。小人看不出来的更要写：表情、力道、衣服和尘土。首尾相接，铺满整段。

把一个动作往后拖半拍时，它后面的动作、对方的格挡和挨打、镜头的 `.to` 和 `.shake`、`beat`，都要一起挪。

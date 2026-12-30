# 发布一版

给维护的人看。朋友照 [install.md](install.md) 装和更新。

1. 要发布的都已经合并到 `main`，GitHub 上的检查都通过，包括“Mac”那一项。
2. 打标签并推送，标签用当天的日期，同一天再发就在后面加 `-2`：

   ```sh
   git fetch origin && git tag v2026.12.30 origin/main && git push origin v2026.12.30
   ```

3. GitHub 的“发布”动作（`.github/workflows/release.yml`）打出四种系统的包，几分钟后在 [Releases](https://github.com/xiehust/green-fruit-studio/releases) 里多一份**草稿**。草稿只有能改仓库的人看得到。
4. 打开草稿，看看文件齐不齐：`install.sh`、`latest.json`、四个 `.tar.xz` 和各自的 `.sha256`。在说明的最前面写几句这一版改了什么，再点“Publish release”。
5. 不要勾“pre-release”，不然朋友装不到。点了之后，`install.sh` 的下载地址和 `gfs update` 很快指向这一版；刚发布的半分钟里还可能是 404，`gfs update` 会说“还没有发布过”，等一下再试。自己照 README 的那一条装一次，或者执行 `gfs update --check`。

草稿不要了，删掉草稿和标签（`git push origin :v2026.12.30`）就行，别人看不到。**发布之后的不要改，也不要换里面的文件**：`install.sh` 里写死了每个包的校验值，换了就装不上。有问题就再发一版；要先撤下来，把它设成“pre-release”，`latest` 就回到上一版。

## 在真的 Mac 上检查

改到安装包、`gfs` 或插件的 PR，GitHub 会自动在三台 Mac 上照朋友的做法用一遍（`.github/workflows/mac.yml`）：Apple 芯片的 macOS 15 和 26，Intel 的 macOS 15。检查安装、启动、被强行结束之后再启动、备份和恢复、更新、停止；打包的那台 Linux 上还做一份搬走的（`packaging/check/moved.test.ts`），在 Mac 上不联网装上，逐行、逐个文件核对。还用真的 Claude Code 和 Codex 接假的模型，从剧本做到导出。不花钱。每台的结果是一个 `gfs-check-result.txt`，在那次运行的 Artifacts 里。

要在某一台自己的 Mac 上检查时，在 Linux 上打出检查包，拷过去执行一条命令，再把 `~/gfs-check-result.txt` 这一个文件拿回来：

```sh
npm run package:check                                  # 结果是 release/gfs-check.tar.gz
tar xf gfs-check.tar.gz && sh gfs-check/check.sh       # 在 Mac 上
```

它不用 sudo，只写 `~/gfs-check`，不碰正在用的 studio，也不碰 Claude Code 和 Codex 的登录和设置。步骤在 `packaging/check/check.ts`；加了主人会用到的新命令，也在那里加一步。

自动检查看不到的：Safari 里的样子，合上盖子再打开，电脑重启之后。

## 为什么这样做

- **版本号来自提交的时间和编号**，例如 `2026.12.30-0912-abc1234`，标签只用在下载地址里。`gfs update` 只认提交时间更晚的，不会退回旧的。
- **能写的权限只在“放成草稿”那一步里。** 安装依赖、构建会执行很多第三方的代码，那一步只能读；放草稿的那一步不取代码，也不执行包里的东西。别人的 PR 不会触发它，只有推送 `v` 开头的标签才会，而推送标签要有仓库的写权限。
- 只发布已经在 `main` 里的提交，别的分支上打的标签会停下。
- 校验值和安装包来自同一个地方，防的是下载坏了和镜像不对，防不了 GitHub 账号被别人拿走。账号要开两步验证。

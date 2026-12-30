漫剧创作 studio，装在自己的 Mac 或 Linux 电脑上用。

第一次安装和更新都是这一条，在终端里执行：

```sh
d=$(mktemp -d) && curl -fL --proto '=https' -o $d/install.sh https://github.com/xiehust/green-fruit-studio/releases/latest/download/install.sh && sh $d/install.sh
```

它会认出这台电脑，自己下载对应的安装包，核对之后再装。更新之前会自动做一份备份，作品都留着。

新装的打开网页就能用，不用登录。以前装的更新之后照旧要登录；只有你自己用这台电脑的，更新好之后执行 `~/.green-fruit/bin/gfs login off` 就不用登录了。几个人共用的电脑请照旧要登录，见[要不要登录](https://github.com/xiehust/green-fruit-studio/blob/main/docs/install.md#要不要登录)。

要准备什么、大约花多少钱、怎样卸掉，见[安装和使用](https://github.com/xiehust/green-fruit-studio/blob/main/docs/install.md)。

许可是 PolyForm Strict 1.0.0：个人和其他非商业用途可以使用，不能商用，不能再分发。

下面的 `install.sh` 以外的文件不用自己下载。连不上 GitHub 的电脑，下载 `install.sh` 和这台电脑用的 `.tar.xz`，放在同一个目录再执行 `sh install.sh`：Apple 芯片的 Mac 用 `darwin-arm64`，Intel 的 Mac 用 `darwin-x64`，Linux 用 `linux-x64` 或 `linux-arm64`。

# 连不上，启动不了

**没有 `start_studio` 这个工具。** 用命令看一下 `~/.green-fruit/bin/gfs` 在不在，只看在不在：

- 不在：这台电脑上还没有装 studio。请主人照 <https://github.com/xiehust/green-fruit-studio/blob/main/docs/install.md> 装，要自己设登录密码，所以由他来做。装好之后开一个新的对话。装在别的目录的，那一页的“接上 agent”里写了怎么办。
- 在：MCP 服务没有连上。请主人新开一个对话；在 Claude Code 里用 `/mcp` 能看到原因。

**`start_studio` 没有成功。** 把它说的原因和办法告诉主人。日志由他执行 `~/.green-fruit/bin/gfs logs` 看。

**做到一半说 studio 没有在运行。** 可能是主人停下的。他还要做就再 `start_studio`，不确定就先问。之前做好的都已经存下。

**工具说不认识某个编号。** 内容可能刚被主人删掉或者改过，重新读上一层再找。

**网页打不开，但是启动成功了。** studio 可能装在另一台机器上：`start_studio` 的回答里有一条 `ssh -N -L` 开头的命令，请主人在自己的电脑上执行，再打开网址。

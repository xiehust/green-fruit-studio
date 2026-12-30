# 连不上，启动不了

**它说还没有装，或者版本太旧。** 照它写的告诉主人。装和更新都要主人自己来，说明在 <https://github.com/xiehust/green-fruit-studio/blob/main/docs/install.md>。弄好之后开一个新的对话。

**没有 `start_studio` 这个工具。** 插件里的 MCP 服务没有连上。对话刚打开时可能慢一两秒，请主人再说一次；不行就新开一个对话；还是没有，在 Claude Code 里用 `/mcp`、在 Codex 里用 `codex mcp list` 看原因。studio 是旧版的，也要先更新。

**启动成功了，但是少了说明里写到的工具。** 插件比 studio 新。请主人执行 `~/.green-fruit/bin/gfs update`，更新好再新开一个对话。

**`start_studio` 没有成功。** 把它说的原因和办法告诉主人。日志由他执行 `~/.green-fruit/bin/gfs logs` 看。

**做到一半说 studio 没有在运行。** 可能是主人停下的。他还要做就再 `start_studio`，不确定就先问。之前做好的都已经存下。

**工具说不认识某个编号。** 内容可能刚被主人删掉或者改过，重新读上一层再找。

**网页打不开，但是启动成功了。** studio 可能装在另一台机器上：`start_studio` 的回答里有一条 `ssh -N -L` 开头的命令，请主人在自己的电脑上执行，再打开网址。

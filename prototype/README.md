# 用完即弃的小试，不合并

给 `docs/research/skill-pack.md` 找证据用的脚本，不是产品代码，也没有按产品的要求写。

| 文件 | 做什么 |
| --- | --- |
| `pg-trial.mjs` | 不用 Docker、只开 Unix socket 的 PostgreSQL：量启动时间和占用，强行结束后看能不能恢复 |
| `launch.mjs` | 把真的接口、后台和数据库放到后台运行，不改产品代码 |
| `fake-models.mjs` | 假的模型服务，按写好的步骤回工具调用，用来驱动真的 `claude` 和 `codex`，不调用模型 |
| `try-agents.mjs` | 用真的 codex 和 claude、假的模型服务，一次试完沙盒、MCP 和后台进程；Mac 上也能用 |
| `mac-check/` | 给主人在 Mac 上一条命令跑完的检查；`pack.sh` 打出压缩包 |
| `passkey/` | 用通行密钥登记和批准；`try.mjs` 用 Chromium 的虚拟指纹试正常和攻击的情况 |
| `mcp.mjs` | 最小的本机 MCP 服务，经 Unix socket 连 studio |
| `skeleton/` | 两家都能装的最小插件 |
| `licenses.mjs` | 列出运行依赖的许可证 |
| `../test/support/postgres.ts` | 设了 `EMBEDDED_PG` 就用那个目录里的 PostgreSQL 跑现有测试；加 `EMBEDDED_TCP=1` 改用本机端口和密码 |

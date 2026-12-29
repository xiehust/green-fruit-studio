# studio 自带数据库程序，不再要求 Docker

朋友的机器上多半没有 Docker，也不该为了用 studio 去装。安装时下载一份普通的 PostgreSQL 18 程序，由 studio 自己启动和停止，数据放在 `~/.green-fruit`。

- **还是 PostgreSQL，不换别的数据库。** 任务队列、锁、迁移和现有的测试都靠它（[ADR 0007](0007-postgres-for-data-and-jobs.md)），换掉等于重写。
- **不开端口，只开 Unix socket**，由系统核对是不是同一个用户，不用密码。
- 程序来自 zonky 编译的 `embedded-postgres-binaries`，版本和校验值写死在安装脚本里。排序规则写死 `C.UTF-8`，时区写死 UTC，不跟着用户的系统走。
- 开发和测试照旧可以用 Docker；两种都要能跑同一份测试。

代价是要自己管数据库的启动、停止和异常退出：电脑重启之后，`postmaster.pid` 里的旧编号可能正好被别的程序占用，启动前要先认出来。这份程序里没有 `pg_dump`，所以更新前先停止，再把整个数据目录复制一份。以后换大版本时要另外想办法。

## Considered Options

- 继续要求 Docker：不用改，但多数朋友第一步就卡住。
- PGlite：一个进程、一个连接，接口服务和后台进程要合成一个，锁和队列也要重新验证。
- SQLite：安装最省事，但全部查询、锁和迁移都要重写，做好的测试作废大半。

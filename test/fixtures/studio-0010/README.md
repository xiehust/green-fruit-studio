# 停在迁移 0010 的一份旧数据

用来测试从 Docker 版搬过来（`apps/cli/test/import.test.ts`）。2026-12-29 用提交 `9aa1f4f` 的代码做的，数据库停在 `0010_home`：

- 用 `create-demo.ts` 建的两部示例作品，有图片、配音、视频、候选、选用和花费。
- 另一部作品用假的 Sand.ai 服务器走过三个“真实”任务：做好的、状态不明的、没有成功的。
- 一个 Sand.ai 供应商，密钥是测试用的假密钥，用 `ab` 重复 32 次的主密钥加密。账号 `owner`，密码见 `test/support/password.ts`。

`dump.sql.gz` 是 `pg_dump --inserts` 的结果，去掉了注释。`media` 里留了四个真的文件，其余的为了不占地方，只在 `others.json` 里记下大小，测试时用同样大小的内容填上。

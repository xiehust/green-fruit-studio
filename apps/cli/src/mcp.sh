#!/bin/sh
# Codex 每说一句话都重新启动 gfs mcp，而且只等一秒，晚了这一句就用不上工具，它也不说。慢的电脑上，光启动 Node 就要
# 一秒多。所以由这里先应答它最开始的两问：你是谁，有哪些工具。答完再换成 Node，后面的都由 Node 应答。
#
# 用法：sh mcp.sh 启动 Node 的命令…
#
# 回答是打包时存好的（packaging/mcp-answers.ts），和 Node 说的一字不差，这里只填上问题的编号。新的协议里每一问都带着
# 全部信息，所以 Node 不用知道这里答过什么。只认 Codex 的写法和这一个协议版本，别的原样交给 Node。Claude Code 就是：它等
# 两秒，而且要先说好清单变了告诉它，那要 Node 才行。
answers=${0%/*}/mcp-answers
line=''

for method in server/discover tools/list; do
  file=$answers/${method#*/}.json
  [ -f "$file" ] || break
  IFS= read -r line || break
  start='{"jsonrpc":"2.0","id":'
  id=${line#"$start"}
  id=${id%%,*}
  case $id in '' | *[!0-9]*) break ;; esac
  case $line in
    *'"cursor"'*) break ;;
    "$start$id,\"method\":\"$method\","*'"io.modelcontextprotocol/protocolVersion":"2026-07-28"'*) ;;
    *) break ;;
  esac
  printf '%s%s,"result":' "$start" "$id"
  cat "$file"
  printf '}\n'
  line=''
done

[ -n "$line" ] || exec "$@"
# 读了、没有应答的那一句，由 Node 先应答，见 mcp.ts。它从 3 号输入读：放在环境变量里的话，太长了会启动不了。
GREEN_FRUIT_MCP_LEFT=1 exec "$@" 3<<END
$line
END

"""在一个真的终端里执行命令，由测试按步骤输入。

用法：python3 -I terminal.py 步骤.json 命令 参数…
步骤是一个数组，每一项 [等到出现的文字, 输入什么]。输入写 null 就关掉终端，和关窗口一样。最后写出全部输出和退出码。
"""
import json
import os
import pty
import select
import signal
import sys
import time

steps = json.loads(sys.argv[1])
pid, terminal = pty.fork()
if pid == 0:
    os.execvp(sys.argv[2], sys.argv[2:])

output = b""
seen = 0
closed = False
deadline = time.time() + 60
while time.time() < deadline:
    ready, _, _ = select.select([terminal], [], [], 0.2)
    if ready:
        try:
            chunk = os.read(terminal, 65536)
        except OSError:
            break
        if not chunk:
            break
        output += chunk
    text = output.decode("utf8", "replace")
    if steps and steps[0][0] in text[seen:]:
        seen = len(text)
        _, answer = steps.pop(0)
        time.sleep(0.2)
        if answer is None:
            os.close(terminal)
            closed = True
            break
        os.write(terminal, answer.encode())

status = None
while time.time() < deadline:
    done, status = os.waitpid(pid, os.WNOHANG)
    if done:
        break
    time.sleep(0.05)
else:
    os.kill(pid, signal.SIGKILL)
    os.waitpid(pid, 0)
code = None if status is None else os.waitstatus_to_exitcode(status)
print(json.dumps({"code": code, "closed": closed, "output": output.decode("utf8", "replace")}))

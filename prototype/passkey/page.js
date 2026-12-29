// 用完即弃：登记一次，换到另一个端口批准一次，把结果交给终端里的脚本。
const { startRegistration, startAuthentication, platformAuthenticatorIsAvailable } = SimpleWebAuthnBrowser;
const $ = (id) => document.getElementById(id);
const hash = new URLSearchParams(location.hash.slice(1));
const notes = hash.getAll('note');
const say = (text) => { $('status').textContent = text; };
async function post(path, body = {}) {
  const response = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const answer = await response.json();
  if (!response.ok) throw new Error(answer.message);
  return answer;
}
const explain = (error) => `${error.name}：${error.message}`.slice(0, 200);
async function finish(ok, text) {
  $('register').disabled = $('approve').disabled = $('skip').disabled = true;
  await post('/api/done', { ok, browser: navigator.userAgent, notes }).catch(() => {});
  say(text);
}

let request = null;
let keepKey = false;
let options = null;
/** 题目先拿好，点按钮之后马上就能弹出指纹框。有的浏览器只在刚点过之后才允许弹。 */
async function prepareApproval() {
  request ??= await post('/api/requests', { amountCents: 30, what: '小试：生成 1 秒视频' });
  options = await post('/api/approve/options', { id: request.id });
  $('approve').disabled = false;
}

async function start() {
  const state = await (await fetch('/api/state')).json();
  keepKey = state.keepKey;
  $('where').textContent = `${state.label}，地址是 ${location.origin}`;
  if (hash.has('second')) {
    $('register').disabled = true;
    $('register').textContent = '1. 已经登记 ✓';
    await prepareApproval();
    say('登记好了，也换了一个端口。现在按第 2 个按钮。');
    return;
  }
  notes.push(`这个浏览器说能按指纹或用系统密码：${(await platformAuthenticatorIsAvailable()) ? '能' : '不能'}`);
  // 顺便看 *.localhost 的网址能不能用，以后可以用它和别的本机网页分开。
  const other = await fetch(`http://gfs.localhost:${location.port}/api/state`, { mode: 'no-cors', cache: 'no-store' }).then(() => '能打开', () => '打不开');
  notes.push(`gfs.localhost 这样的网址：${other}`);
  const first = await post('/api/register/options', { code: hash.get('code') });
  $('register').onclick = async () => {
    $('register').disabled = true;
    say('请照系统的提示确认。');
    try {
      const response = await startRegistration({ optionsJSON: first });
      const { provider, synced, userVerified } = await post('/api/register', { response });
      notes.push(`登记成功，存在“${provider}”，${synced ? '会同步到别的设备' : '只在这台电脑'}，${userVerified ? '核对过本人' : '没有核对本人'}`);
      const next = new URLSearchParams({ second: '1' });
      for (const note of notes) next.append('note', note);
      location.href = `http://localhost:${state.ports.at(-1)}/#${next}`;
    } catch (error) {
      notes.push(`登记没有成功：${explain(error)}`);
      await finish(false, '登记没有成功，已经记下来了。可以关掉这一页，回到终端。');
    }
  };
}

$('approve').onclick = async () => {
  $('approve').disabled = true;
  say('请再确认一次。');
  try {
    const response = await startAuthentication({ optionsJSON: options });
    const { userVerified } = await post('/api/approve', { id: request.id, response });
    notes.push(`换了端口之后批准成功，${userVerified ? '重新核对过本人' : '没有核对本人'}`);
    // 请浏览器删掉这把试用的密钥。旧的浏览器没有这个功能，删不掉时要手工删。
    const asked = !keepKey && await window.PublicKeyCredential?.signalUnknownCredential?.({ rpId: 'localhost', credentialId: response.id }).then(() => true, () => false);
    notes.push(asked ? '已经请浏览器删掉试用的密钥' : '浏览器不支持自动删除试用的密钥');
    await finish(true, '两次都成功了。可以关掉这一页，回到终端。');
  } catch (error) {
    notes.push(`批准没有成功：${explain(error)}`);
    if (notes.filter((note) => note.startsWith('批准没有成功')).length < 2) {
      await prepareApproval();
      say('这次没有成功。请再按一次第 2 个按钮，还不行就跳过。');
    } else await finish(false, '还是没有成功，已经记下来了。可以关掉这一页，回到终端。');
  }
};
$('skip').onclick = async () => { notes.push('主人选了跳过'); await finish(false, '跳过了。可以关掉这一页，回到终端。'); };
start().catch((error) => { notes.push(`网页打开后出错：${explain(error)}`); say(`出错了：${error.message}`); });

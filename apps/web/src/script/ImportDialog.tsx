import {
  ASPECT_RATIO_LABELS,
  ASPECT_RATIOS,
  type AspectRatio,
  SAMPLE_SCRIPT,
  SCRIPT_FILE_MAX_BYTES,
  SCRIPT_MAX_LENGTH,
  type Script,
  STYLE_TYPE_LABELS,
  STYLE_TYPES,
  type StyleType,
  WORK_NAME_MAX_LENGTH,
  type Work,
  type WorkScripts,
} from '@green-fruit/shared';
import {
  ClipboardPaste,
  FileText,
  RectangleHorizontal,
  RectangleVertical,
  Sparkles,
  Upload,
} from 'lucide-react';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { AgentCanAdapt } from '../agent/AgentSetup.tsx';
import { ApiFailure, api } from '../api.ts';
import { comparePath, scriptPath } from '../links.ts';
import { PriceHold } from '../PriceHold.tsx';
import { Problem } from '../Problems.tsx';
import { Button } from '../ui/Button.tsx';
import { classes } from '../ui/classes.ts';
import { useCancelConfirm, useConfirm } from '../ui/Dialog.tsx';
import { Segmented, TextArea, TextField } from '../ui/Field.tsx';
import { Modal } from '../ui/Modal.tsx';
import { Notice } from '../ui/Notice.tsx';
import { ProgressBar } from '../ui/Progress.tsx';
import { notify } from '../ui/Toast.tsx';
import { discardUnsaved, useUnsaved } from '../unsaved.tsx';
import { useFileDrop } from '../useFileDrop.ts';
import { clearLateImport, reportLateImport } from './LateImportProblem.tsx';
import { ModelNotice, SplitCost } from './ModelNotice.tsx';
import { seenEpisode, splitOffer } from './split-job.ts';

const ACCEPT = '.docx,.txt,.md,.markdown';
const RATIO_ICONS = { '9:16': RectangleVertical, '16:9': RectangleHorizontal };

/** 要导入的内容：一份文件，或者一段文字。 */
type Content = { kind: 'file'; file: File } | { kind: 'text'; name: string; text: string };

/** 用新的剧本更新哪一集。 */
export interface Replaced {
  id: string;
  label: string;
  order: number;
  title: string;
}

/** 导入剧本。没有 workId 时先新建一部作品。 */
export function ImportDialog({
  open,
  onClose,
  onImported,
  workId,
  replaces,
  file = null,
  paste = false,
}: {
  open: boolean;
  onClose: () => void;
  /** 正在导入时关掉了，之后才有结果，页面要重新读取。没有导入成的由 LateImportProblem 显示。 */
  onImported: () => void;
  /** 有值时导入到这部作品；没有时先新建作品。 */
  workId?: string;
  /** 换剧本：导入之后去和这一集现在的剧本对照，不拆成新的一集。 */
  replaces?: Replaced | undefined;
  /** 从首页拖进来的文件。 */
  file?: File | null;
  /** 打开时直接停在粘贴。 */
  paste?: boolean;
}) {
  const ask = useConfirm();
  /** 填了一半的内容，关掉前先问。 */
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  useUnsaved(open && dirty);
  useEffect(() => {
    if (open) clearLateImport();
  }, [open]);
  const cancelQuestion = useCancelConfirm();
  const isAskingWhileBusy = useRef(false);
  // 还没回答就有结果了：收起问题，把结果给人看，粘贴的字也还在。
  useEffect(() => {
    if (!busy && isAskingWhileBusy.current) cancelQuestion();
  }, [busy, cancelQuestion]);
  async function close() {
    if (dirty) {
      isAskingWhileBusy.current = busy;
      const confirmed = await ask(busy ? CLOSE_WHILE_BUSY : DISCARD);
      isAskingWhileBusy.current = false;
      if (!confirmed) return;
    }
    setDirty(false);
    onClose();
  }
  return (
    <Modal
      open={open}
      onClose={() => void close()}
      title={replaces ? `换剧本 · ${replaces.label}` : '导入剧本'}
      wide
    >
      {/* 关掉再打开时重新开始。 */}
      {open && (
        <ImportFlow
          workId={workId}
          replaces={replaces}
          file={file}
          paste={paste}
          onDirty={setDirty}
          onBusy={setBusy}
          onImportedLater={onImported}
          onDone={() => {
            setDirty(false);
            onClose();
          }}
        />
      )}
    </Modal>
  );
}
const DISCARD = {
  title: '不导入了？',
  body: '粘贴的内容还没有导入，关掉就没有了。',
  confirm: '不要了',
  cancel: '接着填',
  danger: true,
};

const CLOSE_WHILE_BUSY = {
  title: '正在导入，要关掉吗？',
  body: '关掉之后会接着导入。万一没有成功，粘贴的内容就没有了。',
  confirm: '关掉',
  cancel: '等它做完',
};

interface ChooseProps {
  workId: string | undefined;
  replaces: Replaced | undefined;
  /** 从首页拖进来的。 */
  file: File | null;
  paste: boolean;
  onDirty: (dirty: boolean) => void;
  onBusy: (busy: boolean) => void;
  /** 对话框已经关掉，之后才有结果。 */
  onImportedLater: () => void;
}

function ImportFlow({
  onDone,
  ...props
}: ChooseProps & {
  onDone: () => void;
}) {
  const [imported, setImported] = useState<{ workId: string; script: Script } | null>(null);
  const navigate = useNavigate();
  if (imported) return <Imported {...imported} onDone={onDone} />;
  return (
    <Choose
      {...props}
      onImported={(work, script) => {
        props.onDirty(false);
        const { replaces } = props;
        if (!replaces) return setImported({ workId: work, script });
        onDone();
        // 粘贴的内容已经导入，离开时不用再问。
        discardUnsaved();
        void navigate(comparePath(work, replaces.id, matchEpisode(script, replaces)));
      }}
    />
  );
}

/** 新剧本里有几集时，先挑标题一样的，再挑第几集一样的。对照页里还能换。 */
const matchEpisode = ({ episodes }: Script, { order, title }: Replaced) =>
  (
    episodes.find((one) => title !== '' && one.title === title) ??
    episodes.find((one) => one.order === order) ??
    episodes[0]
  )?.id;

const bareName = (fileName: string) => fileName.replace(/\.[a-z0-9]+$/i, '');

/** 第一步：选文件、粘贴或用示例；没有作品时一起填名称、画幅和画风。 */
function Choose({
  workId,
  replaces,
  file,
  paste,
  onDirty,
  onBusy,
  onImportedLater,
  onImported,
}: ChooseProps & { onImported: (workId: string, script: Script) => void }) {
  const [content, setContent] = useState<Content | null>(null);
  const [pasting, setPasting] = useState(paste);
  const [text, setText] = useState('');
  const [name, setName] = useState('');
  /** 自己改过名称之后，换文件时不再跟着变。 */
  const [named, setNamed] = useState(false);
  const [aspectRatio, setAspectRatio] = useState<AspectRatio>('9:16');
  const [styleType, setStyleType] = useState<StyleType>('anime');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  /** 作品已经建好、剧本还没导入时，重试不会再建一部。 */
  const [created, setCreated] = useState<string | null>(null);
  // 没收到回答时编号不变，再点一次不会重复；内容换了就用新的。
  const requests = useRef({ work: crypto.randomUUID(), script: crypto.randomUUID() });

  const chosen: Content | null = pasting
    ? text.trim()
      ? { kind: 'text', name: '', text }
      : null
    : content;
  // 换成文件之后，粘贴的字还留着，能换回来，所以关掉前一样要问。
  useEffect(() => onDirty(text.trim() !== ''), [onDirty, text]);
  useEffect(() => {
    onBusy(busy);
    return () => onBusy(false);
  }, [onBusy, busy]);
  const isClosed = useRef(false);
  useEffect(() => {
    isClosed.current = false;
    return () => {
      isClosed.current = true;
    };
  }, []);
  const isDragging = useFileDrop((next) => {
    if (!busy) void chooseFile(next);
  });

  /** 选了几次。 */
  const choices = useRef(0);
  /** 先看看读不读得了，不等建好作品才发现。读不了的不留着，免得导入的还是上一个。 */
  async function chooseFile(next: File) {
    // 连着选了几个时，检查有快有慢，只认最后一个。检查完之前什么都没选，不会导入上一个。
    choices.current += 1;
    const own = choices.current;
    setContent(null);
    const wrong = await findFileProblem(next);
    if (own !== choices.current) return;
    if (!wrong) return choose({ kind: 'file', file: next });
    setPasting(false);
    setContent(null);
    setProblem(wrong);
  }

  // 从首页拖进来的，和在这里选的一样检查。
  const dropped = useRef(file);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 只在打开时看一次
  useEffect(() => {
    if (dropped.current) void chooseFile(dropped.current);
    dropped.current = null;
  }, []);

  function openPaste() {
    choices.current += 1;
    setPasting(true);
  }
  function choose(next: Content) {
    choices.current += 1;
    setProblem('');
    requests.current.script = crypto.randomUUID();
    setPasting(false);
    setContent(next);
    if (!named) setName(next.kind === 'file' ? bareName(next.file.name) : next.name);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!chosen) return;
    if (chosen.kind === 'text' && chosen.text.length > SCRIPT_MAX_LENGTH) {
      setProblem(`剧本太长，一次最多 ${SCRIPT_MAX_LENGTH / 10_000} 万字，请分几次导入`);
      return;
    }
    choices.current += 1;
    setBusy(true);
    setProblem('');
    let target = workId ?? created;
    try {
      if (!target) {
        const work = await api<Work>('POST', '/api/works', {
          body: {
            requestId: requests.current.work,
            name: name.trim(),
            aspectRatio,
            styleType,
            styleDescription: '',
          },
        });
        target = work.id;
        setCreated(work.id);
      }
      const script = await send(target, chosen, requests.current.script);
      if (isClosed.current) {
        notify(replaces ? '剧本导入好了，可以在“换剧本”里选它对照' : '剧本导入好了，可以开始拆');
        return onImportedLater();
      }
      onImported(target, script);
    } catch (error) {
      if (!(error instanceof ApiFailure)) throw error;
      const prefix = target && !workId ? '作品已经建好，剧本还没有导入：' : '';
      if (isClosed.current) {
        const what = chosen.kind === 'file' ? `“${chosen.file.name}”` : '刚才的剧本';
        const result = error.uncertain
          ? `不确定${what}有没有导入，请看看作品里有没有`
          : `${what}没有导入`;
        reportLateImport(`${result}：${error.message}`);
        return onImportedLater();
      }
      setProblem(
        error.uncertain
          ? `不确定有没有导入，请再点一次“导入”，不会重复：${error.message}`
          : `${prefix}${error.message}`,
      );
      if (!error.uncertain) requests.current.script = crypto.randomUUID();
      setBusy(false);
    }
  }

  const locked = created !== null;
  return (
    <form onSubmit={submit} inert={busy} aria-busy={busy}>
      {replaces && (
        <p className="import-note">
          导入改好的剧本，和现在的逐处对照，由你决定哪些镜头要改。对照时不会动任何镜头，也不花钱。
        </p>
      )}
      {pasting ? (
        <TextArea
          label="剧本"
          value={text}
          onChange={(next) => {
            requests.current.script = crypto.randomUUID();
            setText(next);
          }}
          rows={10}
          data-first-focus
          placeholder={'1-1　旧站台　夜　外\n陆沉：这么晚，还有车吗？'}
        />
      ) : (
        <DropZone content={content} over={isDragging} onChoose={(next) => void chooseFile(next)} />
      )}
      <div className="import-ways">
        {pasting ? (
          <Button size="small" icon={Upload} onClick={() => setPasting(false)}>
            改用文件
          </Button>
        ) : (
          <Button size="small" icon={ClipboardPaste} onClick={openPaste}>
            粘贴文字
          </Button>
        )}
        {!replaces && (
          <Button
            size="small"
            icon={Sparkles}
            onClick={() => choose({ kind: 'text', ...SAMPLE_SCRIPT })}
          >
            用示例剧本试试
          </Button>
        )}
        <span className="muted">有几集时，每集前面写“第 1 集”这样的标题</span>
      </div>
      {!replaces && <AgentCanAdapt />}
      {!workId && (
        <div className="import-work" inert={locked}>
          <TextField
            label="作品名称"
            value={name}
            onChange={(next) => {
              setNamed(true);
              setName(next);
            }}
            maxLength={WORK_NAME_MAX_LENGTH}
            required
          />
          <Segmented
            label="画幅（建好后不能改）"
            value={aspectRatio}
            options={ASPECT_RATIOS.map((ratio) => ({
              value: ratio,
              label: ASPECT_RATIO_LABELS[ratio],
              icon: RATIO_ICONS[ratio],
            }))}
            onChange={setAspectRatio}
          />
          <Segmented
            label="画风"
            value={styleType}
            options={STYLE_TYPES.map((type) => ({ value: type, label: STYLE_TYPE_LABELS[type] }))}
            onChange={setStyleType}
          />
          <p className="muted">预算以后再填，拆剧本不需要它。</p>
        </div>
      )}
      <Problem text={problem} />
      {busy && <ProgressBar label="正在导入" value={null} />}
      <div className="dialog-actions">
        <Button type="submit" variant="primary" disabled={!chosen || busy}>
          {replaces ? '导入并对照' : workId ? '导入' : '新建作品并导入'}
        </Button>
      </div>
    </form>
  );
}

/** 界面上就能看出读不了的原因。里面的内容仍然由服务器检查。 */
async function findFileProblem(file: File): Promise<string> {
  if (!ACCEPT.split(',').some((one) => file.name.toLowerCase().endsWith(one))) {
    return `读不了“${file.name}”。请用 .docx、.txt 或 .md，或者把文字复制出来，直接粘贴`;
  }
  if (file.size === 0) return `“${file.name}”是空的，请换一个文件`;
  if (file.size > SCRIPT_FILE_MAX_BYTES) {
    return `“${file.name}”太大，最多 ${SCRIPT_FILE_MAX_BYTES / 1024 / 1024} MB`;
  }
  if (!/\.docx$/i.test(file.name)) {
    // 只有空格和换行。读不对的编码也不会变成空白，所以不会误报。
    const isBlank = (await file.text()).trim() === '';
    return isBlank ? `“${file.name}”里没有文字，请换一个文件` : '';
  }
  // docx 是 zip，开头是固定的。
  const start = await file.slice(0, 2).text();
  return start === 'PK'
    ? ''
    : `“${file.name}”不是能读的 Word 文件，请另存为 .docx 再试，或者直接粘贴`;
}

function send(workId: string, content: Content, requestId: string): Promise<Script> {
  const url = `/api/works/${workId}/scripts`;
  if (content.kind === 'text') {
    const { name, text } = content;
    return api<Script>('POST', url, { body: { requestId, name, text } });
  }
  const query = new URLSearchParams({ requestId, fileName: content.file.name.slice(-200) });
  return api<Script>('POST', `${url}/file?${query}`, { body: content.file });
}

function DropZone({
  content,
  over,
  onChoose,
}: {
  content: Content | null;
  /** 正拖着文件。整个窗口都能放，这里只是标出来。 */
  over: boolean;
  onChoose: (file: File) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const name = content && (content.kind === 'file' ? content.file.name : `示例：${content.name}`);
  return (
    <div className={classes('import-drop', over && 'over', content !== null && 'chosen')}>
      <FileText size={26} strokeWidth={1.6} aria-hidden />
      {name ? <strong className="import-name">{name}</strong> : <strong>把剧本拖到这里</strong>}
      <span className="muted">.docx、.txt 或 .md，最多 10 MB</span>
      <Button size="small" data-first-focus onClick={() => input.current?.click()}>
        {content ? '换一个文件' : '选择文件'}
      </Button>
      <input
        ref={input}
        type="file"
        accept={ACCEPT}
        className="visually-hidden"
        tabIndex={-1}
        aria-label="剧本文件"
        onChange={({ target }) => {
          const [file] = target.files ?? [];
          // 选同一个文件也要能再选一次。
          target.value = '';
          if (file) onChoose(file);
        }}
      />
    </div>
  );
}

/** 第二步：显示分成几集，然后开始拆。 */
function Imported({
  workId,
  script,
  onDone,
}: {
  workId: string;
  script: Script;
  onDone: () => void;
}) {
  // 已经导入了，再拖进来的不收，但也不离开页面。
  useFileDrop(() => {});
  const navigate = useNavigate();
  const [scripts, setScripts] = useState<WorkScripts | null>(null);
  const [problem, setProblem] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    api<WorkScripts>('GET', `/api/works/${workId}/scripts`, { signal: controller.signal }).then(
      setScripts,
      (error) => {
        if (controller.signal.aborted) return;
        if (!(error instanceof ApiFailure)) throw error;
        setProblem(`没有读到现在用的模型：${error.message}。剧本已经导入，可以先去看原文`);
      },
    );
    return () => controller.abort();
  }, [workId]);

  const { episodes, notes } = script;
  const [first] = episodes;
  const open = async () => {
    onDone();
    await navigate(scriptPath(workId, first?.id));
  };
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  /** 提交被拒绝之后重新读到的。在那之前当作没有拆过：其实在别处拆过的话，服务器会拒绝并说明。 */
  const [seen, setSeen] = useState<Script | null>(null);
  const jobOf = (id: string) => seen?.episodes.find((episode) => episode.id === id)?.job ?? null;
  async function split(fingerprint: string) {
    setBusy(true);
    setProblem('');
    try {
      const scriptEpisodes = episodes.map(({ id }) => seenEpisode({ id, job: jobOf(id) }));
      await api('POST', `/api/works/${workId}/breakdowns`, {
        body: { requestId, fingerprint, scriptEpisodes },
      });
      await open();
    } catch (error) {
      if (!(error instanceof ApiFailure)) throw error;
      setProblem(
        error.uncertain
          ? `不确定有没有开始拆，请再点一次，不会重复：${error.message}`
          : error.message,
      );
      if (!error.uncertain) {
        setRequestId(crypto.randomUUID());
        await readAgain(error.message);
      }
      setBusy(false);
    }
  }
  /** 没有提交，多半是模型、单价变了，或者在别处拆过。读到最新的才能再点。 */
  async function readAgain(refused: string) {
    try {
      const latest = await api<WorkScripts>('GET', `/api/works/${workId}/scripts`);
      setScripts(latest);
      setSeen(latest.scripts.find(({ id }) => id === script.id) ?? null);
    } catch (error) {
      if (!(error instanceof ApiFailure)) throw error;
      setScripts(null);
      setProblem(`${refused}。最新的也没有读到，可以先去看原文`);
    }
  }
  const model = scripts?.model;
  /** 金额跟着模型一起读：导入之后单价可能变了，不能还写导入时算的。 */
  const priced = scripts?.scripts.find(({ id }) => id === script.id)?.episodes ?? episodes;

  return (
    <div className="modal-body">
      <p role="status">
        {episodes.length > 1 ? `导入好了，分成 ${episodes.length} 集：` : '导入好了，这是一集：'}
      </p>
      <ol className="import-episodes">
        {episodes.map((episode) => (
          <li key={episode.id}>
            <span>第 {episode.order} 集</span>
            <strong>{episode.title || '没有标题'}</strong>
            <span className="muted">
              {episode.characters.toLocaleString()} 字{jobOf(episode.id) && '，在别处拆过'}
            </span>
          </li>
        ))}
      </ol>
      {notes.length > 0 && (
        <Notice tone="warning">
          <p>文件里的{notes.join('、')}没有导入。请对照原文看看有没有少什么。</p>
        </Notice>
      )}
      {model && <ModelNotice model={model} workId={workId} scriptEpisodeId={first?.id} />}
      <Problem text={problem} />
      <PriceHold offer={splitOffer(model, priced)}>
        <div className="dialog-actions">
          {model && !model.problem && (
            <SplitCost
              model={model}
              workId={workId}
              scriptEpisodeId={first?.id}
              episodes={priced}
            />
          )}
          <Button onClick={() => void open()}>先看原文</Button>
          <Button
            variant={!model || model.simulated ? 'primary' : 'paid'}
            disabled={!model || model.problem !== null || busy}
            onClick={() => {
              if (model) void split(model.fingerprint);
            }}
          >
            {episodes.length > 1 ? `开始拆这 ${episodes.length} 集` : '开始拆'}
          </Button>
        </div>
      </PriceHold>
    </div>
  );
}

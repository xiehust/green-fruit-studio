import {
  type AspectRatio,
  describeFrame,
  type EpisodeExports,
  EXPORT_KINDS,
  type ExportKind,
  type FinalExport,
  PACK_TOO_LARGE,
  type ShotCut,
  SPACE_RESERVE,
  type TimelineShot,
} from '@green-fruit/shared';
import { Download, Film, Package, RotateCw, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import { ago, useNow } from '../ago.ts';
import { ApiFailure, api } from '../api.ts';
import { LoadedView } from '../LoadedView.tsx';
import { Problem } from '../Problems.tsx';
import { clock } from '../preview/words.ts';
import { RefreshProblem } from '../RefreshProblem.tsx';
import { Badge } from '../ui/Badge.tsx';
import { Button, IconButton } from '../ui/Button.tsx';
import { useConfirm } from '../ui/Dialog.tsx';
import { ProgressBar } from '../ui/Progress.tsx';
import { changesInEpisode, useKeepFresh } from '../useKeepFresh.ts';
import { useLatest } from '../useLatest.ts';
import { useLoad } from '../useLoad.ts';
import { usePolling } from '../usePolling.ts';
import { gapsOf } from './Gaps.tsx';

interface Props {
  workId: string;
  episodeId: string;
  aspectRatio: AspectRatio;
  /** 没有裁过的，用来列出还差什么。 */
  shots: readonly TimelineShot[];
  cuts: readonly ShotCut[];
  durationMs: number;
  /** 照保存好的设置，现在导出的会是哪一份。刚保存、还没有读到新的时为 null。 */
  fingerprint: string | null;
  /** 有没保存的修改，导出的就不是眼前看到的。 */
  isSaved: boolean;
}

/** 导出 MP4 或者素材包，和以前导出过的。 */
export function ExportPanel(props: Props) {
  const url = `/api/episodes/${props.episodeId}/exports`;
  const { state, reload } = useLoad<EpisodeExports>(url);
  return (
    <LoadedView state={state} reload={reload}>
      {(loaded) => <Loaded {...props} loaded={loaded} url={url} />}
    </LoadedView>
  );
}

const NAMES: Record<ExportKind, string> = { video: '导出 MP4', pack: '导出素材包' };

const megabytes = (bytes: number) =>
  bytes < 1024 ** 3
    ? `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`
    : `${(bytes / 1024 ** 3).toFixed(1)} GB`;

function Loaded({
  workId,
  episodeId,
  aspectRatio,
  shots,
  cuts,
  durationMs,
  fingerprint,
  isSaved,
  loaded,
  url,
}: Props & { loaded: EpisodeExports; url: string }) {
  const { latest, read, refresh, problem: readProblem } = useLatest(loaded, url);
  const { exports, space, isPackTooLarge, workerRunning } = latest;
  useKeepFresh(
    read,
    changesInEpisode(
      workId,
      episodeId,
      ...(['exports', 'final', 'works', 'settings', 'shots', 'jobs', 'choices'] as const),
    ),
    { loaded },
  );
  const isWorking = exports.some(({ status }) => status === 'queued' || status === 'running');
  usePolling(isWorking ? 'busy' : null, refresh);
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  /** 没收到回答的那一次。再发时用同一个编号，不会做两份。 */
  const [unconfirmed, setUnconfirmed] = useState<object | null>(null);

  const lackOf = (kind: ExportKind) => space.neededBytes[kind] + SPACE_RESERVE - space.freeBytes;
  const lacking = EXPORT_KINDS.filter((kind) => lackOf(kind) > 0);
  const isReady = isSaved && fingerprint !== null && !busy && unconfirmed === null;
  async function send(body: object) {
    setBusy(true);
    setProblem('');
    setUnconfirmed(null);
    try {
      await api('POST', url, { body });
    } catch (error) {
      if (!(error instanceof ApiFailure)) throw error;
      if (error.uncertain) setUnconfirmed(body);
      setProblem(error.uncertain ? `不确定有没有开始导出：${error.message}` : error.message);
    } finally {
      await refresh();
      setBusy(false);
    }
  }
  async function start(kind: ExportKind) {
    const gaps = gapsOf(shots, cuts);
    if (gaps.length > 0) {
      const isSure = await confirm({
        title: '还有这些没有处理，仍然导出？',
        body: `${gaps.map(({ text }) => text).join('；')}。`,
        confirm: '仍然导出',
      });
      if (!isSure) return;
    }
    await send({ requestId: crypto.randomUUID(), kind, fingerprint });
  }

  return (
    <>
      <div className="inspector-section">
        <p>
          整集 {clock(durationMs)}，{describeFrame(aspectRatio)}，不花钱。
        </p>
        <div className="actions">
          <Button
            variant="primary"
            icon={Film}
            disabled={!isReady || lacking.includes('video')}
            onClick={() => void start('video')}
          >
            导出 MP4
          </Button>
          <Button
            icon={Package}
            disabled={!isReady || isPackTooLarge || lacking.includes('pack')}
            onClick={() => void start('pack')}
          >
            导出素材包
          </Button>
        </div>
        {!isSaved && <p className="hint warn">先保存下面的修改，再导出。</p>}
        {isPackTooLarge && <p className="hint warn">{PACK_TOO_LARGE}。</p>}
        {lacking.map((kind) => (
          <p key={kind} className="hint warn">
            磁盘空间不够{NAMES[kind]}：做的时候最多要用{' '}
            {megabytes(space.neededBytes[kind] + SPACE_RESERVE)}，现在只剩{' '}
            {megabytes(space.freeBytes)}，还差 {megabytes(lackOf(kind))}。
          </p>
        ))}
        {problem && <Problem text={problem} />}
        {unconfirmed && (
          <div className="actions">
            <Button size="small" icon={RotateCw} onClick={() => void send(unconfirmed)}>
              再试一次，不会做两份
            </Button>
          </div>
        )}
        <p className="hint">
          MP4 可以直接发布。素材包是一个
          zip，拿到剪映里接着改：裁好、编了号的镜头，每句配音，音乐，字幕，没有裁过的原片，和一份说明。里面的画面没有字幕和“AI
          生成”的标识。
        </p>
        <p className="hint">
          整集的音量会一起调到平台常用的响度，配音和音乐的比例和预览里一样。导出途中可以离开这一页。
        </p>
        <RefreshProblem problem={readProblem} refresh={refresh} />
      </div>
      {exports.length > 0 && (
        <ul className="final-exports" aria-label="导出过的">
          {exports.map((one) => (
            <ExportItem
              key={one.id}
              item={one}
              isWaitingForWorker={!workerRunning}
              refresh={refresh}
            />
          ))}
        </ul>
      )}
    </>
  );
}

const remaining = (ms: number) =>
  ms < 60_000
    ? `还要约 ${Math.max(1, Math.round(ms / 1000))} 秒`
    : `还要约 ${Math.round(ms / 60_000)} 分钟`;

function describeProgress(item: FinalExport, isWaitingForWorker: boolean): string {
  if (item.isCancelling) return '正在取消';
  if (isWaitingForWorker) return '后台没有在运行，启动之后才会接着做';
  if (item.status === 'queued') return '在排队，前面的做完就开始';
  const percent = `做到 ${Math.floor(item.progress * 100)}%`;
  return item.remainingMs === null ? percent : `${percent}，${remaining(item.remainingMs)}`;
}

function ExportItem({
  item,
  isWaitingForWorker,
  refresh,
}: {
  item: FinalExport;
  isWaitingForWorker: boolean;
  refresh: () => Promise<void>;
}) {
  const now = useNow();
  const confirm = useConfirm();
  const [problem, setProblem] = useState('');
  const { id, kind, status, createdAt, durationMs, file, changes, shots } = item;
  const isActive = status === 'queued' || status === 'running';
  const when = new Date(createdAt).toLocaleString('zh-CN', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  const url = `/api/exports/${id}`;

  async function act(what: string, run: () => Promise<unknown>) {
    setProblem('');
    try {
      await run();
    } catch (error) {
      if (!(error instanceof ApiFailure)) throw error;
      setProblem(`${error.uncertain ? `不确定有没有${what}` : `没有${what}`}：${error.message}`);
    } finally {
      await refresh();
    }
  }
  async function remove() {
    const isSure =
      !file ||
      (await confirm({
        title: `删掉 ${when} 导出的这一份？`,
        body: '已经下载到电脑上的不受影响。要用的话得重新导出。',
        confirm: '删掉',
        danger: true,
      }));
    if (isSure) await act('删掉', () => api('DELETE', url));
  }
  const progress = describeProgress(item, isWaitingForWorker);
  return (
    <li>
      <div className="final-export">
        <div>
          <p title={when}>
            <strong>{ago(createdAt, now)}</strong>{' '}
            <span className="muted">
              {clock(durationMs)}
              {file && `，${megabytes(file.byteSize)}`}
            </span>
          </p>
          {kind === 'pack' && <Badge>素材包</Badge>}
          {status === 'failed' && <Badge tone="bad">没有做成</Badge>}
          {status === 'cancelled' && <Badge>已取消</Badge>}
        </div>
        <div className="final-export-actions">
          {file && (
            <a className="button small" href={`${url}/download`} download>
              <Download size={14} aria-hidden />
              下载
            </a>
          )}
          {isActive ? (
            <Button
              size="small"
              icon={X}
              disabled={item.isCancelling}
              onClick={() => void act('取消', () => api('POST', `${url}/cancel`))}
            >
              取消
            </Button>
          ) : (
            <IconButton
              icon={Trash2}
              label={`删掉 ${when} 的这一份`}
              size="small"
              onClick={() => void remove()}
            />
          )}
        </div>
      </div>
      {isActive && (
        <>
          <ProgressBar label={progress} value={status === 'running' ? item.progress * 100 : 0} />
          <p className="hint">{progress}</p>
        </>
      )}
      {item.problem && <p className="hint warn">{item.problem}</p>}
      {file && changes.length > 0 && (
        <p className="hint warn">和现在的不一样：{changes.join('；')}</p>
      )}
      {file && (
        <details>
          <summary>用的是哪些候选</summary>
          <ul className="final-export-shots">
            {shots.map(({ shotId, number, candidate, note }) => (
              <li key={shotId}>
                镜头 {number}
                {candidate !== null && `：候选 ${candidate}`}
                {note && <span className="muted">（{note}）</span>}
              </li>
            ))}
          </ul>
        </details>
      )}
      {problem && <Problem text={problem} />}
    </li>
  );
}

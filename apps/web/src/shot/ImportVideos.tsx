import {
  type ImportedVideo,
  seconds,
  VIDEO_IMPORT_ACCEPT,
  VIDEO_IMPORT_FORMATS,
  VIDEO_IMPORT_LIMITS,
  VIDEO_NAME_MAX_LENGTH,
} from '@green-fruit/shared';
import { RotateCw, Upload, X } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { ApiFailure, api } from '../api.ts';
import { shotsLabel } from '../batch/words.ts';
import { Problem } from '../Problems.tsx';
import { Button, IconButton } from '../ui/Button.tsx';
import { useConfirm } from '../ui/Dialog.tsx';
import { useLocked } from '../ui/locked.ts';
import { ProgressBar } from '../ui/Progress.tsx';
import { notify } from '../ui/Toast.tsx';
import { useShot } from './ShotProvider.tsx';

const MAX_MB = VIDEO_IMPORT_LIMITS.maxBytes / 1024 / 1024;
/** 能导入什么，写在按钮的提示里。 */
const RULES = `在别处做好的视频，${VIDEO_IMPORT_FORMATS}，最长 ${VIDEO_IMPORT_LIMITS.maxMs / 60_000} 分钟，不超过 ${MAX_MB} MB。不花钱`;

/** 一个文件。重试时用同一个编号，不会多出一个候选。 */
interface Attempt {
  file: File;
  requestId: string;
}
interface Failed extends Attempt {
  /** 不确定有没有导入成功，可以再试。 */
  isUncertain: boolean;
  reason: string;
}

/**
 * 把在别处做好的视频导进这个镜头，成为候选，见 ADR 0038。按钮和进度放在两个地方，所以做成一个 hook。几个文件一个一个地传；
 * 途中换到别的镜头也接着传，做好了说一声。
 */
export function useImportVideos(): { button: ReactNode; status: ReactNode; rows: number } {
  const { shot, refresh } = useShot();
  const isLocked = useLocked(false);
  const confirm = useConfirm();
  const [now, setNow] = useState<{ index: number; count: number; name: string } | null>(null);
  const [failed, setFailed] = useState<Failed[]>([]);
  const isHere = useRef(true);
  useEffect(() => {
    isHere.current = true;
    return () => {
      isHere.current = false;
    };
  }, []);

  /** 返回没有导成的原因，导成了是 null。 */
  async function send({ file, requestId }: Attempt): Promise<Failed | null> {
    const fail = (reason: string, isUncertain = false) => ({
      ...{ file, requestId, reason, isUncertain },
    });
    if (file.size > VIDEO_IMPORT_LIMITS.maxBytes) return fail(`文件太大，不能超过 ${MAX_MB} MB`);
    const name = file.name.slice(0, VIDEO_NAME_MAX_LENGTH).toWellFormed().trim() || '视频';
    const query = new URLSearchParams({ requestId, name });
    try {
      const made = await api<ImportedVideo>('POST', `/api/shots/${shot.id}/videos?${query}`, {
        body: file,
      });
      const converted = made.isOriginal ? '' : '，画面转成了浏览器放得了的格式';
      notify(
        `镜头 ${shot.number} 导入了“${name}”，${seconds(made.durationMs)} 秒${converted}。要用它，请选用`,
      );
      return null;
    } catch (error) {
      if (!(error instanceof ApiFailure)) throw error;
      return fail(error.message, error.uncertain);
    }
  }

  async function run(attempts: readonly Attempt[]) {
    setFailed((before) =>
      before.filter((one) => attempts.every(({ requestId }) => requestId !== one.requestId)),
    );
    for (const [index, attempt] of attempts.entries()) {
      setNow({ index, count: attempts.length, name: attempt.file.name });
      const problem = await send(attempt);
      if (problem && isHere.current) setFailed((before) => [...before, problem]);
      // 已经去了别的镜头，写在那里的没有人看得到。
      else if (problem) {
        notify(`镜头 ${shot.number} 的“${attempt.file.name}”没有导入：${problem.reason}`);
      }
      if (isHere.current) await refresh();
    }
    setNow(null);
  }

  async function choose(files: readonly File[]) {
    const { shots } = shot.segment;
    if (shots.length > 1) {
      const isSure = await confirm({
        title: `${shotsLabel(shots)} 合成了一段，导入的要是整段的视频`,
        body: '各个镜头按写好的时长，依次用它自己的那一截。只有一个镜头的视频，请先拆开再导入。',
        confirm: '是整段的，导入',
      });
      if (!isSure) return;
    }
    await run(files.map((file) => ({ file, requestId: crypto.randomUUID() })));
  }

  const busy = now !== null;
  const button = (
    <label className="button small" aria-disabled={busy || isLocked || undefined} title={RULES}>
      <Upload size={14} aria-hidden />
      导入视频
      <input
        type="file"
        multiple
        className="visually-hidden"
        aria-label={`给镜头 ${shot.number} 导入视频`}
        accept={VIDEO_IMPORT_ACCEPT}
        disabled={isLocked}
        onClick={(event) => {
          if (busy) event.preventDefault();
        }}
        onChange={(event) => {
          const files = [...(event.target.files ?? [])];
          // 清空后，再选同一个文件也会触发。
          event.target.value = '';
          if (files.length > 0 && !busy) void choose(files);
        }}
      />
    </label>
  );
  const text =
    now &&
    `正在导入${now.count > 1 ? `第 ${now.index + 1} 个，一共 ${now.count} 个` : ''}：${now.name}。传完还要检查一遍，有的要转换格式`;
  const status = (now || failed.length > 0) && (
    <div className="importing">
      {text && (
        <div className="generating" role="status">
          <span className="generating-text">{text}</span>
          <ProgressBar label="正在导入视频" value={null} />
        </div>
      )}
      {failed.map((one) => (
        <div key={one.requestId} className="importing-failed">
          <Problem
            text={`${one.isUncertain ? '不确定有没有导入成功' : '没有导入'}“${one.file.name}”：${one.reason}`}
          />
          {one.isUncertain && !busy && (
            <Button size="small" icon={RotateCw} onClick={() => void run([one])}>
              再试一次
            </Button>
          )}
          <IconButton
            icon={X}
            size="small"
            label={`知道了，收起“${one.file.name}”`}
            onClick={() =>
              setFailed((all) => all.filter(({ requestId }) => requestId !== one.requestId))
            }
          />
        </div>
      ))}
    </div>
  );
  return { button, status, rows: (now ? 1 : 0) + failed.length };
}

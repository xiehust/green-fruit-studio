import {
  activityOf,
  IMAGE_TARGET_LABELS,
  type ImageCandidate,
  type ImageGeneration,
  type ImageTarget,
  type Job,
  needsPerson,
  type Reference,
  TARGETS_OF,
} from '@green-fruit/shared';
import { RotateCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { JobCard } from '../JobCard.tsx';
import { LoadedView } from '../LoadedView.tsx';
import { Button } from '../ui/Button.tsx';
import { Segmented } from '../ui/Field.tsx';
import { Notice } from '../ui/Notice.tsx';
import { Panel } from '../ui/Panel.tsx';
import { useLatest } from '../useLatest.ts';
import { useLoad } from '../useLoad.ts';
import { usePolling } from '../usePolling.ts';
import { Candidates } from './Candidates.tsx';
import { ImageForm } from './ImageForm.tsx';
import { RecolorForm } from './RecolorForm.tsx';

export const IMAGE_PANEL_ID = 'images';

interface Props {
  reference: Reference;
  url: string;
  /** 描述有没保存的修改，整理提示词用的会是旧内容。 */
  unsaved: boolean;
  /** 从哪个图位过来的，要画哪一种。每点一次都是新的一份。 */
  wanted: { target: ImageTarget } | null;
  /** 图位变了之后重新读取。 */
  onChanged: () => Promise<void>;
}

/** 给造型或地点出图：看候选，放进图位，写提示词，再出几张。 */
export function ImagePanel(props: Props) {
  const url = `${props.url}/image-generation`;
  const { state, reload } = useLoad<ImageGeneration>(url);
  return (
    <LoadedView state={state} reload={reload}>
      {(loaded) => <Loaded {...props} loaded={loaded} stateUrl={url} />}
    </LoadedView>
  );
}

function Loaded({
  reference,
  url,
  unsaved,
  wanted,
  onChanged,
  loaded,
  stateUrl,
}: Props & { loaded: ImageGeneration; stateUrl: string }) {
  const { latest, refresh, read, problem: stale } = useLatest(loaded, stateUrl);
  const { jobs } = latest;
  // 保存了描述，或者换过图位里的图，报价和照着哪张图画都会变。
  const revision = [reference.version, reference.characterAppearance, reference.status]
    .concat(reference.images.map(({ id }) => id))
    .join();
  // biome-ignore lint/correctness/useExhaustiveDependencies: revision 变化表示要重新读取
  useEffect(() => {
    void refresh();
  }, [refresh, revision]);
  usePolling(activityOf(jobs), refresh);

  const targets = TARGETS_OF[reference.kind];
  const [target, setTarget] = useState<ImageTarget>(targets[0] ?? 'sheet');
  useEffect(() => {
    if (!wanted) return;
    setTarget(wanted.target);
    const panel = document.getElementById(IMAGE_PANEL_ID);
    panel?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    panel?.focus({ preventScroll: true });
  }, [wanted]);
  /** 正在给哪一张换颜色。 */
  const [recoloring, setRecoloring] = useState<ImageCandidate | null>(null);

  const images = jobs.filter((job) => job.kind === 'image');
  const shown = latest.candidates.filter((candidate) => candidate.target === target);
  const running = images.filter((job) => activityOf([job]) !== null && job.imageTarget === target);
  const attention = jobs.filter(needsPerson);
  const failed = lastFailures(images);
  return (
    <Panel
      id={IMAGE_PANEL_ID}
      tabIndex={-1}
      aria-label="出图"
      title="出图"
      note={
        reference.kind === 'look'
          ? '正面、侧面和脸部特写一次画在一张上，所以是同一个人。出好的都留着'
          : '出好的都留着，随时可以换'
      }
      className="image-panel"
    >
      {targets.length > 1 && (
        <Segmented
          label="画什么"
          hideLabel
          value={target}
          options={targets.map((value) => ({ value, label: IMAGE_TARGET_LABELS[value] }))}
          onChange={(value) => {
            setTarget(value);
            setRecoloring(null);
          }}
        />
      )}
      <Candidates
        candidates={shown}
        running={running}
        target={target}
        reference={reference}
        url={url}
        all={latest.candidates}
        canRecolor={latest.recolor !== null}
        recoloring={recoloring?.jobId ?? null}
        onRecolor={setRecoloring}
        onChanged={async () => {
          await Promise.all([onChanged(), refresh()]);
        }}
      />
      {recoloring && latest.recolor && (
        <RecolorForm
          key={recoloring.jobId}
          candidate={recoloring}
          state={latest}
          url={url}
          workId={reference.work.id}
          stale={stale}
          read={read}
          onDone={() => setRecoloring(null)}
        />
      )}
      {attention.length > 0 && (
        <div className="stack">
          {attention.map((job) => (
            <JobCard
              key={job.id}
              job={job}
              workerRunning={latest.workerRunning}
              showResult={false}
              onChanged={refresh}
            />
          ))}
        </div>
      )}
      {failed.length > 0 && (
        <Notice tone="error" label="没有出成的">
          {[...new Set(failed.map(({ problem }) => problem))].map((problem) => (
            <p key={problem}>{problem}。</p>
          ))}
          <p>
            {failed.some(({ costState }) => costState === 'settled')
              ? '供应商没有写明这种情况收不收费，先按扣费记账，实际以账单为准。'
              : '没有扣费。'}
          </p>
        </Notice>
      )}
      {stale !== '' && (
        <Notice tone="warning">
          <p>没有读到最新的情况，先不能提交，免得不知不觉再花一次。</p>
          <div className="actions">
            <Button size="small" icon={RotateCw} onClick={() => void read()}>
              重新读取
            </Button>
          </div>
        </Notice>
      )}
      <ImageForm
        state={latest}
        reference={reference}
        target={target}
        url={url}
        unsaved={unsaved}
        stale={stale}
        read={read}
      />
    </Panel>
  );
}

/** 最近一次提交里没有出成的。之后又提交过，就不再提。 */
function lastFailures(images: readonly Job[]): Job[] {
  const [last] = images;
  return images.filter((job) => job.requestId === last?.requestId && job.status === 'failed');
}

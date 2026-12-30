import { COLORS, type Color } from '@green-fruit/previz';
import { type Previz, type SegmentPreviz, seconds } from '@green-fruit/shared';
import { Box, Download, Maximize2 } from 'lucide-react';
import { useCallback, useRef, useState } from 'react';
import { AgentCanPrevisualize } from '../agent/AgentSetup.tsx';
import { ago, useNow } from '../ago.ts';
import { api } from '../api.ts';
import { LoadedView } from '../LoadedView.tsx';
import { Problem } from '../Problems.tsx';
import { RefreshProblem } from '../RefreshProblem.tsx';
import { useShot } from '../shot/ShotProvider.tsx';
import { Button } from '../ui/Button.tsx';
import { EmptyState } from '../ui/EmptyState.tsx';
import { Modal } from '../ui/Modal.tsx';
import { Notice } from '../ui/Notice.tsx';
import { Select } from '../ui/Select.tsx';
import { useAction } from '../useAction.ts';
import { changesInEpisode, useKeepFresh } from '../useKeepFresh.ts';
import { useLatest } from '../useLatest.ts';
import { useLoad } from '../useLoad.ts';
import { PrevizPlayer } from './PrevizPlayer.tsx';

const urlOf = (segmentId: string) => `/api/segments/${segmentId}/previz`;

/** 这一段的白模：看、换回以前的一版、去掉、下载。写和改都由 agent 做，主人在对话里说。 */
export function PrevizTab() {
  const { shot, tab } = useShot();
  return (
    // agent 带主人来看时，地址里写的就是这里，所以没打开时也要在。
    <div id="previz" tabIndex={-1}>
      {/* 换到别的标签时不画，也不下载。 */}
      {tab === 'previz' && <Loaded key={shot.segment.id} segmentId={shot.segment.id} />}
    </div>
  );
}

function Loaded({ segmentId }: { segmentId: string }) {
  const { state, reload } = useLoad<SegmentPreviz>(urlOf(segmentId));
  return (
    <LoadedView state={state} reload={reload}>
      {(loaded) => <Ready loaded={loaded} />}
    </LoadedView>
  );
}

function Ready({ loaded }: { loaded: SegmentPreviz }) {
  const { shot } = useShot();
  const url = urlOf(loaded.segmentId);
  const { latest, read, refresh, problem } = useLatest(loaded, url);
  useKeepFresh(read, changesInEpisode(shot.work.id, shot.episode.id, 'shots', 'settings'), {
    loaded,
    afterWrites: true,
  });
  const { current, versions, mismatch } = latest;
  const { run, busy, problem: failure } = useAction();
  const choices = useRef<HTMLDivElement>(null);
  const choose = (previzId: string | null) =>
    run(previzId ? '换' : '去掉', async () => {
      await api('POST', `${url}/choice`, { body: { previzId, replaces: current?.id ?? null } });
      await read();
      // 点过的按钮可能没有了，用键盘的人不用从页面开头再走一遍。
      setTimeout(() => {
        const { activeElement } = document;
        if (activeElement && activeElement !== document.body) return;
        choices.current?.querySelector<HTMLElement>('[role=combobox]')?.focus();
      }, 50);
    });
  const numbers = latest.shots.map(({ number }) => number);
  return (
    <section className="inspector-section" aria-label="白模">
      <h2>白模</h2>
      {problem && <RefreshProblem problem={problem} refresh={refresh} />}
      {numbers.length > 1 && (
        <p className="muted">镜头 {numbers.join('、')} 合成了一段，白模是整段的。</p>
      )}
      {mismatch && (
        <Notice tone="warning">
          <p>{mismatch}。请在对话里让 agent 照现在的时间改好，或者去掉它。</p>
        </Notice>
      )}
      {current ? (
        <>
          <Current previz={current} segment={latest} shotId={shot.id} />
          <p className="hint">现在生成视频还不会照着它拍，先用来把动作和镜头定下来。</p>
        </>
      ) : (
        <EmptyState icon={Box}>
          打斗、走位、复杂运镜的镜头，可以先用灰色的 3D
          小人把动作和镜头排好。现在生成视频还不会照着它拍。
          {versions.length > 0 && '以前做过的还留着，可以换回来。'}
        </EmptyState>
      )}
      <AgentCanPrevisualize isMade={current !== null} />
      <Problem text={failure} />
      <div ref={choices}>
        <Versions latest={latest} busy={busy} choose={choose} />
      </div>
    </section>
  );
}

function Current({
  previz,
  segment,
  shotId,
}: {
  previz: Previz;
  segment: SegmentPreviz;
  shotId: string;
}) {
  const [now, setNow] = useState(0);
  const [isLarge, setLarge] = useState(false);
  const onTime = useCallback((ms: number) => setNow(ms), []);
  const numberOf = new Map(segment.shots.map(({ id, number }) => [id, number]));
  const player = (
    <PrevizPlayer
      previz={previz}
      aspectRatio={segment.aspectRatio}
      shots={previz.shots.map(({ id, startMs }, index) => {
        const number = numberOf.get(id);
        return { startMs, label: number ? `镜头 ${number}` : `第 ${index + 1} 个镜头` };
      })}
      startMs={previz.shots.find(({ id }) => id === shotId)?.startMs ?? 0}
      onTime={onTime}
    />
  );
  return (
    <>
      {/* 放大时画面只在对话框里，不同时画两份。 */}
      {!isLarge && player}
      <div className="actions">
        <Button unlocked size="small" icon={Maximize2} onClick={() => setLarge(true)}>
          放大看
        </Button>
        {previz.videoId ? (
          <a className="button small" href={`/api/previzes/${previz.id}/video`} download>
            <Download size={14} aria-hidden />
            下载视频
          </a>
        ) : (
          <span className="muted">{previz.problem || '视频还在画，好了可以下载'}</span>
        )}
      </div>
      <Modal
        open={isLarge}
        onClose={() => setLarge(false)}
        title={`白模第 ${previz.number} 版`}
        full
      >
        <div className="modal-body previz-large">{isLarge && player}</div>
      </Modal>
      <People people={previz.people} />
      {previz.beats.length > 0 && (
        <div className="field">
          <h3 className="field-label">按秒动作</h3>
          <ol className="previz-beats">
            {previz.beats.map(({ startMs, endMs, text }) => (
              <li
                key={`${startMs} ${text}`}
                aria-current={now >= startMs && now < endMs ? 'true' : undefined}
              >
                <span className="previz-clock">
                  {seconds(startMs)}～{seconds(endMs)} 秒
                </span>
                {text}
              </li>
            ))}
          </ol>
        </div>
      )}
    </>
  );
}

function People({ people }: Pick<Previz, 'people'>) {
  if (people.length === 0) return null;
  return (
    <ul className="previz-people" aria-label="小人是谁">
      {people.map(({ name, color, characterId }) => {
        const known = COLORS[color as Color];
        return (
          <li key={name}>
            <span
              className="previz-swatch"
              style={{ backgroundColor: `#${known.hex.toString(16).padStart(6, '0')}` }}
            />
            {name}（{known.label}）{!characterId && <span className="muted">不是作品里的角色</span>}
          </li>
        );
      })}
    </ul>
  );
}

/** 用哪一版。没有做过时不显示。 */
function Versions({
  latest: { current, versions },
  busy,
  choose,
}: {
  latest: SegmentPreviz;
  busy: boolean;
  choose: (previzId: string | null) => Promise<void>;
}) {
  const now = useNow();
  if (versions.length === 0) return null;
  const index = versions.findIndex(({ id }) => id === current?.id);
  const previous = current ? versions[index + 1] : undefined;
  return (
    <div className="previz-versions">
      <Select
        label="用哪一版"
        value={current?.id ?? ''}
        options={[
          { value: '', label: '不用白模' },
          ...versions.map(({ id, number, createdAt }) => ({
            value: id,
            label: `第 ${number} 版，${ago(createdAt, now)}`,
          })),
        ]}
        onChange={(id) => void choose(id || null)}
      />
      <div className="actions">
        {previous && (
          <Button size="small" disabled={busy} onClick={() => void choose(previous.id)}>
            换回上一版（第 {previous.number} 版）
          </Button>
        )}
        {current && (
          <Button size="small" disabled={busy} onClick={() => void choose(null)}>
            去掉白模
          </Button>
        )}
      </div>
    </div>
  );
}

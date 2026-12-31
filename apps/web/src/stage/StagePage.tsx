import { reviewStage, type SeenPerson, type StageNotes } from '@green-fruit/previz';
import {
  type SavedStage,
  SHOT_SIZE_LABELS,
  STAGE_NOTE_MAX_LENGTH,
  type Stage,
  type StagePerson,
  type StageShot,
} from '@green-fruit/shared';
import { TriangleAlert, Undo2, UsersRound } from 'lucide-react';
import { type ReactNode, useDeferredValue, useEffect, useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { AgentCanStage } from '../agent/AgentSetup.tsx';
import { api } from '../api.ts';
import { LoadedView } from '../LoadedView.tsx';
import { previzPath, shotPagePath } from '../links.ts';
import { Problem } from '../Problems.tsx';
import { RefreshProblem } from '../RefreshProblem.tsx';
import { SaveSection } from '../SaveSection.tsx';
import { Workspace } from '../shell/Page.tsx';
import { useEnterWork } from '../shell/place.tsx';
import { Button } from '../ui/Button.tsx';
import { classes } from '../ui/classes.ts';
import { EmptyState } from '../ui/EmptyState.tsx';
import { TextArea } from '../ui/Field.tsx';
import { Notice } from '../ui/Notice.tsx';
import { Panel } from '../ui/Panel.tsx';
import { useAction } from '../useAction.ts';
import { changesInEpisode, useKeepFresh } from '../useKeepFresh.ts';
import { useLatest } from '../useLatest.ts';
import { useLoad } from '../useLoad.ts';
import { useVersionedForm } from '../useVersionedForm.ts';
import { contentOf, describeStage, type StageForm, toChanges, toForm } from './form.ts';
import { ShotStand } from './ShotStand.tsx';
import { Still, StillsProvider } from './Still.tsx';
import { colorOf, TopView } from './TopView.tsx';
import { useSteps, useUndoKey } from './useSteps.ts';
import '../previz/previz.css';
import './stage.css';

/** 一场戏的舞台：人站哪里全场共用，每个镜头定自己的机位和姿势，站位图马上跟着变。 */
export function StagePage() {
  const { id = '' } = useParams();
  const { state, reload } = useLoad<Stage>(`/api/scenes/${encodeURIComponent(id)}/stage`);
  if (state.status !== 'ready') {
    return (
      <div className="workspace-main without-inspector">
        <LoadedView state={state} reload={reload}>
          {() => null}
        </LoadedView>
      </div>
    );
  }
  return <Opened key={state.data.sceneId} loaded={state.data} />;
}

function Opened({ loaded }: { loaded: Stage }) {
  const url = `/api/scenes/${loaded.sceneId}/stage`;
  useEnterWork(loaded.workId, loaded.episodeId);
  const { latest, read, refresh, problem } = useLatest(loaded, url);
  useKeepFresh(read, changesInEpisode(loaded.workId, loaded.episodeId, 'shots', 'settings'), {
    loaded,
    afterWrites: true,
  });
  /** 上一次保存顺带写了哪几个镜头的开场站位。 */
  const [written, setWritten] = useState<Pick<SavedStage, 'wrote' | 'kept'> | null>(null);
  const editor = useVersionedForm<Stage, StageForm>({
    loaded,
    toForm,
    toChanges: (form, saved) => toChanges(form, saved, latest),
    send: async (body) => {
      const saved = await api<SavedStage>('PATCH', url, { body });
      setWritten(saved);
      return saved;
    },
  });
  useEffect(() => editor.adopt(latest));
  // 刚保存好、还没有重新读到时，手上的更新。
  const newest = editor.saved.version > latest.version ? editor.saved : latest;
  const { form, saved } = editor;
  const content = useMemo(() => contentOf(form, saved, newest), [form, saved, newest]);
  const { characters, infos, aspectRatio, label } = newest;
  // 拖的时候先画手底下的，别的等空下来再算。
  const settled = useDeferredValue(content);
  const review = useMemo(() => reviewStage(settled, aspectRatio), [settled, aspectRatio]);

  // 换镜头不写进地址：没保存时只换地址也会问要不要离开，而舞台上常常改完一个接着改下一个。
  const [search] = useSearchParams();
  const [wanted, setWanted] = useState(search.get('shot'));
  const index = Math.max(
    0,
    infos.findIndex(({ shotId }) => shotId === wanted),
  );
  const info = infos[index];
  const shot = content.shots[index];

  const steps = useSteps(form, saved.version, editor.edit);
  const set = <K extends keyof StageForm>(what: K, value: StageForm[K]) =>
    steps.change(what, { ...form, [what]: value });
  const setPerson = (person: StagePerson) => set(`person:${person.characterId}`, person);
  const setShot = (next: StageShot) => set(`shot:${next.shotId}`, next);
  useUndoKey(steps.canUndo ? steps.undo : null);
  const { run, busy, problem: failure } = useAction();
  /** 舞台没有变，只把后来加的镜头的开场站位照着写好。 */
  const writeRest = () =>
    run('写好', async () => {
      const body = { version: newest.version, saveId: crypto.randomUUID() };
      setWritten(await api<SavedStage>('PATCH', url, { body }));
      await read();
    });
  const nameOf = (id: string) =>
    characters.find(({ characterId }) => characterId === id)?.name ?? '';
  const numberOf = (id: string) => infos.find(({ shotId }) => shotId === id)?.number ?? 0;
  const flipped = new Set(review.flips.map((one) => one.flipped));
  const isOdd = ({ shotId, cast }: Stage['infos'][number]) => {
    const seen = (review.seen.get(shotId) ?? []).map(({ characterId }) => characterId);
    return (
      flipped.has(shotId) ||
      cast.some((id) => !seen.includes(id)) ||
      seen.some((id) => !cast.includes(id))
    );
  };

  if (!info || !shot || content.people.length === 0) {
    return (
      <Workspace title={`${label}的舞台`}>
        <h1>{label}的舞台</h1>
        <EmptyState icon={UsersRound}>
          {info
            ? '这一场的镜头里还没有写谁出场。先在镜头的“出场”里加上人，再来摆他们站在哪里。'
            : '这一场还没有镜头。在左边场的名字后面点 +，新建一个。'}
        </EmptyState>
      </Workspace>
    );
  }
  return (
    <StillsProvider>
      <Workspace
        title={`${label}的舞台`}
        inspectorLabel="镜头的机位和姿势"
        inspector={
          <form
            className="inspector-section stand-inspector"
            onSubmit={(event) => {
              event.preventDefault();
              void editor.save();
            }}
          >
            <ShotStand
              key={info.shotId}
              info={info}
              shot={shot}
              people={content.people}
              characters={characters}
              onShot={setShot}
              onPerson={setPerson}
            />
            <section className="stand-group" aria-label="想怎么站">
              <TextArea
                label="想怎么站（整场，可以不写）"
                value={content.note}
                onChange={(note) => set('note', note)}
                maxLength={STAGE_NOTE_MAX_LENGTH}
                rows={3}
                placeholder="例如：两个人隔着长椅面对面，阿栀在左边，后来坐下"
              />
              <AgentCanStage hasNote={content.note.trim() !== ''} />
            </section>
            <SaveSection editor={editor} describe={(data) => describeStage(data, newest)} />
            {!editor.changed && written && <Written {...written} />}
          </form>
        }
      >
        <header className="stand-title">
          <h1>{label}的舞台</h1>
          <div className="stand-undo">
            <Button size="small" icon={Undo2} disabled={!steps.canUndo} onClick={steps.undo}>
              撤回上一步
            </Button>
            {editor.changed && !editor.uncertain && (
              <Button size="small" variant="quiet" onClick={() => steps.change('', toForm(saved))}>
                放弃没保存的
              </Button>
            )}
          </div>
          <p className="muted">
            人站在哪里全场共用，镜头只管机位和姿势。
            {!newest.arranged && '现在是程序先排的，拖一下、保存，就是你的。'}
          </p>
        </header>
        <RefreshProblem problem={problem} refresh={refresh} />
        <div className="stand-both" data-ratio={aspectRatio}>
          <Panel title="俯视图" note="拖人、拖箭头转身、拖机位">
            <TopView
              content={content}
              shot={shot}
              aspectRatio={aspectRatio}
              numberOf={numberOf}
              nameOf={nameOf}
              review={review}
              onPerson={setPerson}
              onShot={setShot}
              onSelect={setWanted}
            />
          </Panel>
          <Panel title={`镜头 ${info.number} 的站位图`} note="一拖就变，不用先保存">
            <Still
              people={content.people}
              shot={shot}
              aspectRatio={aspectRatio}
              label={`镜头 ${info.number} 开场的站位图`}
              isLarge
            />
            <Seen
              seen={review.seen.get(shot.shotId) ?? []}
              people={content.people}
              nameOf={nameOf}
            />
          </Panel>
        </div>
        {info.hasPreviz && (
          <Notice tone="info">
            <p>
              这个镜头有白模，拍的时候照<Link to={previzPath(info.shotId)}>白模</Link>
              的站位和机位，不照舞台。这里怎样摆都不影响它，要改请改白模。
            </p>
          </Notice>
        )}
        {newest.unwritten.length > 0 && !editor.changed && (
          <Notice tone="warning">
            <p>
              镜头 {newest.unwritten.join('、')}{' '}
              的“开场站位”和舞台对不上：可能是摆过之后才加的，或者改过出场。
            </p>
            <div className="actions">
              <Button size="small" disabled={busy} onClick={() => void writeRest()}>
                照舞台写好
              </Button>
            </div>
          </Notice>
        )}
        <Problem text={failure} />
        <Odd
          info={info}
          shot={shot}
          review={review}
          nameOf={nameOf}
          numberOf={numberOf}
          onShot={setShot}
        />
        <Panel title="整场的站位图" note="从左到右看左右、远近接不接得上">
          <ol className="stand-strip" data-ratio={aspectRatio} aria-label="整场的站位图">
            {infos.map((one, at) => {
              const own = settled.shots[at];
              const odd = isOdd(one);
              if (!own) return null;
              const size = one.size ? SHOT_SIZE_LABELS[one.size] : '没写景别';
              return (
                <li key={one.shotId}>
                  <button
                    type="button"
                    className={classes('stand-tile', one === info && 'current')}
                    aria-pressed={one === info}
                    aria-label={`镜头 ${one.number} ${size}${odd ? '，有要留意的' : ''}`}
                    onClick={() => setWanted(one.shotId)}
                  >
                    <Still people={settled.people} shot={own} aspectRatio={aspectRatio} label="" />
                    <span className="stand-number">{one.number}</span>
                    <span className="stand-tile-note">
                      {size}
                      {odd && <TriangleAlert size={13} aria-hidden />}
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        </Panel>
      </Workspace>
    </StillsProvider>
  );
}

/** 图里谁是谁。从左到右。 */
function Seen({
  seen,
  people,
  nameOf,
}: {
  seen: readonly SeenPerson[];
  people: readonly StagePerson[];
  nameOf: (id: string) => string;
}) {
  if (seen.length === 0) return <p className="muted">画面里没有人。</p>;
  return (
    <ul className="stand-seen" aria-label="画面里从左到右">
      {seen.map(({ characterId, facing, hasFace }) => {
        const color = people.find((one) => one.characterId === characterId)?.color ?? 'tan';
        return (
          <li key={characterId}>
            <span className="previz-swatch" style={{ backgroundColor: colorOf(color) }} />
            {nameOf(characterId)}
            <span className="muted">
              {facing}
              {!hasFace && '，看不到头'}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** 这个镜头要留意的：左右反了，拍到了没写出场的人，或者写了出场却看不到。都只是提醒，不拦着保存。 */
function Odd({
  info,
  shot,
  review: { seen, flips },
  nameOf,
  numberOf,
  onShot,
}: {
  info: Stage['infos'][number];
  shot: StageShot;
  review: StageNotes;
  nameOf: (id: string) => string;
  numberOf: (id: string) => number;
  onShot: (shot: StageShot) => void;
}) {
  const visible = (seen.get(info.shotId) ?? []).map(({ characterId }) => characterId);
  const missing = info.cast.filter((id) => !visible.includes(id));
  const extra = visible.filter((id) => !info.cast.includes(id));
  const own = flips.filter(({ flipped }) => flipped === info.shotId);
  const notes: { key: string; body: ReactNode }[] = [
    ...own.map(({ a, b, shotId, byCamera }) => ({
      key: `${a} ${b}`,
      body: byCamera ? (
        <p>
          机位过了轴线：镜头 {numberOf(shotId)} 里{nameOf(a)}在{nameOf(b)}
          左边，这个镜头里反了，接起来像换了位置。把机位拖出红的那一边，除非是故意的。
        </p>
      ) : (
        <p>
          他们在这个镜头里换了边：镜头 {numberOf(shotId)} 里{nameOf(a)}在{nameOf(b)}
          左边，这里反了。要让观众看到谁走过去，不然接起来像突然换了位置。
        </p>
      ),
    })),
    ...(missing.length > 0
      ? [
          {
            key: 'missing',
            body: (
              <p>
                出场里写着{missing.map(nameOf).join('、')}，画面里看不到。挪一下机位，或者拉远一点。
              </p>
            ),
          },
        ]
      : []),
    ...(extra.length > 0
      ? [
          {
            key: 'extra',
            body: (
              <>
                <p>
                  照现在的站位会拍到{extra.map(nameOf).join('、')}
                  ，可是这个镜头的出场里没有。真的在，就
                  <Link to={shotPagePath(info.shotId)}>去镜头里加上</Link>，不然画面里他会凭空消失。
                </p>
                <div className="actions">
                  <Button
                    size="small"
                    onClick={() =>
                      onShot({
                        ...shot,
                        actors: [
                          ...shot.actors.filter(({ characterId }) => !extra.includes(characterId)),
                          ...extra.map((characterId) => ({
                            ...{ characterId, pose: 'stand' as const },
                            away: true as const,
                          })),
                        ],
                      })
                    }
                  >
                    这个镜头里他不在
                  </Button>
                </div>
              </>
            ),
          },
        ]
      : []),
  ];
  return notes.map(({ key, body }) => (
    <Notice key={key} tone="warning">
      {body}
    </Notice>
  ));
}

const KEPT: Record<SavedStage['kept'][number]['why'], string> = {
  written: '是你自己写的。想跟着舞台，就去镜头里把它清空，再来保存',
  filmed: '已经拍过，换了会标过期',
  english: '写好了英文的拍摄说明，换了就对不上',
};
/** 保存顺带写的开场站位，照老办法拍的时候用它。 */
function Written({ wrote, kept }: Pick<SavedStage, 'wrote' | 'kept'>) {
  if (wrote.length + kept.length === 0) return null;
  return (
    <div className="muted" role="status">
      {wrote.length > 0 && (
        <p>镜头 {wrote.flatMap(({ shots }) => shots).join('、')} 的“开场站位”也跟着写好了。</p>
      )}
      {kept.map(({ shots, why }) => (
        <p key={shots.join()}>
          镜头 {shots.join('、')} 的“开场站位”没有换：{KEPT[why]}。
        </p>
      ))}
    </div>
  );
}

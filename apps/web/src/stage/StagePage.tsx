import { framePlate, reviewStage, type SeenPerson, type StageNotes } from '@green-fruit/previz';
import {
  FIRST_FRAME_MODEL,
  mediaUrl,
  pictureActivity,
  type SavedStage,
  type SegmentStanding,
  SHOT_SIZE_LABELS,
  type ShotOpening,
  STAGE_NOTE_MAX_LENGTH,
  type Stage,
  type StagePerson,
  type StageShot,
  thumbnailUrl,
} from '@green-fruit/shared';
import { Clapperboard, ImagePlus, Maximize2, TriangleAlert, Undo2, UsersRound } from 'lucide-react';
import { type ReactNode, useDeferredValue, useEffect, useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { AgentCanStage } from '../agent/AgentSetup.tsx';
import { api } from '../api.ts';
import { BatchDialog } from '../batch/BatchDialog.tsx';
import { LoadedView } from '../LoadedView.tsx';
import { previzPath, shotPagePath } from '../links.ts';
import { Problem } from '../Problems.tsx';
import { RefreshProblem } from '../RefreshProblem.tsx';
import { SaveSection } from '../SaveSection.tsx';
import { useBackground } from '../shell/background.ts';
import { Workspace } from '../shell/Page.tsx';
import { useEnterWork } from '../shell/place.tsx';
import { Button } from '../ui/Button.tsx';
import { classes } from '../ui/classes.ts';
import { EmptyState } from '../ui/EmptyState.tsx';
import { Segmented, TextArea } from '../ui/Field.tsx';
import { Modal } from '../ui/Modal.tsx';
import { Notice } from '../ui/Notice.tsx';
import { Panel } from '../ui/Panel.tsx';
import { useAction } from '../useAction.ts';
import { changesInEpisode, useKeepFresh } from '../useKeepFresh.ts';
import { useLatest } from '../useLatest.ts';
import { useLoad } from '../useLoad.ts';
import { useVersionedForm } from '../useVersionedForm.ts';
import { contentOf, describeStage, type StageForm, toChanges, toForm } from './form.ts';
import { rememberStage } from './last-stage.ts';
import { isWorthShowing, PicturePanel, PictureProblems, PlatePanels } from './PicturePanel.tsx';
import { SceneSwitch } from './SceneSwitch.tsx';
import { ShotStand } from './ShotStand.tsx';
import { Still, StillsProvider } from './Still.tsx';
import { describePicture, describeStanding } from './standing.ts';
import { colorOf, TopView } from './TopView.tsx';
import { type Behind, chosenOf, isOf, lookOfOpening, usePictures } from './usePictures.ts';
import { useSteps, useUndoKey } from './useSteps.ts';
import '../previz/previz.css';
import './stage.css';

/** 从开场图开始拍的只能照标准音说，不用先配音；现在只有这个模型能这样拍，所以先替主人选好，看得见，也能改。 */
const FROM_OPENINGS = { fromOpenings: true, speech: false, videoModel: FIRST_FRAME_MODEL };
/** 第一次来的人要一眼看懂：这一步有什么用，要不要做。 */
const PURPOSE =
  '先摆好谁站哪里、从哪边拍，给每个镜头出开场图，再从它开始拍，镜头之间就接得上。可以跳过。';
/** 会让站位换一种办法告诉模型的几类。 */
const SENT_BY = ['shots', 'choices', 'jobs', 'settings', 'works'] as const;
/** 有写操作时，舞台页自己会重新读。 */
const ignore = () => {};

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
  const review = useMemo(
    () => reviewStage({ ...settled, infos }, aspectRatio),
    [settled, infos, aspectRatio],
  );

  // 换镜头不写进地址：没保存时只换地址也会问要不要离开，而舞台上常常改完一个接着改下一个。
  const [search] = useSearchParams();
  const [wanted, setWanted] = useState(search.get('shot'));
  const index = Math.max(
    0,
    infos.findIndex(({ shotId }) => shotId === wanted),
  );
  const info = infos[index];
  const seenId = info?.shotId ?? null;
  // 顶栏的“舞台”回到这里；去分镜、画布时带上现在这个镜头。
  useEffect(
    () => rememberStage(loaded.episodeId, { sceneId: loaded.sceneId, shotId: seenId }),
    [loaded.episodeId, loaded.sceneId, seenId],
  );
  const shot = content.shots[index];

  const steps = useSteps(form, saved.version, editor.edit);
  const set = <K extends keyof StageForm>(what: K, value: StageForm[K]) =>
    steps.change(what, { ...form, [what]: value });
  const own = usePictures(loaded.sceneId, loaded.workId, loaded.episodeId);
  const { data } = own;
  /** 各段的站位靠什么告诉模型。换了模型、白模、英文或者开场图都会变。 */
  const standings = useBackground<SegmentStanding[]>(
    `${url}/standing`,
    changesInEpisode(loaded.workId, loaded.episodeId, ...SENT_BY),
  );
  // 舞台刚保存好，这里还没有照新的重新读到：这时出图会被当成别处改过，先等一下。
  const isBehind = data !== null && data.stageVersion < newest.version;
  const pictures = { ...own, busy: own.busy || isBehind };
  /** 出开场图，顺便换过来看：刚挪过人的还停在站位图上，看不到画到哪里。 */
  const drawOpenings: typeof pictures.draw = (...wanted) => {
    setView('opening');
    pictures.draw(...wanted);
  };
  /** 看站位图还是开场图。出过开场图的，一打开就看它。 */
  const [view, setView] = useState<'stand' | 'opening' | null>(null);
  /** 出过，或者正在出。第一次出的时候，下面一排要看得到画到哪里。 */
  const hasOpenings =
    data?.openings.some(
      ({ candidates, shotId }) =>
        candidates.length > 0 ||
        pictureActivity(data.jobs.filter((job) => isOf({ kind: 'opening', shotId }, job))),
    ) ?? false;
  const isOpening = hasOpenings && (view ?? 'opening') === 'opening';
  /** 大图里看的是哪一张，不写就看选中的，没有选过就看最新的。 */
  const [looking, setLooking] = useState<string | null>(null);
  const [isStripLarge, setStripLarge] = useState(false);
  /** 正在把哪几段送去拍，编号用逗号连着。 */
  const [filming, setFilming] = useState<{ key: string; open: boolean } | null>(null);
  const [hidesPlate, setHidesPlate] = useState(false);
  const setPerson = (person: StagePerson) => {
    // 一动手就换回站位图，看得到在变。
    setView('stand');
    set(`person:${person.characterId}`, person);
  };
  const setShot = (next: StageShot) => {
    setView('stand');
    set(`shot:${next.shotId}`, next);
  };
  /** 站位图后面的空景，取景框照现在的机位，不等保存。 */
  const behindOf = (one: StageShot): Behind | null => {
    const { side } = framePlate(one, aspectRatio);
    const plate = data?.plates.find((own) => own.side === side)?.current;
    if (!plate || hidesPlate) return null;
    const ratio = plate.width / plate.height;
    return { mediaId: plate.mediaId, ratio, crop: framePlate(one, aspectRatio, ratio).crop };
  };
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
    const seen = (review.inFrame.get(shotId) ?? []).map(({ characterId }) => characterId);
    return (
      flipped.has(shotId) ||
      cast.some((id) => !seen.includes(id)) ||
      seen.some((id) => !cast.includes(id))
    );
  };

  if (!info || !shot) {
    return (
      <Workspace title={`${label}的舞台`}>
        <SceneSwitch sceneId={loaded.sceneId} />
        <h1>{label}的舞台</h1>
        <p>{PURPOSE}</p>
        <EmptyState icon={UsersRound}>
          这一场还没有镜头。在左边场的名字后面点 +，新建一个。
        </EmptyState>
      </Workspace>
    );
  }
  /** 图片机器现在能用，能出空景和开场图。 */
  const canDraw = data !== null && !data.problem;
  const standing = standings.data?.find(({ shotIds }) => shotIds.includes(info.shotId));
  const first = standing?.shotIds[0];
  const opening = data?.openings.find(({ shotId }) => shotId === info.shotId);
  const opened =
    opening &&
    (opening.candidates.find(({ jobId }) => jobId === looking) ??
      chosenOf(opening) ??
      opening.candidates.at(-1));
  /** 现在能出、还没有出过、也没有在出的。 */
  const lacking = (data?.openings ?? []).filter(
    ({ candidates, problem: why, shotId }) =>
      candidates.length === 0 &&
      why === null &&
      !pictureActivity((data?.jobs ?? []).filter((job) => job.stage?.shotId === shotId)),
  );
  /** 选好了开场图的几段。合成一段的也列进去，由报价说明要先拆开。 */
  const picked = [
    ...new Set(
      (data?.openings ?? []).flatMap(({ chosen, shotId }) =>
        chosen ? (infos.find((one) => one.shotId === shotId)?.segmentId ?? []) : [],
      ),
    ),
  ];
  const strip = (
    <ol
      className="stand-strip"
      data-ratio={aspectRatio}
      aria-label={isOpening ? '整场的开场图' : '整场的站位图'}
    >
      {infos.map((one, at) => {
        const own = settled.shots[at];
        if (!own) return null;
        const odd = isOdd(one);
        const size = one.size ? SHOT_SIZE_LABELS[one.size] : '没写景别';
        const drawn = data?.openings.find(({ shotId }) => shotId === one.shotId);
        const look = isOpening ? lookOfOpening(drawn, data?.jobs ?? []) : null;
        const image = drawn && (chosenOf(drawn) ?? drawn.candidates.at(-1));
        const note = look ? look.text : odd ? '有要留意的' : '';
        return (
          <li key={one.shotId}>
            <button
              type="button"
              className={classes('stand-tile', one === info && 'current')}
              aria-pressed={one === info}
              aria-label={`镜头 ${one.number} ${size}${note ? ` ${note}` : ''}`}
              onClick={() => setWanted(one.shotId)}
            >
              {isOpening && image ? (
                <img
                  className={classes('stand-opening', image.jobId !== drawn?.chosen && 'unchosen')}
                  data-ratio={aspectRatio}
                  src={thumbnailUrl(image.mediaId, 640)}
                  alt=""
                />
              ) : (
                <Still
                  people={settled.people}
                  shot={own}
                  cast={one.cast}
                  aspectRatio={aspectRatio}
                  behind={behindOf(own)}
                  label=""
                />
              )}
              <span className="stand-number">{one.number}</span>
              <span className="stand-tile-note">
                {size}
                {look ? (
                  <span className={classes('stand-look', look.tone)}>{look.text}</span>
                ) : (
                  odd && <TriangleAlert size={13} aria-hidden />
                )}
              </span>
            </button>
          </li>
        );
      })}
    </ol>
  );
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
              plates={data?.plates ?? []}
              canDraw={canDraw}
              aspectRatio={aspectRatio}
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
        <SceneSwitch sceneId={loaded.sceneId} />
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
          <p>{PURPOSE}</p>
          <p className="muted">
            人站在哪里全场共用，镜头只管机位和姿势。
            {!newest.arranged && '现在是程序先排的，拖一下、保存，就是你的。'}
          </p>
        </header>
        <RefreshProblem problem={problem} refresh={refresh} />
        {content.people.length === 0 && (
          <Notice tone="info">
            <p>
              这一场的镜头里还没有写谁出场。拍空镜的不用摆人，定好机位就能出开场图，要有的物件写在“另外要说的”里；要有人的，先在镜头的“出场”里加上。
            </p>
          </Notice>
        )}
        <div className="stand-both" data-ratio={aspectRatio}>
          <Panel title="俯视图" note="拖人、拖箭头转身、拖机位">
            <TopView
              content={content}
              shot={shot}
              cast={info.cast}
              aspectRatio={aspectRatio}
              numberOf={numberOf}
              nameOf={nameOf}
              review={review}
              onPerson={setPerson}
              onShot={setShot}
              onSelect={setWanted}
            />
          </Panel>
          <Panel
            title={`镜头 ${info.number} 的${isOpening && opened ? '开场图' : '站位图'}`}
            note={isOpening && opened ? `第 ${opened.number} 张` : '一拖就变，不用先保存'}
            actions={
              !isOpening &&
              data?.plates[0]?.current && (
                <Button
                  unlocked
                  size="small"
                  className="toggle"
                  aria-pressed={!hidesPlate}
                  onClick={() => setHidesPlate(!hidesPlate)}
                >
                  背后放空景
                </Button>
              )
            }
          >
            {isOpening && opened ? (
              <img
                className="stand-opening"
                data-ratio={aspectRatio}
                src={mediaUrl(opened.mediaId)}
                alt={`镜头 ${info.number} 的开场图，第 ${opened.number} 张`}
              />
            ) : (
              <Still
                people={content.people}
                shot={shot}
                cast={info.cast}
                aspectRatio={aspectRatio}
                label={`镜头 ${info.number} 开场的站位图`}
                behind={behindOf(shot)}
                isLarge
              />
            )}
            {!(isOpening && opened) && (
              <p className="stand-sent">
                <strong>{describePicture(canDraw)}</strong>
                {standing
                  ? describeStanding(standing, {
                      shotId: info.shotId,
                      first: first === info.shotId ? null : numberOf(first ?? ''),
                      hasCast: info.cast.length > 0,
                    })
                  : standings.failed && '站位怎样告诉模型没有读到，会自己再试。'}
                {standing && editor.changed && '没有保存的不算。'}
              </p>
            )}
            <Seen
              seen={review.seen.get(shot.shotId) ?? []}
              people={content.people}
              nameOf={nameOf}
            />
          </Panel>
        </div>
        {standing?.source === 'previz' && (
          <Notice tone="info">
            <p>
              这个镜头有白模，拍的时候照<Link to={previzPath(info.shotId)}>白模</Link>
              的站位和机位，不照舞台，要改请改白模。选好开场图、从它开始拍的，照开场图，不带白模。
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
          canDraw={canDraw}
          onShot={setShot}
        />
        <PictureProblems pictures={pictures} />
        {data && opening && isWorthShowing(data)(opening) && (
          <PicturePanel
            key={info.shotId}
            pictureKey={{ kind: 'opening', shotId: info.shotId }}
            title={`镜头 ${info.number} 的开场图`}
            about={<WhoIsIn opening={opening} />}
            pictures={{ ...pictures, draw: drawOpenings }}
            data={data}
            isUnsaved={editor.changed}
            shown={isOpening ? (opened?.jobId ?? null) : null}
            onShow={(jobId) => {
              setLooking(jobId);
              setView('opening');
            }}
          />
        )}
        <Panel
          title={isOpening ? '整场的开场图' : '整场的站位图'}
          note="从左到右看左右、远近、天色接不接得上"
          actions={
            <>
              {hasOpenings && (
                <Segmented
                  unlocked
                  hideLabel
                  label="整场看哪一种"
                  value={isOpening ? 'opening' : 'stand'}
                  options={[
                    { value: 'stand', label: '站位图' },
                    { value: 'opening', label: '开场图' },
                  ]}
                  onChange={setView}
                />
              )}
              <Button unlocked size="small" icon={Maximize2} onClick={() => setStripLarge(true)}>
                放大看
              </Button>
              {picked.length > 0 && (
                <Button
                  size="small"
                  icon={Clapperboard}
                  disabled={editor.changed}
                  title={editor.changed ? '舞台有没保存的修改，先保存再拍' : undefined}
                  onClick={() => setFilming({ key: picked.join(), open: true })}
                >
                  拍选好的 {picked.length} 个
                </Button>
              )}
              {lacking.length > 0 && (
                <Button
                  size="small"
                  variant="primary"
                  icon={ImagePlus}
                  disabled={pictures.busy || pictures.submission.blocked || editor.changed}
                  title={editor.changed ? '舞台有没保存的修改，先保存再出' : undefined}
                  onClick={() =>
                    drawOpenings(
                      lacking.map(({ shotId }) => ({ kind: 'opening', shotId })),
                      { count: 1 },
                      `${lacking.length} 个镜头的开场图`,
                    )
                  }
                >
                  出没有的 {lacking.length} 张
                </Button>
              )}
            </>
          }
        >
          {strip}
        </Panel>
        {/* 一直放在页面里：没收到回答时关掉再打开，仍然记得上次那一份。换了镜头才是新的一份。 */}
        {filming && (
          <BatchDialog
            key={filming.key}
            open={filming.open}
            title={`从开场图开始拍：${label}`}
            scope={{ kind: 'segments', ids: filming.key.split(',') }}
            initial={FROM_OPENINGS}
            onClose={() => setFilming({ ...filming, open: false })}
            onChanged={ignore}
          />
        )}
        {data?.plates.some(isWorthShowing(data)) && <PlatePanels pictures={pictures} data={data} />}
        <Modal
          open={isStripLarge}
          onClose={() => setStripLarge(false)}
          title={`${label}：${isOpening ? '开场图' : '站位图'}`}
          full
        >
          <div className="modal-body stand-wall">{isStripLarge && strip}</div>
        </Modal>
      </Workspace>
    </StillsProvider>
  );
}

/** 这张开场图里会画谁。没有写出场、照站位又拍得到的也要画，不然他会凭空消失。 */
function WhoIsIn({ opening: { people } }: { opening: ShotOpening }) {
  const extra = people.filter(({ isExtra }) => isExtra);
  return (
    <p>
      先看拍出来大概是什么样、前后接不接得上。选好之后，用自部署的原版 H3 拍，就从这一张开始。
      {people.length === 0
        ? '画面里没有人。'
        : `会画进去：${people.map(({ name }) => name).join('、')}。`}
      {extra.length > 0 &&
        `${extra.map(({ name }) => name).join('、')}没有写进出场，照站位拍得到，所以也画。`}
    </p>
  );
}

/** 图里谁是谁。从左到右，和图上一样只有出场的人。 */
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

/** 这个镜头要留意的：左右反了，照得到没写出场的人，或者写了出场却看不到。都只是提醒，不拦着保存。 */
function Odd({
  info,
  shot,
  review: { seen, inFrame, flips },
  nameOf,
  numberOf,
  canDraw,
  onShot,
}: {
  info: Stage['infos'][number];
  shot: StageShot;
  review: StageNotes;
  nameOf: (id: string) => string;
  numberOf: (id: string) => number;
  /** 现在能出开场图。 */
  canDraw: boolean;
  onShot: (shot: StageShot) => void;
}) {
  const visible = (seen.get(info.shotId) ?? []).map(({ characterId }) => characterId);
  const missing = info.cast.filter((id) => !visible.includes(id));
  const extra = (inFrame.get(info.shotId) ?? []).flatMap(({ characterId }) =>
    info.cast.includes(characterId) ? [] : characterId,
  );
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
                  {extra.map(nameOf).join('、')}
                  也站在镜头照得到的地方，可是这个镜头的出场里没有，所以图上没画
                  {canDraw && '，出开场图时会画进去'}。真的在，就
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

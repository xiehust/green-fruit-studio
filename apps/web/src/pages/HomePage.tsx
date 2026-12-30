import { CHANGE_KINDS, type Home, SAMPLE_SCRIPT } from '@green-fruit/shared';
import { FilePlus2, Upload } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useState } from 'react';
import { ArchivedLink, ArchivingNotice, useArchiving } from '../home/archiving.tsx';
import { ContinueCard } from '../home/ContinueCard.tsx';
import { FirstImport, ImportZone } from '../home/ImportZone.tsx';
import { ActiveJobs, MonthSpending, Todos } from '../home/SidePanels.tsx';
import { WorkList } from '../home/WorkList.tsx';
import { LoadedView } from '../LoadedView.tsx';
import { RefreshProblem } from '../RefreshProblem.tsx';
import { ImportDialog } from '../script/ImportDialog.tsx';
import { LateImportProblem } from '../script/LateImportProblem.tsx';
import { Page } from '../shell/Page.tsx';
import { Button, ButtonLink } from '../ui/Button.tsx';
import { useFileDrop } from '../useFileDrop.ts';
import { changesOf, useKeepFresh } from '../useKeepFresh.ts';
import { useLatest } from '../useLatest.ts';
import { useLoad } from '../useLoad.ts';
import { usePolling } from '../usePolling.ts';

const MONTH_CHECK_MS = 60_000;
/** 只剩要等很久的任务时，隔这么久看一次。 */
const SLOW_POLL_MS = 30_000;
const ACTIVITIES = { soon: 'busy', later: 'waiting', never: null } as const;

const HOME_EVERY_MS = 2000;
const ANYTHING = changesOf(
  ...CHANGE_KINDS.filter((kind) => kind !== 'members' && kind !== 'agent'),
);

/** 首页的地址。月初按这台电脑的时区算，服务器不知道主人在哪里。 */
function homeUrl(): string {
  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).toISOString();
  return `/api/home?${new URLSearchParams({ monthStart })}`;
}

/** 要导入到哪里。null 表示没有在导入。 */
interface Importing {
  workId?: string;
  file?: File;
}

export function HomePage() {
  const [url, setUrl] = useState(homeUrl);
  // 一直开着跨过月底时，换成新的月份重新读。
  useEffect(() => {
    const timer = setInterval(() => setUrl(homeUrl()), MONTH_CHECK_MS);
    return () => clearInterval(timer);
  }, []);
  const { state, reload } = useLoad<Home>(url);
  const [importing, setImporting] = useState<Importing | null>(null);
  /** 关掉导入的对话框，或者关掉之后才导入好，都加 1：可能多了一部作品或一份剧本，要重新读。 */
  const [changes, setChanges] = useState(0);
  /** 现在一部作品都没有。由下面显示的最新内容决定：第一次导入之后，右上角的按钮马上出现。 */
  const [isEmpty, setEmpty] = useState(false);
  const onChanged = useCallback(() => setChanges((count) => count + 1), []);
  // 对话框开着时由它自己收，不然会忘了是要导入到哪部作品。
  const isDragging = useFileDrop((file) => {
    if (!importing) setImporting({ file });
  });
  const isOver = isDragging && !importing;
  return (
    <Page
      title="作品"
      actions={
        // 还没有作品时，这几个按钮在正中间，不重复。
        !(state.status === 'ready' && isEmpty) && (
          <>
            <ButtonLink to="/works/new" icon={FilePlus2}>
              新建空白作品
            </ButtonLink>
            <Button variant="primary" icon={Upload} onClick={() => setImporting({})}>
              导入剧本
            </Button>
          </>
        )
      }
    >
      <LateImportProblem />
      <LoadedView state={state} reload={reload}>
        {(loaded) => (
          <Content
            loaded={loaded}
            url={url}
            isOver={isOver}
            changes={changes}
            onImport={setImporting}
            onEmpty={setEmpty}
          />
        )}
      </LoadedView>
      <ImportDialog
        open={importing !== null}
        onClose={() => {
          setImporting(null);
          onChanged();
        }}
        onImported={onChanged}
        file={importing?.file ?? null}
        {...(importing?.workId ? { workId: importing.workId } : {})}
      />
    </Page>
  );
}

function Content({
  loaded,
  url,
  isOver,
  changes,
  onImport,
  onEmpty,
}: {
  loaded: Home;
  url: string;
  isOver: boolean;
  changes: number;
  onImport: (importing: Importing) => void;
  onEmpty: (isEmpty: boolean) => void;
}) {
  const { latest: home, read, refresh, problem } = useLatest(loaded, url);
  const isEmpty = home.works.length === 0;
  // 在显示之前就告诉外面，不会闪一下。
  useLayoutEffect(() => onEmpty(isEmpty), [isEmpty, onEmpty]);
  useEffect(() => {
    if (changes > 0) void refresh();
  }, [changes, refresh]);
  usePolling(ACTIVITIES[home.active.changes], refresh, SLOW_POLL_MS);
  // 这里看的是全部作品，读一次要查的多，隔得久一点。
  useKeepFresh(read, ANYTHING, { loaded, every: HOME_EVERY_MS });
  const archiving = useArchiving(refresh);
  if (isEmpty) {
    const sample = () =>
      onImport({ file: new File([SAMPLE_SCRIPT.text], `${SAMPLE_SCRIPT.name}.txt`) });
    return (
      <>
        <ArchivingNotice archiving={archiving} />
        <ArchivedLink count={home.archived} />
        <FirstImport
          isOver={isOver}
          onImport={() => onImport({})}
          onSample={sample}
          onCreated={refresh}
        />
      </>
    );
  }
  const importInto = (workId: string) => onImport({ workId });
  return (
    <>
      <RefreshProblem problem={problem} refresh={refresh} />
      <div className="home">
        <div className="home-main">
          <ImportZone isOver={isOver} onImport={() => onImport({})} />
          {home.latest && <ContinueCard latest={home.latest} />}
          <WorkList
            works={home.works}
            archived={home.archived}
            onImport={importInto}
            archiving={archiving}
          />
        </div>
        <aside className="home-side" aria-label="要处理的事和花费">
          <Todos todos={home.todos} onImport={importInto} refresh={refresh} />
          <ActiveJobs active={home.active} workerRunning={home.workerRunning} />
          <MonthSpending month={home.month} />
        </aside>
      </div>
    </>
  );
}

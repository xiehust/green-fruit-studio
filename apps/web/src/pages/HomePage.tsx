import { type Home, SAMPLE_SCRIPT } from '@green-fruit/shared';
import { FilePlus2, Upload } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ContinueCard } from '../home/ContinueCard.tsx';
import { FirstImport, ImportZone, useFileDrop } from '../home/ImportZone.tsx';
import { ActiveJobs, MonthSpending, Todos } from '../home/SidePanels.tsx';
import { WorkList } from '../home/WorkList.tsx';
import { LoadedView } from '../LoadedView.tsx';
import { RefreshProblem } from '../RefreshProblem.tsx';
import { ImportDialog } from '../script/ImportDialog.tsx';
import { Page } from '../shell/Page.tsx';
import { Button, ButtonLink } from '../ui/Button.tsx';
import { useLatest } from '../useLatest.ts';
import { useLoad } from '../useLoad.ts';
import { usePolling } from '../usePolling.ts';

const MONTH_CHECK_MS = 60_000;
/** 只剩要等很久的任务时，隔这么久看一次。 */
const SLOW_POLL_MS = 30_000;
const ACTIVITIES = { soon: 'busy', later: 'waiting', never: null } as const;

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
  const isOver = useFileDrop((file) => setImporting({ file }));
  const open = (workId?: string) => setImporting(workId ? { workId } : {});
  return (
    <Page
      title="作品"
      actions={
        // 还没有作品时，这几个按钮在正中间，不重复。
        (state.status !== 'ready' || state.data.works.length > 0) && (
          <>
            <ButtonLink to="/works/new" icon={FilePlus2}>
              新建空白作品
            </ButtonLink>
            <Button variant="primary" icon={Upload} onClick={() => open()}>
              导入剧本
            </Button>
          </>
        )
      }
    >
      <LoadedView state={state} reload={reload}>
        {(loaded) => <Content loaded={loaded} url={url} isOver={isOver} onImport={setImporting} />}
      </LoadedView>
      <ImportDialog
        open={importing !== null}
        onClose={() => setImporting(null)}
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
  onImport,
}: {
  loaded: Home;
  url: string;
  isOver: boolean;
  onImport: (importing: Importing) => void;
}) {
  const { latest: home, refresh, problem } = useLatest(loaded, url);
  usePolling(ACTIVITIES[home.active.changes], refresh, SLOW_POLL_MS);
  if (home.works.length === 0) {
    const sample = () =>
      onImport({ file: new File([SAMPLE_SCRIPT.text], `${SAMPLE_SCRIPT.name}.txt`) });
    return <FirstImport isOver={isOver} onImport={() => onImport({})} onSample={sample} />;
  }
  const importInto = (workId: string) => onImport({ workId });
  return (
    <>
      <RefreshProblem problem={problem} refresh={refresh} />
      <div className="home">
        <div className="home-main">
          <ImportZone isOver={isOver} onImport={() => onImport({})} />
          {home.latest && <ContinueCard latest={home.latest} />}
          <WorkList works={home.works} onImport={importInto} />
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

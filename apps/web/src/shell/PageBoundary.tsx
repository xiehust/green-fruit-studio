import { RotateCw } from 'lucide-react';
import { Component, type ReactNode, Suspense } from 'react';
import { PageNotDownloadedError } from '../pages.ts';
import { Button } from '../ui/Button.tsx';
import { Notice } from '../ui/Notice.tsx';

interface Props {
  /** 变了就再试一次，例如换了地址。 */
  resetKey: string;
  /** 点“重试”时先做的事，例如重新读取。做完才重画，不然还是用旧的内容，会再出错一次。 */
  onRetry?: () => Promise<void>;
  children: ReactNode;
}

/**
 * 等里面的脚本下载。没下载下来，或者显示时出错，只换掉这一块，说明情况并能重试。外壳和导航还在，
 * 可以去别的页面。
 */
export class PageBoundary extends Component<Props, { error: unknown }> {
  override state: { error: unknown } = { error: null };

  static getDerivedStateFromError(error: unknown) {
    return { error: error || new Error('没有说明的错误') };
  }

  override componentDidUpdate(previous: Props) {
    if (this.state.error && previous.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }

  override render() {
    const { error } = this.state;
    if (!error) {
      return (
        <Suspense fallback={<p className="loading">正在读取…</p>}>{this.props.children}</Suspense>
      );
    }
    if (error instanceof PageNotDownloadedError) return <NotDownloaded />;
    return (
      <Crash
        onRetry={async () => {
          await this.props.onRetry?.();
          this.setState({ error: null });
        }}
      />
    );
  }
}

/** 连外壳也显示不出来时，整页只剩这一块。 */
export const RootCrash = () => <Crash onRetry={() => window.location.reload()} />;

function Crash({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="page">
      <h1>这一页显示不出来</h1>
      <Notice tone="error">
        <p>页面出错了。已经保存的内容没有受影响，还没保存的可能已经丢失。</p>
        <p>可以先重试；还是不行的话，刷新网页，或者先去别的页面。</p>
        <div className="actions">
          <Button size="small" icon={RotateCw} onClick={onRetry}>
            重试
          </Button>
        </div>
      </Notice>
    </div>
  );
}

const NotDownloaded = () => (
  <div className="load-failure">
    <Notice tone="error">
      <p>这一页没有打开。可能是网络断了一下，或者刚刚更新过版本，刷新一般就好。</p>
      <div className="actions">
        <Button size="small" icon={RotateCw} onClick={() => window.location.reload()}>
          刷新
        </Button>
      </div>
    </Notice>
  </div>
);

import { RotateCw } from 'lucide-react';
import { Component, type ReactNode } from 'react';
import { Button } from '../ui/Button.tsx';
import { Notice } from '../ui/Notice.tsx';

interface Props {
  /** 变了就再试一次，例如换了地址。 */
  resetKey: string;
  /** 点“重试”时先做的事，例如重新读取。做完才重画，不然还是用旧的内容，会再出错一次。 */
  onRetry?: () => Promise<void>;
  children: ReactNode;
}

/** 里面的内容显示出错时，只换掉这一块，说明情况并能重试。外壳和导航还在，可以去别的页面。 */
export class PageBoundary extends Component<Props, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override componentDidUpdate(previous: Props) {
    if (this.state.failed && previous.resetKey !== this.props.resetKey) {
      this.setState({ failed: false });
    }
  }

  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <Crash
        onRetry={async () => {
          await this.props.onRetry?.();
          this.setState({ failed: false });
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

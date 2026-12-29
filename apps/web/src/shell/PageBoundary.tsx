import { RotateCw } from 'lucide-react';
import { Component, type ReactNode, Suspense } from 'react';
import { Button } from '../ui/Button.tsx';
import { Notice } from '../ui/Notice.tsx';

interface Props {
  /** 换了地址就重新来过，一页坏了不影响别的页。 */
  pathname: string;
  children: ReactNode;
}

/** 等这一页的脚本下载。没下载下来，或者显示时出错，就说明并让人刷新，不会整个变成空白。 */
export class PageBoundary extends Component<Props, { failedAt: string | null }> {
  override state = { failedAt: null };

  static getDerivedStateFromError() {
    return { failedAt: '' };
  }

  static getDerivedStateFromProps({ pathname }: Props, { failedAt }: { failedAt: string | null }) {
    if (failedAt === '') return { failedAt: pathname };
    return failedAt === null || failedAt === pathname ? null : { failedAt: null };
  }

  override render() {
    if (this.state.failedAt === null) {
      return (
        <Suspense fallback={<p className="loading">正在读取…</p>}>{this.props.children}</Suspense>
      );
    }
    return (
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
  }
}

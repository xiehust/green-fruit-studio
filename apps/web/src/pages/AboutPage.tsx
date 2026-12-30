import { type About, LICENSE_FILES } from '@green-fruit/shared';
import { LoadedView } from '../LoadedView.tsx';
import { Page } from '../shell/Page.tsx';
import { useLoad } from '../useLoad.ts';

const SOURCE = 'https://github.com/xiehust/green-fruit-studio';

/** 用的是哪一版，和里面用到的东西的许可证。 */
export function AboutPage() {
  const { state, reload } = useLoad<About>('/api/about');
  return (
    <Page title="关于" narrow>
      <LoadedView state={state} reload={reload}>
        {({ version, licenses }) => (
          <>
            <section className="panel">
              <h2>漫剧创作</h2>
              <p>{version ? `版本 ${version}` : '从代码启动，没有版本号'}</p>
              <p>
                可以自己使用，不能用来赚钱，也不能再发给别人，以许可证的原文为准。代码和说明在{' '}
                <a href={SOURCE} target="_blank" rel="noreferrer">
                  GitHub
                </a>
                。
              </p>
            </section>
            <section className="panel">
              <h2>许可证</h2>
              <ul className="stack">
                {licenses.map((name) => (
                  <li key={name}>
                    <a href={`/licenses/${name}`} target="_blank" rel="noreferrer">
                      {LICENSE_FILES[name]}
                    </a>
                  </li>
                ))}
              </ul>
              {!licenses.includes('third-party.txt') && (
                <p className="muted">第三方程序的那一份打安装包时才生成，这里没有。</p>
              )}
            </section>
          </>
        )}
      </LoadedView>
    </Page>
  );
}

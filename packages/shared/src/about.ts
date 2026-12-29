/** “关于”里能打开的许可证，按这个顺序显示。文件在网页的 licenses 目录里。 */
export const LICENSE_FILES = {
  'studio.txt': 'studio 自己的许可证',
  'third-party.txt': '第三方程序',
  'scripts.txt': '网页里用到的程序',
  'inter-OFL.txt': 'Inter 字体',
  'noto-sans-sc-OFL.txt': 'Noto Sans SC 字体',
} as const;

export type LicenseFile = keyof typeof LICENSE_FILES;

export interface About {
  /** 安装包的版本。从代码启动的没有。 */
  version: string | null;
  /** 这一份里真的有的。third-party.txt 打安装包时才生成。 */
  licenses: LicenseFile[];
}

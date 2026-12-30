import { createContext, useContext } from 'react';

/**
 * 归档的作品只能看。外壳给它的页面设成 true，里面的按钮、输入框和下拉默认都不能用，所以新加的不用另外写；只是看的，
 * 例如播放和展开，以及归档之后也要能做的，例如取消和取回来，写 unlocked。服务器照样会拦，这里只是不让人白点。
 */
export const LockedContext = createContext(false);

export interface Unlockable {
  /** 作品归档之后也能用：只看不改，或者是结清和取回来。 */
  unlocked?: boolean | undefined;
}

export const useLocked = (unlocked: boolean | undefined): boolean =>
  useContext(LockedContext) && !unlocked;

/** 鼠标停在不能用的按钮上时说明。 */
export const LOCKED_NOTE = '已归档，取回来才能改';

/** 拼出类名，去掉空的。 */
export const classes = (...names: (string | false | undefined)[]) =>
  names.filter(Boolean).join(' ');

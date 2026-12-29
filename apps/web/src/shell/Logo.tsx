/** 青果的标志：一颗果子，中间是播放键。 */
export function Logo({ size = 34 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 34 34" className="logo" aria-hidden="true">
      <defs>
        <linearGradient id="logo-body" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" className="logo-from" />
          <stop offset="1" className="logo-to" />
        </linearGradient>
      </defs>
      <path
        d="M17 10.5c-7.2-2.6-13.2 1.9-13.2 9.2 0 6.9 5.4 12 13.2 12s13.2-5.1 13.2-12c0-7.3-6-11.8-13.2-9.2z"
        fill="url(#logo-body)"
      />
      <path d="M17 10.8c-.4-4.2 2.3-8 8.7-8.6.5 5.4-3 8.6-8.7 8.6z" className="logo-leaf" />
      <path
        d="M13.9 16.7v8.2c0 .8.9 1.3 1.6.9l6.7-4.1c.6-.4.6-1.3 0-1.7l-6.7-4.2c-.7-.4-1.6.1-1.6.9z"
        className="logo-play"
      />
    </svg>
  );
}

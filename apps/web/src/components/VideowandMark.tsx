/**
 * Videowand brand mark: the same three portrait monitors on a dark rounded tile
 * as the macOS control app icon (deploy/mac/build-control-app.sh).
 */
export function VideowandMark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 1024 1024"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <linearGradient id="vw-mark-tile" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#292b36" />
          <stop offset="1" stopColor="#0d0d12" />
        </linearGradient>
        <linearGradient id="vw-mark-blue" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#5e9eff" />
          <stop offset="1" stopColor="#3347bf" />
        </linearGradient>
        <linearGradient id="vw-mark-purple" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#9e73ff" />
          <stop offset="1" stopColor="#5233b8" />
        </linearGradient>
        <linearGradient id="vw-mark-teal" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#47d1c7" />
          <stop offset="1" stopColor="#1f5c99" />
        </linearGradient>
        <clipPath id="vw-mark-screen-blue">
          <rect x="244" y="396" width="140" height="276" rx="12" />
        </clipPath>
        <clipPath id="vw-mark-screen-purple">
          <rect x="442" y="396" width="140" height="276" rx="12" />
        </clipPath>
        <clipPath id="vw-mark-screen-teal">
          <rect x="640" y="396" width="140" height="276" rx="12" />
        </clipPath>
      </defs>

      {/* Rounded tile */}
      <rect
        x="100"
        y="100"
        width="824"
        height="824"
        rx="185"
        fill="url(#vw-mark-tile)"
      />
      <rect x="100" y="100" width="824" height="824" rx="185" fill="none" stroke="#ffffff" strokeOpacity="0.08" strokeWidth="3" />

      {/* Left monitor — blue */}
      <g>
        <rect x="232" y="384" width="164" height="300" rx="22" fill="#050508" />
        <rect x="232" y="384" width="164" height="300" rx="22" fill="none" stroke="#ffffff" strokeOpacity="0.22" strokeWidth="4" />
        <rect x="244" y="396" width="140" height="276" rx="12" fill="url(#vw-mark-blue)" />
        <g clipPath="url(#vw-mark-screen-blue)">
          <rect x="244" y="396" width="140" height="108" fill="#ffffff" fillOpacity="0.1" />
        </g>
        <rect x="305" y="682" width="18" height="44" fill="#333640" />
        <rect x="270" y="724" width="88" height="16" rx="8" fill="#424552" />
      </g>

      {/* Middle monitor — purple */}
      <g>
        <rect x="430" y="384" width="164" height="300" rx="22" fill="#050508" />
        <rect x="430" y="384" width="164" height="300" rx="22" fill="none" stroke="#ffffff" strokeOpacity="0.22" strokeWidth="4" />
        <rect x="442" y="396" width="140" height="276" rx="12" fill="url(#vw-mark-purple)" />
        <g clipPath="url(#vw-mark-screen-purple)">
          <rect x="442" y="396" width="140" height="108" fill="#ffffff" fillOpacity="0.1" />
        </g>
        <rect x="503" y="682" width="18" height="44" fill="#333640" />
        <rect x="468" y="724" width="88" height="16" rx="8" fill="#424552" />
      </g>

      {/* Right monitor — teal */}
      <g>
        <rect x="628" y="384" width="164" height="300" rx="22" fill="#050508" />
        <rect x="628" y="384" width="164" height="300" rx="22" fill="none" stroke="#ffffff" strokeOpacity="0.22" strokeWidth="4" />
        <rect x="640" y="396" width="140" height="276" rx="12" fill="url(#vw-mark-teal)" />
        <g clipPath="url(#vw-mark-screen-teal)">
          <rect x="640" y="396" width="140" height="108" fill="#ffffff" fillOpacity="0.1" />
        </g>
        <rect x="701" y="682" width="18" height="44" fill="#333640" />
        <rect x="666" y="724" width="88" height="16" rx="8" fill="#424552" />
      </g>
    </svg>
  );
}

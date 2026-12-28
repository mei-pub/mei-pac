interface BrandLogoProps {
  hasEmbeddedCore: boolean;
  size?: number;
}

export function BrandLogo({ hasEmbeddedCore, size = 28 }: BrandLogoProps) {
  if (hasEmbeddedCore) {
    // MeiRoute geometric multi-route compass/node emblem
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 32 32"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className="shrink-0"
        aria-hidden="true"
      >
        <rect width="32" height="32" rx="8" fill="url(#meiroute-grad)" />
        <path
          d="M8.5 22L14 10.5L18.5 18L23.5 10"
          stroke="white"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <circle cx="8.5" cy="22" r="2.2" fill="white" />
        <circle cx="23.5" cy="10" r="2.4" fill="#93C5FD" stroke="white" strokeWidth="1.4" />
        <circle cx="18.5" cy="18" r="1.8" fill="white" />
        <defs>
          <linearGradient id="meiroute-grad" x1="2" y1="2" x2="30" y2="30" gradientUnits="userSpaceOnUse">
            <stop stopColor="#2563EB" />
            <stop offset="1" stopColor="#0EA5E9" />
          </linearGradient>
        </defs>
      </svg>
    );
  }

  // Mei PAC geometric precision shield/filter emblem
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className="shrink-0"
      aria-hidden="true"
    >
      <rect width="32" height="32" rx="8" fill="url(#meipac-grad)" />
      <path
        d="M16 6.5L24 9.8V15.8C24 20.4 20.6 24.1 16 25.5C11.4 24.1 8 20.4 8 15.8V9.8L16 6.5Z"
        stroke="white"
        strokeWidth="1.9"
        strokeLinejoin="round"
      />
      <path
        d="M12.5 16.2L15 18.6L19.8 13.6"
        stroke="white"
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <defs>
        <linearGradient id="meipac-grad" x1="2" y1="2" x2="30" y2="30" gradientUnits="userSpaceOnUse">
          <stop stopColor="#1D4ED8" />
          <stop offset="1" stopColor="#2563EB" />
        </linearGradient>
      </defs>
    </svg>
  );
}

interface RadarIllustrationProps {
  active: boolean;
  size?: number;
}

export function RadarIllustration({ active, size = 96 }: RadarIllustrationProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 120 120"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className="shrink-0"
      aria-hidden="true"
    >
      <circle
        cx="60"
        cy="60"
        r="52"
        stroke="currentColor"
        strokeOpacity="0.12"
        strokeWidth="1.5"
      />
      <circle
        cx="60"
        cy="60"
        r="36"
        stroke="currentColor"
        strokeOpacity="0.18"
        strokeWidth="1.5"
        strokeDasharray="3 3"
      />
      <circle
        cx="60"
        cy="60"
        r="20"
        stroke="currentColor"
        strokeOpacity="0.24"
        strokeWidth="1.5"
      />
      <line x1="60" y1="8" x2="60" y2="112" stroke="currentColor" strokeOpacity="0.1" strokeWidth="1" />
      <line x1="8" y1="60" x2="112" y2="60" stroke="currentColor" strokeOpacity="0.1" strokeWidth="1" />

      {active && (
        <g className="animate-radar-spin">
          <path
            d="M60 60L60 10A50 50 0 0 1 104 35L60 60Z"
            fill="url(#radar-sweep-grad)"
          />
          <line
            x1="60"
            y1="60"
            x2="60"
            y2="10"
            stroke="var(--warning)"
            strokeWidth="2"
            strokeLinecap="round"
          />
        </g>
      )}

      {active && (
        <circle
          cx="60"
          cy="60"
          r="18"
          stroke="var(--warning)"
          strokeWidth="1.5"
          className="animate-pulse-ring"
        />
      )}

      <circle
        cx="60"
        cy="60"
        r="6"
        fill={active ? "var(--warning)" : "var(--primary)"}
      />
      <circle cx="82" cy="40" r="3" fill={active ? "var(--warning)" : "var(--success)"} fillOpacity="0.85" />
      <circle cx="38" cy="76" r="2.5" fill="var(--primary)" fillOpacity="0.7" />
      <circle cx="84" cy="78" r="2" fill="var(--success)" fillOpacity="0.7" />

      <defs>
        <radialGradient id="radar-sweep-grad" cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(60 60) rotate(90) scale(50)">
          <stop stopColor="#F59E0B" stopOpacity="0.34" />
          <stop offset="1" stopColor="#F59E0B" stopOpacity="0.02" />
        </radialGradient>
      </defs>
    </svg>
  );
}

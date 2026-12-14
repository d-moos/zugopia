/** Small inline-SVG chrome icons in the HUD's thick-outline toy style (24 × 24 grid). */
import React from "react";

const INK = "currentColor";
const GOLD = "#f2b632";
const RED = "#d8473a";
const PAPER = "#fff6e0";
const LAKE = "#39b7c6";
const ORANGE = "#f08a3c";

export interface HudIconProps {
  size?: number;
  className?: string;
}

const Svg: React.FC<HudIconProps & { children: React.ReactNode; strokeWidth?: number }> = ({
  size = 24,
  className,
  strokeWidth = 2,
  children,
}) => (
  <svg
    viewBox="0 0 24 24"
    width={size}
    height={size}
    className={className}
    aria-hidden="true"
    focusable="false"
    fill="none"
    stroke={INK}
    strokeWidth={strokeWidth}
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    {children}
  </svg>
);

export const IconSun: React.FC<HudIconProps> = (p) => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="4.6" fill={GOLD} />
    <path d="M12 1.9v2.5M12 19.6v2.5M1.9 12h2.5M19.6 12h2.5M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M4.9 19.1l1.8-1.8M17.3 6.7l1.8-1.8" />
  </Svg>
);

export const IconSunrise: React.FC<HudIconProps> = (p) => (
  <Svg {...p}>
    <path d="M6.5 16.5a5.5 5.5 0 0 1 11 0z" fill={GOLD} />
    <path d="M2.5 16.5h19M6 20.2h12M12 4v3.2M4.8 9.2l1.8 1.6M19.2 9.2l-1.8 1.6" />
  </Svg>
);

export const IconSunset: React.FC<HudIconProps> = (p) => (
  <Svg {...p}>
    <path d="M6.5 15a5.5 5.5 0 0 1 11 0z" fill={ORANGE} />
    <path d="M2.5 15h19M5 18.2h14M8 21.2h8M12 4.5v2.4M5.6 8.4l1.4 1.3M18.4 8.4L17 9.7" />
  </Svg>
);

export const IconMoon: React.FC<HudIconProps> = (p) => (
  <Svg {...p}>
    <path d="M19.5 14.6A8 8 0 1 1 9.4 4.5a6.3 6.3 0 0 0 10.1 10.1z" fill={PAPER} />
    <path d="M17 3.5v3M15.5 5h3" strokeWidth={1.6} />
  </Svg>
);

export const IconRain: React.FC<HudIconProps> = (p) => (
  <Svg {...p}>
    <path d="M7 14.5h10a3.6 3.6 0 0 0 .3-7.2 5.3 5.3 0 0 0-10.2 1.4A2.9 2.9 0 0 0 7 14.5z" fill={PAPER} />
    <path d="M8.5 17.5l-.8 2.6M12.5 17.5l-.8 2.6M16.5 17.5l-.8 2.6" stroke={LAKE} strokeWidth={2.2} />
  </Svg>
);

export const IconBike: React.FC<HudIconProps> = (p) => (
  <Svg {...p}>
    <circle cx="5.8" cy="15.8" r="3.7" fill={PAPER} />
    <circle cx="18.2" cy="15.8" r="3.7" fill={PAPER} />
    <path d="M5.8 15.8l3.6-6.6h6.2l2.6 6.6M9.4 9.2l3.3 6.6H5.8M15.6 9.2l-1.1-2.9h2.6M8 6.6h3.3" />
  </Svg>
);

export const IconBoat: React.FC<HudIconProps> = (p) => (
  <Svg {...p}>
    <path d="M12 3v12" />
    <path d="M12.8 4.2l6 9H12.8z" fill={PAPER} />
    <path d="M11 6.5l-4.6 6.7H11z" fill={PAPER} />
    <path d="M3 15.2h18l-2.4 4a1.8 1.8 0 0 1-1.5.8H6.9a1.8 1.8 0 0 1-1.5-.8z" fill={RED} />
  </Svg>
);

export const IconHeli: React.FC<HudIconProps> = (p) => (
  <Svg {...p}>
    <path d="M3.5 5.5h13M10 5.5v3" />
    <path d="M3.8 12.6c0-2.4 2.3-4.1 5.6-4.1h2.8c3 0 4.7 1.8 4.7 4s-1.7 3.6-4.7 3.6H8.3c-2.7 0-4.5-1.2-4.5-3.5z" fill={RED} />
    <path d="M12.2 8.6c2.2.2 3.7 1.5 4.2 3.4h-4.2z" fill="#bfe7ee" strokeWidth={1.6} />
    <path d="M16.9 12h4.3M21.2 10v4M7 19.5h9.5M8.6 16.1v3.4M14.2 16.1v3.4" />
  </Svg>
);

export const IconCoin: React.FC<HudIconProps> = (p) => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="8.6" fill={GOLD} />
    <circle cx="12" cy="12" r="5.2" strokeWidth={1.6} />
    <path d="M10.6 9.4v5.2M10.6 9.4h3M10.6 11.9h2.4" strokeWidth={1.6} />
  </Svg>
);

export const IconBell: React.FC<HudIconProps> = (p) => (
  <Svg {...p}>
    <path d="M12 3.2v1.6" />
    <path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.6 2.1H4.4z" fill={GOLD} />
    <path d="M10 20.6a2 2 0 0 0 4 0" />
  </Svg>
);

export const IconCheck: React.FC<HudIconProps> = (p) => (
  <Svg {...p} strokeWidth={3}>
    <path d="M5 12.6l4.4 4.4L19 7.4" />
  </Svg>
);

export const IconFlag: React.FC<HudIconProps> = (p) => (
  <Svg {...p}>
    <path d="M6.5 4.5h11l-2.6 4 2.6 4h-11z" fill={RED} />
    <path d="M6.5 21V3.5" />
  </Svg>
);

export const IconCompass: React.FC<HudIconProps> = (p) => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="9" fill={PAPER} />
    <path d="M12 5.6l2.6 6.4H9.4z" fill={RED} strokeWidth={1.6} />
    <path d="M12 18.4L9.4 12h5.2z" fill={INK} strokeWidth={1.6} />
  </Svg>
);

export const IconDiamond: React.FC<HudIconProps> = (p) => (
  <Svg {...p}>
    <path d="M12 3l7 9-7 9-7-9z" fill={GOLD} />
  </Svg>
);

import type { StepKey } from "./demoModel";

/**
 * Decorative pictures for the six demo steps: one fixed 240×180 canvas, one
 * blue palette. Hidden from assistive technology; every fact is in the HTML.
 */
const BLUE = {
  light: "#dbeafe",
  mid: "#93c5fd",
  main: "#2563eb",
  dark: "#142b4f",
  teal: "#0d9488",
  white: "#ffffff",
};

function Node({
  x,
  y,
  label,
  fill = BLUE.white,
}: {
  x: number;
  y: number;
  label: string;
  fill?: string;
}) {
  return (
    <g>
      <rect
        x={x - 26}
        y={y - 16}
        width={52}
        height={32}
        rx={8}
        fill={fill}
        stroke={BLUE.main}
        strokeWidth={2}
      />
      <text
        x={x}
        y={y + 5}
        textAnchor="middle"
        fontSize={14}
        fontWeight={700}
        fill={BLUE.dark}
        fontFamily="system-ui, sans-serif"
      >
        {label}
      </text>
    </g>
  );
}

function Arrow({
  x1,
  y1,
  x2,
  y2,
  color = BLUE.main,
}: {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  color?: string;
}) {
  const a = Math.atan2(y2 - y1, x2 - x1);
  const h = 7;
  return (
    <g stroke={color} strokeWidth={2} strokeLinecap="round" fill="none">
      <line x1={x1} y1={y1} x2={x2} y2={y2} />
      <polyline
        points={`${x2 - h * Math.cos(a - 0.5)},${y2 - h * Math.sin(a - 0.5)} ${x2},${y2} ${x2 - h * Math.cos(a + 0.5)},${y2 - h * Math.sin(a + 0.5)}`}
      />
    </g>
  );
}

const pictures: Record<StepKey, () => React.JSX.Element> = {
  register: () => (
    <>
      <Node x={120} y={40} label="A" fill={BLUE.light} />
      <Node x={60} y={130} label="B" />
      <Node x={180} y={130} label="C" />
      <Arrow x1={108} y1={58} x2={72} y2={112} />
      <Arrow x1={88} y1={130} x2={152} y2={130} />
    </>
  ),
  commit: () => (
    <>
      <rect
        x={60}
        y={24}
        width={120}
        height={132}
        rx={10}
        fill={BLUE.white}
        stroke={BLUE.main}
        strokeWidth={2}
      />
      {["WHEN", "IF", "THEN"].map((w, i) => (
        <g key={w}>
          <rect
            x={74}
            y={42 + i * 36}
            width={40}
            height={18}
            rx={4}
            fill={BLUE.light}
          />
          <text
            x={94}
            y={55 + i * 36}
            textAnchor="middle"
            fontSize={10}
            fontWeight={700}
            fill={BLUE.main}
            fontFamily="system-ui, sans-serif"
          >
            {w}
          </text>
          <rect
            x={120}
            y={48 + i * 36}
            width={46}
            height={6}
            rx={3}
            fill={BLUE.mid}
          />
        </g>
      ))}
    </>
  ),
  escrow: () => (
    <>
      <rect
        x={70}
        y={70}
        width={100}
        height={80}
        rx={12}
        fill={BLUE.white}
        stroke={BLUE.main}
        strokeWidth={2}
      />
      <path
        d="M95 70 v-16 a25 25 0 0 1 50 0 v16"
        fill="none"
        stroke={BLUE.main}
        strokeWidth={6}
        strokeLinecap="round"
      />
      <circle cx={120} cy={104} r={9} fill={BLUE.main} />
      <rect x={117} y={108} width={6} height={18} rx={3} fill={BLUE.main} />
      <circle
        cx={42}
        cy={110}
        r={14}
        fill={BLUE.light}
        stroke={BLUE.main}
        strokeWidth={2}
      />
      <Arrow x1={58} y1={110} x2={68} y2={110} />
    </>
  ),
  event: () => (
    <>
      <Node x={60} y={60} label="A" fill={BLUE.light} />
      <path
        d="M120 30 l-14 34 h12 l-8 30 l26 -40 h-12 l10 -24 z"
        fill={BLUE.main}
      />
      <Node x={180} y={130} label="B" />
      <Arrow x1={80} y1={78} x2={156} y2={118} color={BLUE.dark} />
      <rect x={34} y={100} width={52} height={18} rx={9} fill={BLUE.main} />
      <text
        x={60}
        y={113}
        textAnchor="middle"
        fontSize={10}
        fontWeight={700}
        fill={BLUE.white}
        fontFamily="system-ui, sans-serif"
      >
        v2.0
      </text>
    </>
  ),
  migrate: () => (
    <>
      <circle cx={70} cy={50} r={8} fill={BLUE.main} />
      <circle cx={70} cy={130} r={8} fill={BLUE.main} />
      <circle cx={130} cy={90} r={8} fill={BLUE.mid} />
      <path
        d="M70 58 v64 M70 58 q0 32 52 32"
        fill="none"
        stroke={BLUE.main}
        strokeWidth={3}
      />
      <circle
        cx={180}
        cy={90}
        r={26}
        fill={BLUE.white}
        stroke={BLUE.teal}
        strokeWidth={3}
      />
      <polyline
        points="167,91 177,101 194,80"
        fill="none"
        stroke={BLUE.teal}
        strokeWidth={4}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </>
  ),
  settle: () => (
    <>
      <Node x={50} y={90} label="B" />
      <circle
        cx={120}
        cy={90}
        r={16}
        fill={BLUE.light}
        stroke={BLUE.main}
        strokeWidth={2}
      />
      <text
        x={120}
        y={95}
        textAnchor="middle"
        fontSize={14}
        fontWeight={700}
        fill={BLUE.main}
        fontFamily="system-ui, sans-serif"
      >
        $
      </text>
      <Node x={190} y={90} label="C" fill={BLUE.light} />
      <Arrow x1={78} y1={90} x2={102} y2={90} />
      <Arrow x1={138} y1={90} x2={162} y2={90} color={BLUE.teal} />
      <path
        d="M50 60 q70 -50 140 0"
        fill="none"
        stroke={BLUE.mid}
        strokeWidth={2}
        strokeDasharray="4 4"
      />
    </>
  ),
};

export function StepIllustration({ step }: { step: StepKey }) {
  const Picture = pictures[step];
  return (
    <svg
      viewBox="0 0 240 180"
      className="size-full"
      aria-hidden="true"
      focusable="false"
      preserveAspectRatio="xMidYMid meet"
    >
      <rect width={240} height={180} fill="#eff6ff" />
      <Picture />
    </svg>
  );
}

import { cn } from '@/lib/utils';

/**
 * Flat hospital scene for the sign-in screens: hills and a soft city skyline behind, a big sun,
 * the hospital (glass centre block, red-cross sign, two wings), trees and bushes in front.
 */
export function HospitalIllustration({ className }: { className?: string }) {
  const grid = (x0: number, y0: number, cols: number, rows: number, w: number, h: number, dx: number, dy: number, fill: string, key: string) =>
    Array.from({ length: cols * rows }, (_, i) => (
      <rect key={`${key}${i}`} x={x0 + (i % cols) * dx} y={y0 + Math.floor(i / cols) * dy} width={w} height={h} rx={1.5} fill={fill} />
    ));
  const cypress = (x: number, base: number, h: number, fill: string, key: string) => (
    <g key={key}>
      <path d={`M${x} ${base - h} C ${x + h * 0.32} ${base - h * 0.55}, ${x + h * 0.28} ${base - h * 0.08}, ${x} ${base} C ${x - h * 0.28} ${base - h * 0.08}, ${x - h * 0.32} ${base - h * 0.55}, ${x} ${base - h} Z`} fill={fill} />
      <line x1={x} y1={base - h * 0.55} x2={x} y2={base + 6} stroke="#1d5c50" strokeWidth={2} />
    </g>
  );
  const roundTree = (x: number, base: number, r: number, fill: string, key: string) => (
    <g key={key}>
      <rect x={x - 2.5} y={base - r} width={5} height={r + 4} fill="#6b5a45" />
      <circle cx={x} cy={base - r * 1.4} r={r} fill={fill} />
      <circle cx={x - r * 0.5} cy={base - r * 1.1} r={r * 0.7} fill={fill} />
    </g>
  );
  const cloud = (x: number, y: number, s: number, key: string) => (
    <g key={key} transform={`translate(${x} ${y}) scale(${s})`} fill="#fff">
      <ellipse cx={0} cy={12} rx={36} ry={12} />
      <circle cx={-12} cy={4} r={14} />
      <circle cx={10} cy={-2} r={18} />
    </g>
  );
  const bird = (x: number, y: number, s: number, key: string) => (
    <path key={key} d={`M${x} ${y} q${5 * s} ${-6 * s} ${10 * s} 0 q${5 * s} ${-6 * s} ${10 * s} 0`} fill="none" stroke="#1f4f4a" strokeWidth={2} strokeLinecap="round" />
  );

  return (
    <svg viewBox="0 0 720 360" className={cn('block h-auto w-full', className)} role="img" aria-label="Illustration of a hospital building" preserveAspectRatio="xMidYMax slice">
      {/* sky elements */}
      <circle cx={545} cy={150} r={92} fill="#fcd98a" />
      {cloud(170, 120, 1.1, 'c1')}
      {cloud(410, 60, 0.9, 'c2')}
      {cloud(600, 95, 1, 'c3')}
      {bird(268, 70, 1.2, 'b1')}
      {bird(300, 54, 1, 'b2')}
      {bird(232, 92, 0.9, 'b3')}

      {/* hills */}
      <ellipse cx={130} cy={345} rx={260} ry={120} fill="#c7e8e2" />
      <ellipse cx={640} cy={350} rx={260} ry={110} fill="#bfe4de" />

      {/* skyline behind */}
      <rect x={232} y={170} width={34} height={150} fill="#9fcac6" />
      <rect x={604} y={176} width={30} height={144} fill="#9fcac6" />
      <rect x={640} y={208} width={40} height={112} fill="#b2d6d2" />
      <rect x={196} y={214} width={30} height={106} fill="#b2d6d2" />
      {grid(238, 182, 2, 6, 8, 10, 13, 22, '#c6e3e0', 'sk1')}
      {grid(610, 188, 2, 6, 7, 10, 12, 22, '#c6e3e0', 'sk2')}

      {/* left wing */}
      <path d="M268 200 L360 186 L360 322 L268 322 Z" fill="#ffffff" />
      <path d="M262 196 L362 180 L362 190 L262 206 Z" fill="#3f8f95" />
      {grid(280, 214, 4, 4, 14, 14, 20, 26, '#4f8fb8', 'lw')}
      {/* right wing */}
      <rect x={500} y={226} width={96} height={96} fill="#ffffff" />
      <rect x={494} y={218} width={108} height={10} rx={2} fill="#3f8f95" />
      {grid(512, 240, 4, 3, 14, 14, 20, 26, '#4f8fb8', 'rw')}

      {/* centre glass block */}
      <rect x={360} y={168} width={140} height={154} fill="#e9f6f7" />
      <rect x={354} y={160} width={152} height={10} rx={2} fill="#2f7f86" />
      {grid(368, 178, 5, 5, 22, 18, 25.5, 22, '#7cc4cf', 'gl')}
      {/* red-cross sign on the roof */}
      <rect x={396} y={112} width={68} height={50} fill="#ffffff" />
      <rect x={390} y={104} width={80} height={10} rx={2} fill="#2f7f86" />
      <path d="M422 122h16v10h10v16h-10v10h-16v-10h-10v-16h10z" fill="#e5533d" />
      {/* entrance */}
      <rect x={394} y={286} width={72} height={8} rx={2} fill="#2f7f86" />
      <rect x={404} y={294} width={52} height={28} fill="#1f5f66" />
      <line x1={430} y1={294} x2={430} y2={322} stroke="#7cc4cf" strokeWidth={2} />

      {/* ground */}
      <rect x={0} y={320} width={720} height={40} fill="#a9dcc4" />
      <path d="M0 330 Q 180 318 360 330 T 720 330 L720 360 L0 360 Z" fill="#8fcfb3" />

      {/* trees */}
      {cypress(176, 330, 92, '#3d9a84', 't1')}
      {cypress(206, 332, 70, '#2e8a73', 't2')}
      {cypress(330, 334, 60, '#2e8a73', 't3')}
      {cypress(526, 334, 58, '#3d9a84', 't4')}
      {cypress(640, 330, 96, '#2e8a73', 't5')}
      {roundTree(250, 332, 18, '#4caa8f', 't6')}
      {roundTree(600, 332, 20, '#4caa8f', 't7')}

      {/* foreground bushes */}
      <ellipse cx={220} cy={358} rx={70} ry={26} fill="#2f7f6c" />
      <ellipse cx={330} cy={362} rx={60} ry={22} fill="#3c937d" />
      <ellipse cx={690} cy={350} rx={70} ry={40} fill="#1f6658" />
      <ellipse cx={610} cy={362} rx={60} ry={22} fill="#2f7f6c" />
    </svg>
  );
}

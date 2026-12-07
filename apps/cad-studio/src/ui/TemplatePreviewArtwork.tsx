// Clean isometric CAD engineering preview thumbnails for every template family in the Template Gallery Dialog.
import type { TemplatePreviewKind } from './templateGalleryCatalog';

function PreviewGrid() {
  return (
    <g opacity="0.22" stroke="currentColor" strokeWidth="0.7">
      <line x1="24" y1="108" x2="120" y2="60" />
      <line x1="60" y1="122" x2="156" y2="74" />
      <line x1="96" y1="136" x2="192" y2="88" />
      <line x1="120" y1="60" x2="216" y2="108" />
      <line x1="84" y1="74" x2="180" y2="122" />
      <line x1="48" y1="88" x2="144" y2="136" />
    </g>
  );
}

export function TemplatePreviewArtwork({ kind }: { kind: TemplatePreviewKind }) {
  return (
    <svg
      className="tpl-card-svg"
      viewBox="0 0 240 132"
      role="img"
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <linearGradient id="tpl-metal-top" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#cfd7e6" />
          <stop offset="100%" stopColor="#9aa8be" />
        </linearGradient>
        <linearGradient id="tpl-metal-left" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#7d8ba3" />
          <stop offset="100%" stopColor="#58647a" />
        </linearGradient>
        <linearGradient id="tpl-metal-right" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#97a5bd" />
          <stop offset="100%" stopColor="#69778f" />
        </linearGradient>
        <linearGradient id="tpl-accent-fill" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#f2c464" />
          <stop offset="100%" stopColor="#c9922c" />
        </linearGradient>
        <linearGradient id="tpl-blue-fill" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#7db4e8" />
          <stop offset="100%" stopColor="#467cb2" />
        </linearGradient>
        <linearGradient id="tpl-teal-fill" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#69c9b4" />
          <stop offset="100%" stopColor="#3b8d7d" />
        </linearGradient>
      </defs>

      <PreviewGrid />

      {kind === 'empty' && (
        <g>
          <polygon points="120,38 184,70 120,102 56,70" fill="none" stroke="currentColor" strokeDasharray="4 3" strokeOpacity="0.45" strokeWidth="1.2" />
          <line x1="120" y1="74" x2="154" y2="57" stroke="#ef6461" strokeWidth="2" strokeLinecap="round" />
          <line x1="120" y1="74" x2="86" y2="57" stroke="#53c28b" strokeWidth="2" strokeLinecap="round" />
          <line x1="120" y1="74" x2="120" y2="34" stroke="#68a6f4" strokeWidth="2" strokeLinecap="round" />
          <circle cx="120" cy="74" r="3.2" fill="#f2c464" />
          <text x="158" y="57" fontSize="9" fill="#ef6461" fontFamily="monospace">X</text>
          <text x="76" y="57" fontSize="9" fill="#53c28b" fontFamily="monospace">Y</text>
          <text x="124" y="34" fontSize="9" fill="#68a6f4" fontFamily="monospace">Z</text>
        </g>
      )}

      {kind === 'plate-hole' && (
        <g stroke="#222a38" strokeWidth="1" strokeLinejoin="round">
          <polygon points="62,64 126,34 182,62 118,92" fill="url(#tpl-metal-top)" />
          <polygon points="62,64 118,92 118,104 62,76" fill="url(#tpl-metal-left)" />
          <polygon points="118,92 182,62 182,74 118,104" fill="url(#tpl-metal-right)" />
          <ellipse cx="122" cy="63" rx="14" ry="8" fill="#1e2430" />
          <path d="M108,63 A14,8 0 0,0 136,63 A14,8 0 0,0 108,63" fill="none" stroke="#f2c464" strokeWidth="1.2" />
        </g>
      )}

      {kind === 'flange-hub' && (
        <g stroke="#1c2330" strokeWidth="1" strokeLinejoin="round">
          {/* Base flange cylinder */}
          <path d="M64,74 L64,88 A56,26 0 0,0 176,88 L176,74 Z" fill="url(#tpl-metal-left)" />
          <ellipse cx="120" cy="74" rx="56" ry="26" fill="url(#tpl-metal-top)" />
          {/* 4 bolt circle holes */}
          <ellipse cx="84" cy="74" rx="5.5" ry="3" fill="#1b202b" />
          <ellipse cx="156" cy="74" rx="5.5" ry="3" fill="#1b202b" />
          <ellipse cx="120" cy="57" rx="5.5" ry="3" fill="#1b202b" />
          <ellipse cx="120" cy="91" rx="5.5" ry="3" fill="#1b202b" />
          {/* Stepped central hub */}
          <path d="M92,46 L92,72 A28,13 0 0,0 148,72 L148,46 Z" fill="url(#tpl-metal-right)" />
          <ellipse cx="120" cy="46" rx="28" ry="13" fill="url(#tpl-metal-top)" />
          {/* Bearing bore */}
          <ellipse cx="120" cy="46" rx="14" ry="6.5" fill="#181d27" stroke="#f2c464" strokeWidth="1.3" />
        </g>
      )}

      {kind === 'bulkhead' && (
        <g stroke="#1d2432" strokeWidth="1" strokeLinejoin="round">
          {/* Outer bulkhead frame */}
          <polygon points="56,64 120,30 184,62 120,96" fill="url(#tpl-metal-top)" />
          <polygon points="56,64 120,96 120,108 56,76" fill="url(#tpl-metal-left)" />
          <polygon points="120,96 184,62 184,74 120,108" fill="url(#tpl-metal-right)" />
          {/* Recessed pockets with cross ribs */}
          <polygon points="72,64 114,42 138,54 96,76" fill="#2a3345" />
          <polygon points="104,80 146,58 168,69 126,91" fill="#2a3345" />
          <line x1="94" y1="53" x2="117" y2="65" stroke="#c7d1e2" strokeWidth="3.2" />
          <line x1="124" y1="69" x2="147" y2="80" stroke="#c7d1e2" strokeWidth="3.2" />
          <ellipse cx="70" cy="64" rx="3.2" ry="1.8" fill="#f2c464" />
          <ellipse cx="170" cy="62" rx="3.2" ry="1.8" fill="#f2c464" />
        </g>
      )}

      {kind === 'heatsink' && (
        <g stroke="#1d2432" strokeWidth="0.9" strokeLinejoin="round">
          {/* Spreader base */}
          <polygon points="52,78 124,42 188,74 116,110" fill="url(#tpl-metal-top)" />
          <polygon points="52,78 116,110 116,118 52,86" fill="url(#tpl-metal-left)" />
          <polygon points="116,110 188,74 188,82 116,118" fill="url(#tpl-metal-right)" />
          {/* 7 cooling fins */}
          {[0, 1, 2, 3, 4, 5, 6].map(i => {
            const dx = i * 9.5;
            const dy = i * 4.6;
            const x1 = 62 + dx;
            const y1 = 76 + dy;
            const x2 = 122 + dx;
            const y2 = 46 + dy;
            return (
              <g key={i}>
                <polygon
                  points={`${x1},${y1} ${x2},${y2} ${x2},${y2 - 28} ${x1},${y1 - 28}`}
                  fill="url(#tpl-metal-right)"
                />
                <polygon
                  points={`${x1},${y1 - 28} ${x2},${y2 - 28} ${x2 + 3.5},${y2 - 26.2} ${x1 + 3.5},${y1 - 26.2}`}
                  fill="url(#tpl-accent-fill)"
                />
              </g>
            );
          })}
        </g>
      )}

      {kind === 'manifold' && (
        <g stroke="#1b2230" strokeWidth="1" strokeLinejoin="round">
          {/* 4-bolt base flange */}
          <polygon points="54,84 96,64 134,83 92,103" fill="url(#tpl-metal-top)" />
          <polygon points="54,84 92,103 92,110 54,91" fill="url(#tpl-metal-left)" />
          <polygon points="92,103 134,83 134,90 92,110" fill="url(#tpl-metal-right)" />
          {/* Smooth dual-90 swept curved pipe */}
          <path
            d="M94,82 L94,50 Q94,34 112,34 L154,34 Q172,34 172,50 L172,66"
            fill="none"
            stroke="#5a6880"
            strokeWidth="18"
            strokeLinecap="round"
          />
          <path
            d="M94,82 L94,50 Q94,34 112,34 L154,34 Q172,34 172,50 L172,66"
            fill="none"
            stroke="url(#tpl-metal-top)"
            strokeWidth="13"
            strokeLinecap="round"
          />
          <ellipse cx="172" cy="68" rx="9" ry="5" fill="#1b2230" stroke="#f2c464" strokeWidth="1.4" />
        </g>
      )}

      {kind === 'robot-arm' && (
        <g stroke="#1a212e" strokeWidth="1" strokeLinejoin="round">
          {/* Pedestal */}
          <ellipse cx="78" cy="100" rx="22" ry="10" fill="url(#tpl-metal-left)" />
          <rect x="66" y="80" width="24" height="20" rx="3" fill="url(#tpl-metal-right)" />
          {/* Shoulder joint */}
          <circle cx="78" cy="76" r="10" fill="url(#tpl-blue-fill)" />
          {/* Upper arm */}
          <path d="M78,76 L112,34" stroke="#cfd8e8" strokeWidth="13" strokeLinecap="round" />
          <path d="M78,76 L112,34" stroke="#47556b" strokeWidth="1" strokeDasharray="2 3" />
          {/* Elbow joint */}
          <circle cx="112" cy="34" r="9" fill="url(#tpl-blue-fill)" />
          {/* Forearm */}
          <path d="M112,34 L164,52" stroke="#b9c6db" strokeWidth="10" strokeLinecap="round" />
          {/* Coaxial 3-axis wrist */}
          <circle cx="164" cy="52" r="7" fill="url(#tpl-accent-fill)" />
          <path d="M164,52 L182,66" stroke="#8e9db5" strokeWidth="7" strokeLinecap="round" />
          {/* Tool flange */}
          <circle cx="185" cy="69" r="5" fill="#f2c464" />
        </g>
      )}

      {kind === 'piping-skid' && (
        <g stroke="#1a212e" strokeWidth="0.9" strokeLinejoin="round">
          {/* Steel skid frame */}
          <polygon points="40,94 126,56 202,90 116,124" fill="none" stroke="#6f809b" strokeWidth="3.5" />
          {/* Horizontal HX pressure vessel */}
          <rect x="74" y="42" width="70" height="22" rx="11" fill="url(#tpl-metal-top)" />
          <ellipse cx="144" cy="53" rx="6" ry="11" fill="url(#tpl-blue-fill)" />
          {/* Pump unit */}
          <rect x="64" y="76" width="26" height="18" rx="3" fill="url(#tpl-teal-fill)" />
          {/* Smooth 90-degree NURBS pipe run */}
          <path
            d="M90,82 L120,82 Q130,82 130,72 L130,64 M102,42 L102,28 Q102,22 110,22 L166,22 Q174,22 174,30 L174,84"
            fill="none"
            stroke="#f2c464"
            strokeWidth="4.5"
            strokeLinecap="round"
          />
          <circle cx="174" cy="86" r="4" fill="#ef6461" />
        </g>
      )}

      {kind === 'fairing' && (
        <g stroke="#1b2230" strokeWidth="1" strokeLinejoin="round">
          {/* Multi-station lofted aerospace nose dome */}
          <path d="M62,92 C66,42 98,20 120,20 C142,20 174,42 178,92 Z" fill="url(#tpl-metal-right)" />
          <path d="M120,20 C138,22 162,46 168,92 L120,104 Z" fill="url(#tpl-metal-top)" opacity="0.65" />
          {/* Loft station rings */}
          <ellipse cx="120" cy="92" rx="58" ry="14" fill="none" stroke="#f2c464" strokeWidth="1.5" />
          <ellipse cx="120" cy="68" rx="46" ry="10" fill="none" stroke="#dce4f2" strokeDasharray="3 2" strokeWidth="1" />
          <ellipse cx="120" cy="44" rx="28" ry="6" fill="none" stroke="#dce4f2" strokeDasharray="3 2" strokeWidth="1" />
        </g>
      )}

      {kind === 'mold' && (
        <g stroke="#1b2230" strokeWidth="1" strokeLinejoin="round">
          {/* Core B-side */}
          <polygon points="56,82 120,54 184,82 120,110" fill="url(#tpl-metal-right)" />
          <polygon points="56,82 120,110 120,120 56,92" fill="url(#tpl-metal-left)" />
          <polygon points="120,110 184,82 184,92 120,120" fill="#5e6b82" />
          {/* Parting line */}
          <line x1="48" y1="70" x2="192" y2="70" stroke="#f2c464" strokeDasharray="4 3" strokeWidth="1.2" />
          {/* Cavity A-side lifted */}
          <polygon points="62,48 120,22 178,48 120,74" fill="url(#tpl-blue-fill)" />
          <polygon points="62,48 120,74 120,82 62,56" fill="#3a6591" />
          <polygon points="120,74 178,48 178,56 120,82" fill="#4f83b8" />
          {/* Side slider */}
          <rect x="174" y="64" width="18" height="14" rx="2" fill="url(#tpl-accent-fill)" />
        </g>
      )}

      {kind === 'diffuser' && (
        <g stroke="#1b2230" strokeWidth="0.8" strokeLinejoin="round">
          {/* 5x5 isometric QRD skyline bars */}
          {[
            [0, 0, 12], [1, 0, 26], [2, 0, 18], [3, 0, 34], [4, 0, 14],
            [0, 1, 22], [1, 1, 38], [2, 1, 28], [3, 1, 16], [4, 1, 30],
            [0, 2, 16], [1, 2, 30], [2, 2, 42], [3, 2, 24], [4, 2, 20],
            [0, 3, 28], [1, 3, 18], [2, 3, 32], [3, 3, 36], [4, 3, 12],
          ].map(([gx, gy, h], idx) => {
            const cx = 120 + (gx - gy) * 13;
            const cy = 66 + (gx + gy) * 6.5;
            return (
              <g key={idx}>
                <polygon points={`${cx},${cy - h} ${cx + 11},${cy - h + 5.5} ${cx},${cy - h + 11} ${cx - 11},${cy - h + 5.5}`} fill={h > 30 ? 'url(#tpl-accent-fill)' : 'url(#tpl-metal-top)'} />
                <polygon points={`${cx - 11},${cy - h + 5.5} ${cx},${cy - h + 11} ${cx},${cy + 11} ${cx - 11},${cy + 5.5}`} fill="url(#tpl-metal-left)" />
                <polygon points={`${cx},${cy - h + 11} ${cx + 11},${cy - h + 5.5} ${cx + 11},${cy + 5.5} ${cx},${cy + 11}`} fill="url(#tpl-metal-right)" />
              </g>
            );
          })}
        </g>
      )}

      {kind === 'shaft-bearing' && (
        <g stroke="#1b2230" strokeWidth="1" strokeLinejoin="round">
          {/* Stepped coaxial shaft */}
          <rect x="40" y="59" width="160" height="14" rx="4" fill="url(#tpl-metal-top)" />
          <rect x="70" y="53" width="100" height="26" rx="4" fill="url(#tpl-metal-right)" />
          {/* Dual 6204 bearings */}
          <rect x="76" y="40" width="20" height="52" rx="4" fill="url(#tpl-blue-fill)" />
          <rect x="144" y="40" width="20" height="52" rx="4" fill="url(#tpl-blue-fill)" />
          {/* Snap ring */}
          <rect x="167" y="49" width="5" height="34" rx="1.5" fill="url(#tpl-accent-fill)" />
          {/* Centerline */}
          <line x1="28" y1="66" x2="212" y2="66" stroke="#f2c464" strokeDasharray="5 3" strokeWidth="1" opacity="0.8" />
        </g>
      )}

      {(kind === 'robot-2r' || kind === 'robot-6r') && (
        <g stroke="#1b2230" strokeWidth="1" strokeLinecap="round" strokeLinejoin="round">
          <ellipse cx="70" cy="96" rx="18" ry="8" fill="url(#tpl-metal-left)" />
          <path d="M70,92 L116,44 L174,64" fill="none" stroke="url(#tpl-metal-top)" strokeWidth="11" />
          <circle cx="70" cy="92" r="8" fill="url(#tpl-teal-fill)" />
          <circle cx="116" cy="44" r="8" fill="url(#tpl-teal-fill)" />
          <circle cx="174" cy="64" r="6" fill="url(#tpl-accent-fill)" />
        </g>
      )}

      {kind === 'robot-scara' && (
        <g stroke="#1b2230" strokeWidth="1" strokeLinecap="round" strokeLinejoin="round">
          <rect x="60" y="44" width="20" height="58" rx="4" fill="url(#tpl-metal-right)" />
          <path d="M70,48 L128,48 L168,66" fill="none" stroke="url(#tpl-metal-top)" strokeWidth="12" />
          <circle cx="70" cy="48" r="7" fill="url(#tpl-blue-fill)" />
          <circle cx="128" cy="48" r="7" fill="url(#tpl-blue-fill)" />
          {/* Sliding Z quill */}
          <rect x="163" y="46" width="10" height="48" rx="3" fill="url(#tpl-accent-fill)" />
        </g>
      )}

      {kind === 'robot-gantry' && (
        <g stroke="#1b2230" strokeWidth="1" strokeLinejoin="round">
          <rect x="52" y="34" width="8" height="68" fill="url(#tpl-metal-left)" />
          <rect x="180" y="34" width="8" height="68" fill="url(#tpl-metal-left)" />
          <rect x="48" y="36" width="144" height="10" rx="2" fill="url(#tpl-metal-top)" />
          <rect x="108" y="32" width="22" height="18" rx="3" fill="url(#tpl-blue-fill)" />
          <rect x="115" y="50" width="8" height="36" rx="2" fill="url(#tpl-accent-fill)" />
        </g>
      )}

      {kind === 'robot-pantilt' && (
        <g stroke="#1b2230" strokeWidth="1" strokeLinejoin="round">
          <ellipse cx="120" cy="100" rx="24" ry="9" fill="url(#tpl-metal-left)" />
          <path d="M100,96 L100,56 L140,56 L140,96" fill="none" stroke="#9aa8be" strokeWidth="7" strokeLinejoin="round" />
          <rect x="98" y="40" width="46" height="28" rx="5" fill="url(#tpl-blue-fill)" />
          <circle cx="132" cy="54" r="9" fill="#181f2c" stroke="#f2c464" strokeWidth="2" />
        </g>
      )}

      {kind === 'robot-gripper' && (
        <g stroke="#1b2230" strokeWidth="1" strokeLinejoin="round">
          <rect x="92" y="24" width="56" height="28" rx="5" fill="url(#tpl-metal-right)" />
          <circle cx="108" cy="50" r="10" fill="url(#tpl-accent-fill)" />
          <circle cx="132" cy="50" r="10" fill="url(#tpl-accent-fill)" />
          <path d="M102,58 L84,82 L94,104" fill="none" stroke="url(#tpl-metal-top)" strokeWidth="8" strokeLinecap="round" />
          <path d="M138,58 L156,82 L146,104" fill="none" stroke="url(#tpl-metal-top)" strokeWidth="8" strokeLinecap="round" />
        </g>
      )}

      {kind === 'robot-fourbar' && (
        <g stroke="#1b2230" strokeWidth="1" strokeLinecap="round" strokeLinejoin="round">
          <line x1="68" y1="94" x2="172" y2="94" stroke="#6d7c96" strokeWidth="4" strokeDasharray="5 3" />
          <path d="M68,94 L94,40 L160,48 L172,94" fill="none" stroke="url(#tpl-metal-top)" strokeWidth="8" />
          <circle cx="68" cy="94" r="6.5" fill="url(#tpl-accent-fill)" />
          <circle cx="94" cy="40" r="6.5" fill="url(#tpl-teal-fill)" />
          <circle cx="160" cy="48" r="6.5" fill="url(#tpl-teal-fill)" />
          <circle cx="172" cy="94" r="6.5" fill="url(#tpl-accent-fill)" />
        </g>
      )}

      {kind === 'robot-gear' && (
        <g stroke="#1b2230" strokeWidth="1">
          <circle cx="96" cy="66" r="22" fill="url(#tpl-accent-fill)" strokeDasharray="6 3" strokeWidth="3" />
          <circle cx="96" cy="66" r="8" fill="#1e2532" />
          <circle cx="146" cy="66" r="28" fill="url(#tpl-blue-fill)" strokeDasharray="6 3" strokeWidth="3" />
          <circle cx="146" cy="66" r="10" fill="#1e2532" />
        </g>
      )}

      {kind === 'saved' && (
        <g stroke="#1b2230" strokeWidth="1" strokeLinejoin="round">
          <polygon points="120,34 164,56 120,78 76,56" fill="url(#tpl-metal-top)" />
          <polygon points="76,56 120,78 120,104 76,82" fill="url(#tpl-metal-left)" />
          <polygon points="120,78 164,56 164,82 120,104" fill="url(#tpl-metal-right)" />
          <polygon points="148,26 164,26 164,48 156,42 148,48" fill="url(#tpl-accent-fill)" />
        </g>
      )}
    </svg>
  );
}

// A drawing of each ad format: a browser window with the page of a video site — menu, player, thumbnails — and
// the ad outlined in the brand's red where it really sits. One hand for all nine: hairlines, flat greys, one
// accent. Decorative; the small loops are CSS (landing.css, .fx-*).
import type { FormatKey } from "@/server/domain/landing";

const Win = ({ x = 0, y = 0, w = 320, h = 180 }: { x?: number; y?: number; w?: number; h?: number }) => (
  <>
    <rect x={x + 0.5} y={y + 0.5} width={w - 1} height={h - 1} rx="9.5" className="pg" />
    <path d={`M${x + 0.5} ${y + 22.5}h${w - 1}`} className="ln" />
    {[14, 25, 36].map((cx) => <circle key={cx} cx={x + cx} cy={y + 11.5} r="3" className="dt" />)}
  </>
);
const Menu = ({ y = 32, hot = -1 }: { y?: number; hot?: number }) => (
  <>{[24, 62, 100, 138].map((x, k) => <rect key={x} x={x} y={y} width={k === hot ? 40 : 30} height="7" rx="3.5" className={k === hot ? "ad" : "bl"} />)}</>
);
const Player = ({ x = 24, y = 48, w = 176, h = 84 }: { x?: number; y?: number; w?: number; h?: number }) => (
  <><rect x={x} y={y} width={w} height={h} rx="6" className="bl" /><path d={`M${x + w / 2 - 7} ${y + h / 2 - 10}v20l16-10z`} className="pl" /></>
);
const Side = ({ y = 48 }: { y?: number }) => <>{[0, 30, 60].map((d) => <rect key={d} x="210" y={y + d} width="86" height="24" rx="5" className="bl" />)}</>;
const Thumbs = ({ y = 142, h = 24 }: { y?: number; h?: number }) => <>{[24, 70, 116, 162].map((x) => <rect key={x} x={x} y={y} width="38" height={h} rx="5" className="bl" />)}</>;
const Tag = ({ x, y, children = "AD" }: { x: number; y: number; children?: string }) => <text x={x} y={y} className="tx">{children}</text>;

const ART: Record<FormatKey, React.ReactNode> = {
  popunder: (
    <>
      <g className="back"><rect x="84.5" y="34.5" width="227" height="137" rx="9.5" className="ad" /><path d="M84.5 56.5h227" className="adln" /><Tag x={262} y={49}>YOUR PAGE</Tag></g>
      <g className="front">
        <Win x={8} y={8} w={228} h={138} />
        <rect x="22" y="40" width="30" height="7" rx="3.5" className="bl" /><rect x="58" y="40" width="30" height="7" rx="3.5" className="bl" />
        <Player x={22} y={54} w={128} h={62} />
        {[158, 158, 158].map((x, k) => <rect key={k} x={x} y={54 + k * 22} width="64" height="18" rx="4" className="bl" />)}
        {[22, 56, 90, 124].map((x) => <rect key={x} x={x} y="124" width="28" height="14" rx="4" className="bl" />)}
      </g>
    </>
  ),
  banner: (<><Win /><Menu /><Player h={76} /><Side /><rect x="24" y="131" width="176" height="17" rx="4" className="ad" /><Tag x={104} y={143} /><Thumbs y={154} h={16} /></>),
  native: (
    <>
      <Win /><Menu />
      {[0, 1, 2, 3, 4, 5].map((k) => { const x = 24 + (k % 3) * 94, y = 48 + Math.floor(k / 3) * 62, hot = k === 4; return (
        <g key={k}><rect x={x} y={y} width="84" height="40" rx="5" className={hot ? "ad" : "bl"} /><rect x={x} y={y + 45} width={hot ? 58 : 66} height="5" rx="2.5" className={hot ? "adf" : "bl"} />{hot && <Tag x={x + 6} y={y + 12} />}</g>
      ); })}
    </>
  ),
  video: (
    <>
      <Win /><Menu /><Player w={272} h={104} />
      <rect x="34" y="58" width="92" height="20" rx="5" className="ad" /><Tag x={41} y={71}>AD · 0:05</Tag>
      <rect x="236" y="118" width="50" height="16" rx="4" className="ol" /><text x="246" y="129" className="tg">SKIP</text>
      <rect x="34" y="142" width="252" height="3" rx="1.5" className="tr" /><rect x="34" y="142" width="252" height="3" rx="1.5" className="prog" />
      {[34, 150, 250].map((x) => <circle key={x} cx={x} cy="143.5" r="3" className="cue" />)}
    </>
  ),
  slider: (<><Win /><Menu /><Player /><Side /><Thumbs /><g className="float"><rect x="196" y="96" width="110" height="70" rx="8" className="ad sh" /><path d="M245 121v20l16-10z" className="adp" /><Tag x={204} y={109} /></g></>),
  links: (<><Win /><Menu hot={2} /><Player /><Side /><rect x="24" y="140" width="112" height="8" rx="4" className="ad" /><rect x="24" y="154" width="150" height="5" rx="2.5" className="bl" /><rect x="24" y="164" width="96" height="5" rx="2.5" className="bl" /></>),
  bars: (
    <>
      <Win /><g className="bar"><rect x="1" y="23" width="318" height="15" className="ad flat" /><Tag x={148} y={34} /></g>
      <Menu y={46} /><Player y={60} h={66} /><Side y={60} /><Thumbs y={132} h={18} />
      <rect x="1" y="160" width="318" height="19" className="ad flat" /><rect x="120" y="167" width="80" height="5" rx="2.5" className="adf" />
    </>
  ),
  push: (
    <>
      <Win /><Menu /><Player /><Side /><Thumbs />
      <g className="toast"><rect x="190" y="30" width="120" height="44" rx="8" className="ad sh" /><rect x="198" y="38" width="16" height="16" rx="4" className="adf" /><rect x="220" y="40" width="62" height="5" rx="2.5" className="adf" /><rect x="220" y="50" width="78" height="4" rx="2" className="adl" /><rect x="220" y="59" width="50" height="4" rx="2" className="adl" /></g>
    </>
  ),
  other: (<><Win /><Menu /><rect x="24.5" y="48.5" width="271" height="118" rx="8" className="dash" /><path d="M160 96v24M148 108h24" className="plus" /></>),
};

export function FormatArt({ kind }: { kind: FormatKey }) {
  return <svg className={`lp-art fx-${kind}`} viewBox="0 0 320 180" role="img" aria-label={`Where the ${kind} ad sits on the page`} preserveAspectRatio="xMidYMid meet">{ART[kind]}</svg>;
}

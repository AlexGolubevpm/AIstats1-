// A tiny looping picture of each ad format: a page with a menu, a player and thumbnails, and the ad lit up
// where it really sits. Pure CSS (landing.css, .fx-*); decorative.
import type { FormatKey } from "@/server/domain/landing";

export function FormatArt({ kind }: { kind: FormatKey }) {
  return (
    <div className={`lp-art fx-${kind}`} aria-hidden>
      <div className="pg">
        <div className="mn"><i /><i /><i /><i /></div>
        <div className="pl" />
        <div className="th"><i /><i /><i /><i /><i /></div>
      </div>
      <div className="ad" />
    </div>
  );
}

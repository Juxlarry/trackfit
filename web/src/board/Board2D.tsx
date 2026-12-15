import type { CSSProperties } from "react";
import { GHOST_COLOR, MARKER_COLOR, MAX_H, type Board } from "./model";

/**
 * The flat version of the board: same bars, colours and click-for-detail, as a grid.
 * Used without WebGL, with "reduce motion" on, or when the user picks it.
 */
export function Board2D({ board, selected, onSelect, onRow }: {
  board: Board; selected: string | null; onSelect: (key: string) => void; onRow: (monday: string) => void;
}) {
  const at = new Map(board.bars.filter((b) => !b.key.startsWith("cmp:")).map((b) => [`${b.x}:${b.z}`, b]));
  const ghostAt = new Map(board.bars.filter((b) => b.key.startsWith("cmp:")).map((b) => [`${b.x}:${b.z}`, b]));
  const rowLabel = new Map(board.rowLabels.map((r) => [r.z, r]));
  return (
    <div className="b2" style={{ "--cols": board.cols } as CSSProperties} role="grid" aria-label="Progress board">
      <div role="row" className="b2-row">
        <span />
        {board.colLabels.map((c, i) => <span key={i} role="columnheader" className="b2-col">{c}</span>)}
      </div>
      {Array.from({ length: board.rows }, (_, z) => {
        const label = rowLabel.get(z);
        return (
          <div role="row" className="b2-row" key={z}>
            <span role="rowheader" className="b2-rh">
              {label?.monday ? <button type="button" className="linkbtn" onClick={() => onRow(label.monday!)}>{label.text}</button> : label?.text ?? ""}
            </span>
            {Array.from({ length: board.cols }, (_, x) => {
              const b = at.get(`${x}:${z}`);
              const cmp = ghostAt.get(`${x}:${z}`);
              if (!b && !cmp) return <span key={x} role="gridcell" className="b2-cell empty" />;
              const total = b ? b.segs.reduce((a, s) => a + s.h, 0) : 0;
              return (
                <button
                  key={x} type="button" role="gridcell" aria-selected={b?.key === selected}
                  className={`b2-cell${b?.key === selected ? " on" : ""}${b?.dim ? " dim" : ""}${b?.ghost?.kind === "paused" ? " paused" : ""}`}
                  aria-label={b ? `${b.title}. ${b.lines.join(". ")}` : cmp!.title}
                  onClick={() => b && onSelect(b.key)}
                >
                  {cmp?.ghost && <i className="b2-cmp" style={{ height: `${(cmp.ghost.h / MAX_H) * 100}%`, background: GHOST_COLOR.compare }} />}
                  {b?.ghost && !b.segs.length && <i className="b2-ghost" style={{ height: `${Math.max(10, (b.ghost.h / MAX_H) * 100)}%`, borderColor: GHOST_COLOR[b.ghost.kind] }} />}
                  <span className="b2-stack" style={{ height: `${Math.min(100, (total / MAX_H) * 100)}%` }}>
                    {b?.segs.map((s, i) => <i key={i} style={{ flex: s.h, background: s.color }} />)}
                  </span>
                  {b && b.markers.length > 0 && (
                    <span className="b2-marks">{b.markers.map((m) => <i key={m} style={{ background: MARKER_COLOR[m] }} />)}</span>
                  )}
                </button>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}

import React, { useMemo, useState } from "react";
import { Scissors, X } from "lucide-react";

interface Props {
  pageCount: number;
  selectedPages: Set<number>;
  activePage: number;
  onExtract: (pageIndices: number[]) => void;
  onClose: () => void;
}

export function parsePageRange(input: string, maxPages: number): number[] {
  const result: number[] = [];
  const seen = new Set<number>();
  const parts = input
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);

  for (const part of parts) {
    const match = part.match(/^(\d+)\s*-\s*(\d+)$/);
    if (match) {
      let start = Number(match[1]);
      let end = Number(match[2]);
      const step = start <= end ? 1 : -1;
      for (let p = start; step > 0 ? p <= end : p >= end; p += step) {
        if (p >= 1 && p <= maxPages && !seen.has(p - 1)) {
          seen.add(p - 1);
          result.push(p - 1);
        }
      }
    } else if (/^\d+$/.test(part)) {
      const p = Number(part);
      if (p >= 1 && p <= maxPages && !seen.has(p - 1)) {
        seen.add(p - 1);
        result.push(p - 1);
      }
    }
  }
  return result;
}

export const ExtractModal: React.FC<Props> = ({
  pageCount,
  selectedPages,
  activePage,
  onExtract,
  onClose,
}) => {
  const defaultRange = useMemo(() => {
    const sorted = Array.from(selectedPages).sort((a, b) => a - b);
    if (sorted.length === 0) return String(activePage + 1);
    return sorted.map((p) => p + 1).join(", ");
  }, [selectedPages, activePage]);

  const [rangeText, setRangeText] = useState(defaultRange);
  const parsed = useMemo(() => parsePageRange(rangeText, pageCount), [rangeText, pageCount]);

  const setPreset = (kind: "current" | "odd" | "even" | "first-half" | "second-half") => {
    if (kind === "current") {
      setRangeText(String(activePage + 1));
    } else if (kind === "odd") {
      const list = [];
      for (let i = 1; i <= pageCount; i += 2) list.push(i);
      setRangeText(list.join(", "));
    } else if (kind === "even") {
      const list = [];
      for (let i = 2; i <= pageCount; i += 2) list.push(i);
      setRangeText(list.join(", "));
    } else if (kind === "first-half") {
      const mid = Math.max(1, Math.ceil(pageCount / 2));
      setRangeText(`1-${mid}`);
    } else {
      const mid = Math.min(pageCount, Math.ceil(pageCount / 2) + 1);
      setRangeText(`${mid}-${pageCount}`);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" style={{ maxWidth: 440 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 600 }}>
            <Scissors size={16} color="#60a5fa" /> Extract Custom Pages
          </div>
          <button className="tab-close" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="modal-body">
          <label style={{ display: "block", fontSize: 12, color: "var(--text-muted)", marginBottom: 6 }}>
            Enter pages or ranges (1 to {pageCount}) — e.g. <code>1-3, 5, 8-12</code> or reverse <code>5-1</code>:
          </label>
          <input
            className="modal-input"
            value={rangeText}
            onChange={(e) => setRangeText(e.target.value)}
            placeholder="e.g. 1-3, 5, 10-15"
            autoFocus
            onKeyDown={(e) => {
              if (e.key === "Enter" && parsed.length > 0) {
                onExtract(parsed);
                onClose();
              } else if (e.key === "Escape") {
                onClose();
              }
            }}
          />

          <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 10 }}>
            <button className="btn sm" onClick={() => setPreset("current")}>
              Current (p.{activePage + 1})
            </button>
            <button className="btn sm" onClick={() => setPreset("odd")}>
              Odd Pages
            </button>
            <button className="btn sm" onClick={() => setPreset("even")}>
              Even Pages
            </button>
            <button className="btn sm" onClick={() => setPreset("first-half")}>
              First Half
            </button>
            <button className="btn sm" onClick={() => setPreset("second-half")}>
              Second Half
            </button>
          </div>

          <div style={{ marginTop: 12, fontSize: 12, color: parsed.length > 0 ? "#34d399" : "#f87171" }}>
            {parsed.length > 0
              ? `Ready to extract ${parsed.length} page(s): ${parsed
                  .slice(0, 12)
                  .map((p) => p + 1)
                  .join(", ")}${parsed.length > 12 ? " ..." : ""}`
              : "Enter at least one valid page number."}
          </div>

          <div className="modal-footer">
            <button className="btn" onClick={onClose}>
              Cancel
            </button>
            <button
              className="btn primary"
              disabled={parsed.length === 0}
              onClick={() => {
                onExtract(parsed);
                onClose();
              }}
            >
              <Scissors size={14} /> Extract {parsed.length} Page(s)
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

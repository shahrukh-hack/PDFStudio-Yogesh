import React, { useState } from "react";
import { ScanText, Sparkles, X } from "lucide-react";
import { runOcr } from "../api";
import { DocInfo } from "../types";

interface Props {
  doc: DocInfo;
  activePage: number;
  onDocUpdated: (info: DocInfo, msg: string) => void;
  onError: (msg: string) => void;
  onClose: () => void;
}

export const OcrModal: React.FC<Props> = ({
  doc,
  activePage,
  onDocUpdated,
  onError,
  onClose,
}) => {
  const [running, setRunning] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string>("");

  const startOcr = async (allPages: boolean) => {
    setRunning(true);
    setStatusMsg(
      allPages
        ? `Running offline RapidOCR on all ${doc.page_count} page(s)...`
        : `Running offline RapidOCR on Page ${activePage + 1}...`
    );
    try {
      const updated = await runOcr(doc.doc_id, allPages ? null : [activePage], 180);
      const lines = updated.ocr_stats?.lines_detected ?? 0;
      const pages = updated.ocr_stats?.pages_processed ?? 1;
      onDocUpdated(
        updated,
        `OCR complete: ${lines} text line(s) recognized across ${pages} page(s) — now searchable & editable!`
      );
      onClose();
    } catch (err) {
      onError((err as Error).message);
      setStatusMsg("");
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={() => !running && onClose()}>
      <div className="modal-card" style={{ maxWidth: 460 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 600 }}>
            <ScanText size={16} color="#38bdf8" /> Offline AI OCR (RapidOCR)
          </div>
          <button className="tab-close" disabled={running} onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="modal-body">
          <p style={{ margin: "0 0 14px", color: "var(--text-muted)", lineHeight: 1.5, fontSize: 12.5 }}>
            Recognize text on scanned PDFs or phone photos 100% locally on your CPU. Recognized
            text is embedded cleanly so you can <b>Search</b>, <b>Copy</b>, and <b>Edit Text</b>{" "}
            directly.
          </p>

          {running ? (
            <div className="ocr-progress-box">
              <Sparkles size={18} color="#38bdf8" />
              <span>{statusMsg}</span>
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <button className="convert-tile wide" onClick={() => startOcr(false)}>
                <ScanText size={20} color="#38bdf8" />
                <div style={{ textAlign: "left" }}>
                  <div className="convert-tile-title">OCR Current Page (Page {activePage + 1})</div>
                  <div className="convert-tile-sub">Fastest (~1 second) — ideal for single scans</div>
                </div>
              </button>

              <button className="convert-tile wide" onClick={() => startOcr(true)}>
                <Sparkles size={20} color="#a855f7" />
                <div style={{ textAlign: "left" }}>
                  <div className="convert-tile-title">OCR Entire Document ({doc.page_count} Pages)</div>
                  <div className="convert-tile-sub">Makes every page searchable &amp; editable (Ctrl+Z undoable)</div>
                </div>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

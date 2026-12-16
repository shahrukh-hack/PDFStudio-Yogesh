import React, { useRef, useState } from "react";
import { FileSpreadsheet, FileText, Image, Images, RefreshCw, X } from "lucide-react";
import {
  createPdfFromImages,
  exportDocxUrl,
  exportImagesZipUrl,
  exportXlsxUrl,
} from "../api";
import { DocInfo } from "../types";

interface Props {
  doc: DocInfo | null;
  onNewDocOpened: (info: DocInfo, msg: string) => void;
  onError: (msg: string) => void;
  onClose: () => void;
}

export const ConvertModal: React.FC<Props> = ({
  doc,
  onNewDocOpened,
  onError,
  onClose,
}) => {
  const [busy, setBusy] = useState(false);
  const imgInputRef = useRef<HTMLInputElement | null>(null);

  const handleImagesToPdf = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = "";
    if (files.length === 0) return;
    setBusy(true);
    try {
      const info = await createPdfFromImages(files);
      onNewDocOpened(info, `Created PDF from ${files.length} image(s)`);
      onClose();
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" style={{ maxWidth: 500 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 600 }}>
            <RefreshCw size={16} color="#60a5fa" /> Convert &amp; Export
          </div>
          <button className="tab-close" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="modal-body">
          {doc && (
            <>
              <div className="convert-section-title">
                Export &ldquo;{doc.filename}&rdquo; ({doc.page_count} page{doc.page_count === 1 ? "" : "s"})
              </div>
              <div className="convert-grid">
                <button
                  className="convert-tile"
                  onClick={() => {
                    window.open(exportDocxUrl(doc.doc_id), "_blank");
                    onClose();
                  }}
                >
                  <FileText size={22} color="#3b82f6" />
                  <div className="convert-tile-title">Word (.docx)</div>
                  <div className="convert-tile-sub">Editable document &amp; layout</div>
                </button>

                <button
                  className="convert-tile"
                  onClick={() => {
                    window.open(exportXlsxUrl(doc.doc_id), "_blank");
                    onClose();
                  }}
                >
                  <FileSpreadsheet size={22} color="#10b981" />
                  <div className="convert-tile-title">Excel (.xlsx)</div>
                  <div className="convert-tile-sub">Extract invoice &amp; data tables</div>
                </button>

                <button
                  className="convert-tile"
                  onClick={() => {
                    window.open(exportImagesZipUrl(doc.doc_id, "png", 150), "_blank");
                    onClose();
                  }}
                >
                  <Image size={22} color="#a855f7" />
                  <div className="convert-tile-title">PNG Images (.zip)</div>
                  <div className="convert-tile-sub">Crisp lossless 150 DPI pages</div>
                </button>

                <button
                  className="convert-tile"
                  onClick={() => {
                    window.open(exportImagesZipUrl(doc.doc_id, "jpg", 150), "_blank");
                    onClose();
                  }}
                >
                  <Images size={22} color="#f59e0b" />
                  <div className="convert-tile-title">JPG Images (.zip)</div>
                  <div className="convert-tile-sub">Smaller shareable image ZIP</div>
                </button>
              </div>
            </>
          )}

          <div className="convert-section-title" style={{ marginTop: doc ? 18 : 0 }}>
            Create PDF From Photos / Scans
          </div>
          <button
            className="convert-tile wide"
            disabled={busy}
            onClick={() => imgInputRef.current?.click()}
          >
            <Images size={20} color="#38bdf8" />
            <div style={{ textAlign: "left" }}>
              <div className="convert-tile-title">
                {busy ? "Combining images..." : "Images → Multi-Page PDF"}
              </div>
              <div className="convert-tile-sub">
                Select multiple PNG, JPG, or WebP files to combine into a new PDF
              </div>
            </div>
          </button>

          <input
            ref={imgInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/bmp"
            multiple
            style={{ display: "none" }}
            onChange={handleImagesToPdf}
          />
        </div>
      </div>
    </div>
  );
};

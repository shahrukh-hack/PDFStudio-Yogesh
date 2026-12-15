import React, { useEffect, useRef, useState } from "react";
import { Check, Eraser, PenTool, Type, Upload, X } from "lucide-react";

interface Props {
  onConfirm: (signatureFile: File) => void;
  onClose: () => void;
}

const SAVED_SIG_KEY = "pdf_studio_saved_signature_png";

function dataUrlToFile(dataUrl: string, filename = "signature.png"): File {
  const [header, b64] = dataUrl.split(",");
  const mime = header.match(/:(.*?);/)?.[1] || "image/png";
  const bin = atob(b64);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return new File([arr], filename, { type: mime });
}

export const SignatureModal: React.FC<Props> = ({ onConfirm, onClose }) => {
  const [tab, setTab] = useState<"draw" | "type" | "upload">("draw");
  const [penColor, setPenColor] = useState<string>("#0f172a");
  const [typedName, setTypedName] = useState<string>("");
  const [savedSig, setSavedSig] = useState<string | null>(() =>
    localStorage.getItem(SAVED_SIG_KEY)
  );
  const [hasDrawn, setHasDrawn] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawing = useRef(false);
  const lastPt = useRef<{ x: number; y: number } | null>(null);

  const clearCanvas = () => {
    const c = canvasRef.current;
    if (!c) return;
    const ctx = c.getContext("2d");
    ctx?.clearRect(0, 0, c.width, c.height);
    setHasDrawn(false);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const getPt = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const c = canvasRef.current!;
    const rect = c.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * c.width,
      y: ((e.clientY - rect.top) / rect.height) * c.height,
    };
  };

  const handleMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    drawing.current = true;
    lastPt.current = getPt(e);
    setHasDrawn(true);
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!drawing.current || !canvasRef.current || !lastPt.current) return;
    const ctx = canvasRef.current.getContext("2d");
    if (!ctx) return;
    const pt = getPt(e);
    ctx.strokeStyle = penColor;
    ctx.lineWidth = 3.2;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(lastPt.current.x, lastPt.current.y);
    ctx.lineTo(pt.x, pt.y);
    ctx.stroke();
    lastPt.current = pt;
  };

  const handleMouseUp = () => {
    drawing.current = false;
    lastPt.current = null;
  };

  const useDataUrl = (dataUrl: string, save = true) => {
    if (save) {
      try {
        localStorage.setItem(SAVED_SIG_KEY, dataUrl);
        setSavedSig(dataUrl);
      } catch {
        // ignore storage quota errors
      }
    }
    onConfirm(dataUrlToFile(dataUrl));
  };

  const handleConfirmDraw = () => {
    const c = canvasRef.current;
    if (!c || !hasDrawn) return;
    useDataUrl(c.toDataURL("image/png"), true);
  };

  const handleConfirmType = () => {
    if (!typedName.trim()) return;
    const c = document.createElement("canvas");
    c.width = 520;
    c.height = 140;
    const ctx = c.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.fillStyle = penColor;
    ctx.font = 'italic 54px "Brush Script MT", "Segoe Script", "Lucida Handwriting", cursive';
    ctx.textBaseline = "middle";
    ctx.fillText(typedName.trim(), 20, 76);
    useDataUrl(c.toDataURL("image/png"), true);
  };

  const handleUploadFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        useDataUrl(reader.result, true);
      }
    };
    reader.readAsDataURL(file);
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 600 }}>
            <PenTool size={16} color="#60a5fa" /> Sign Document
          </div>
          <button className="tab-close" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        {savedSig && (
          <div className="saved-sig-bar">
            <div style={{ fontSize: 11.5, color: "var(--text-muted)" }}>Saved signature:</div>
            <img src={savedSig} alt="Saved signature" className="saved-sig-preview" />
            <button className="btn sm primary" onClick={() => useDataUrl(savedSig, false)}>
              <Check size={13} /> Use Saved
            </button>
          </div>
        )}

        <div className="modal-tabs">
          <button
            className={`btn sm ${tab === "draw" ? "active" : ""}`}
            onClick={() => setTab("draw")}
          >
            <PenTool size={13} /> Draw
          </button>
          <button
            className={`btn sm ${tab === "type" ? "active" : ""}`}
            onClick={() => setTab("type")}
          >
            <Type size={13} /> Type
          </button>
          <button
            className={`btn sm ${tab === "upload" ? "active" : ""}`}
            onClick={() => setTab("upload")}
          >
            <Upload size={13} /> Upload Image
          </button>

          <div style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 6 }}>
            <span style={{ fontSize: 11.5, color: "var(--text-muted)" }}>Ink:</span>
            {["#0f172a", "#1d4ed8", "#b91c1c"].map((c) => (
              <button
                key={c}
                onClick={() => setPenColor(c)}
                style={{
                  width: 18,
                  height: 18,
                  borderRadius: "50%",
                  background: c,
                  border: penColor === c ? "2px solid #fff" : "1px solid #475569",
                  cursor: "pointer",
                }}
                title={c}
              />
            ))}
          </div>
        </div>

        {tab === "draw" && (
          <div className="modal-body">
            <canvas
              ref={canvasRef}
              width={520}
              height={170}
              className="sig-canvas"
              onMouseDown={handleMouseDown}
              onMouseMove={handleMouseMove}
              onMouseUp={handleMouseUp}
              onMouseLeave={handleMouseUp}
            />
            <div className="modal-footer">
              <button className="btn sm" onClick={clearCanvas}>
                <Eraser size={13} /> Clear
              </button>
              <button
                className="btn primary"
                disabled={!hasDrawn}
                onClick={handleConfirmDraw}
              >
                <Check size={14} /> Place Signature on Page
              </button>
            </div>
          </div>
        )}

        {tab === "type" && (
          <div className="modal-body">
            <input
              className="modal-input"
              placeholder="Type your full name..."
              value={typedName}
              onChange={(e) => setTypedName(e.target.value)}
              autoFocus
            />
            <div
              className="typed-sig-preview"
              style={{
                color: penColor,
                fontFamily: '"Brush Script MT", "Segoe Script", "Lucida Handwriting", cursive',
              }}
            >
              {typedName || "Your Signature"}
            </div>
            <div className="modal-footer">
              <button
                className="btn primary"
                disabled={!typedName.trim()}
                onClick={handleConfirmType}
              >
                <Check size={14} /> Place Signature on Page
              </button>
            </div>
          </div>
        )}

        {tab === "upload" && (
          <div className="modal-body">
            <p style={{ margin: "0 0 12px", color: "var(--text-muted)", fontSize: 12.5 }}>
              Upload a PNG or JPG image of your handwritten signature (transparent PNG recommended).
            </p>
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp"
              onChange={handleUploadFile}
            />
          </div>
        )}
      </div>
    </div>
  );
};

import React, { useEffect, useRef, useState } from "react";
import { Check, GripVertical, ImagePlus, Trash2, X } from "lucide-react";
import {
  addImageObject,
  addTextBox,
  editObject,
  editTextBlock,
  getPageElements,
  pageRenderUrl,
  replaceImageObject,
} from "../api";
import {
  DocInfo,
  ImageObject,
  PageElements,
  PageMeta,
  TextBlock,
  ToolMode,
} from "../types";

interface Props {
  docId: string;
  version: number;
  page: PageMeta;
  zoom: number;
  toolMode: ToolMode;
  searchRects: [number, number, number, number][];
  onDocUpdated: (info: DocInfo, toastMsg?: string) => void;
  onError: (msg: string) => void;
  onToolModeChange?: (mode: ToolMode) => void;
  onVisible?: (pageIndex: number) => void;
  registerRef: (pageIndex: number, el: HTMLDivElement | null) => void;
}

interface TextEditorState {
  mode: "edit" | "add";
  oldBbox: [number, number, number, number];
  draftBbox: [number, number, number, number];
  text: string;
  fontFamily: "sans-serif" | "serif" | "monospace";
  fontSize: number;
  color: string;
  bgColor: string;
  bold: boolean;
  italic: boolean;
  align: "left" | "center" | "right";
}

export const PageCanvas: React.FC<Props> = ({
  docId,
  version,
  page,
  zoom,
  toolMode,
  searchRects,
  onDocUpdated,
  onError,
  onToolModeChange,
  onVisible,
  registerRef,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const replaceInputRef = useRef<HTMLInputElement | null>(null);
  const addImageInputRef = useRef<HTMLInputElement | null>(null);
  const pendingImagePoint = useRef<{ x: number; y: number } | null>(null);

  const [inView, setInView] = useState(false);
  const [elements, setElements] = useState<PageElements | null>(null);
  const [textEditor, setTextEditor] = useState<TextEditorState | null>(null);
  const [saving, setSaving] = useState(false);

  // Selected image object state (in PDF points)
  const [selectedObj, setSelectedObj] = useState<{
    obj: ImageObject;
    draftBbox: [number, number, number, number];
  } | null>(null);

  const dragState = useRef<{
    target: "object" | "text";
    kind: "move" | "resize";
    startX: number;
    startY: number;
    origBbox: [number, number, number, number];
  } | null>(null);

  // 1 PDF point = 1/72 inch; at zoom=1.0 we display at 96/72 = 1.3333 px per pt
  const scale = (zoom / 100) * (96 / 72);
  const displayWidth = Math.round(page.width * scale);
  const displayHeight = Math.round(page.height * scale);
  const renderDpi = Math.min(240, Math.max(96, Math.round(zoom * 1.44)));

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const obs = new IntersectionObserver(
      ([entry]) => {
        setInView(entry.isIntersecting);
        if (entry.isIntersecting && entry.intersectionRatio > 0.25 && onVisible) {
          onVisible(page.index);
        }
      },
      { rootMargin: "700px 0px", threshold: [0, 0.25, 0.5] }
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, [page.index, onVisible]);

  // Fetch editable elements ONLY when page is in view and an edit mode is active
  useEffect(() => {
    if (!inView) return;
    if (toolMode !== "edit-text" && toolMode !== "edit-object") return;
    let cancelled = false;
    getPageElements(docId, page.index)
      .then((data) => {
        if (!cancelled) setElements(data);
      })
      .catch(() => {
        // ignore transient errors
      });
    return () => {
      cancelled = true;
    };
  }, [docId, page.index, version, inView, toolMode]);

  // Clear active editors when switching modes
  useEffect(() => {
    setTextEditor(null);
    setSelectedObj(null);
  }, [toolMode, version]);

  // Global mouse move/up for dragging or resizing selected image object OR text box
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      const ds = dragState.current;
      if (!ds) return;
      const dxPt = (e.clientX - ds.startX) / scale;
      const dyPt = (e.clientY - ds.startY) / scale;
      const [x0, y0, x1, y1] = ds.origBbox;
      const nextBbox: [number, number, number, number] =
        ds.kind === "move"
          ? [
              Math.max(0, x0 + dxPt),
              Math.max(0, y0 + dyPt),
              Math.min(page.width, x1 + dxPt),
              Math.min(page.height, y1 + dyPt),
            ]
          : [
              x0,
              y0,
              Math.min(page.width, Math.max(x0 + 24, x1 + dxPt)),
              Math.min(page.height, Math.max(y0 + 18, y1 + dyPt)),
            ];

      if (ds.target === "object") {
        setSelectedObj((prev) => (prev ? { ...prev, draftBbox: nextBbox } : null));
      } else {
        setTextEditor((prev) => (prev ? { ...prev, draftBbox: nextBbox } : null));
      }
    };
    const onUp = () => {
      dragState.current = null;
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [scale, page.width, page.height]);

  const handlePageClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!containerRef.current) return;
    // Ignore synthetic/bubbled clicks from hidden <input type="file"> (clientX=0, clientY=0)
    if (e.target instanceof HTMLInputElement) return;
    if (e.clientX === 0 && e.clientY === 0) return;

    const rect = containerRef.current.getBoundingClientRect();
    const rawX = (e.clientX - rect.left) / scale;
    const rawY = (e.clientY - rect.top) / scale;
    const xPt = Math.max(8, Math.min(page.width - 48, rawX));
    const yPt = Math.max(8, Math.min(page.height - 48, rawY));

    if (toolMode === "add-text" && !textEditor) {
      const w = Math.min(220, page.width - xPt - 10);
      const initBox: [number, number, number, number] = [
        xPt,
        yPt,
        xPt + Math.max(100, w),
        yPt + 38,
      ];
      setTextEditor({
        mode: "add",
        oldBbox: initBox,
        draftBbox: [...initBox],
        text: "New text",
        fontFamily: "sans-serif",
        fontSize: 12,
        color: "#000000",
        bgColor: "transparent",
        bold: false,
        italic: false,
        align: "left",
      });
    } else if (toolMode === "add-image") {
      pendingImagePoint.current = { x: xPt, y: yPt };
      addImageInputRef.current?.click();
    }
  };

  const openTextBlockEditor = (block: TextBlock, e: React.MouseEvent) => {
    e.stopPropagation();
    setTextEditor({
      mode: "edit",
      oldBbox: block.bbox,
      draftBbox: [...block.bbox],
      text: block.text,
      fontFamily: block.font_family,
      fontSize: Math.max(6, Math.min(72, Number(block.size.toFixed(1)))),
      color: block.color || "#000000",
      bgColor: "transparent",
      bold: block.bold,
      italic: block.italic,
      align: "left",
    });
  };

  const commitTextEdit = async (deleteOnly = false) => {
    if (!textEditor) return;
    setSaving(true);
    try {
      if (textEditor.mode === "edit") {
        const updated = await editTextBlock(docId, page.index, {
          old_bbox: textEditor.oldBbox,
          new_text: deleteOnly ? "" : textEditor.text,
          new_bbox: textEditor.draftBbox,
          font_family: textEditor.fontFamily,
          font_size: textEditor.fontSize,
          color_hex: textEditor.color,
          bold: textEditor.bold,
          italic: textEditor.italic,
          align: textEditor.align,
          bg_color: textEditor.bgColor,
        });
        setTextEditor(null);
        onDocUpdated(updated, deleteOnly ? "Text block deleted" : "Text updated");
      } else {
        if (!textEditor.text.trim()) {
          setTextEditor(null);
          return;
        }
        const updated = await addTextBox(docId, page.index, {
          bbox: textEditor.draftBbox,
          text: textEditor.text,
          font_family: textEditor.fontFamily,
          font_size: textEditor.fontSize,
          color_hex: textEditor.color,
          bold: textEditor.bold,
          italic: textEditor.italic,
          align: textEditor.align,
        });
        setTextEditor(null);
        onDocUpdated(updated, "Text box added");
      }
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const commitObjectMoveResize = async () => {
    if (!selectedObj) return;
    setSaving(true);
    try {
      const updated = await editObject(docId, page.index, {
        action: "move_resize",
        xref: selectedObj.obj.xref,
        old_bbox: selectedObj.obj.bbox,
        new_bbox: selectedObj.draftBbox,
      });
      setSelectedObj(null);
      onDocUpdated(updated, "Object moved / resized");
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const commitObjectDelete = async () => {
    if (!selectedObj) return;
    setSaving(true);
    try {
      const updated = await editObject(docId, page.index, {
        action: "delete",
        xref: selectedObj.obj.xref,
        old_bbox: selectedObj.obj.bbox,
      });
      setSelectedObj(null);
      onDocUpdated(updated, "Object deleted");
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handleReplaceImageFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !selectedObj) return;
    setSaving(true);
    try {
      const updated = await replaceImageObject(
        docId,
        page.index,
        file,
        selectedObj.obj.xref,
        selectedObj.draftBbox
      );
      setSelectedObj(null);
      onDocUpdated(updated, "Image replaced");
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handleAddImageFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    const pt = pendingImagePoint.current;
    if (!file || !pt) return;
    setSaving(true);
    try {
      const w = 160;
      const h = 120;
      const bbox: [number, number, number, number] = [
        pt.x,
        pt.y,
        Math.min(page.width - 8, pt.x + w),
        Math.min(page.height - 8, pt.y + h),
      ];
      const updated = await addImageObject(docId, page.index, file, bbox);
      onDocUpdated(updated, "Image inserted — click it to drag or resize");
      onToolModeChange?.("edit-object");
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const boxStyle = (bbox: [number, number, number, number]): React.CSSProperties => ({
    left: `${bbox[0] * scale}px`,
    top: `${bbox[1] * scale}px`,
    width: `${Math.max(12, (bbox[2] - bbox[0]) * scale)}px`,
    height: `${Math.max(12, (bbox[3] - bbox[1]) * scale)}px`,
  });

  return (
    <div
      ref={(el) => {
        containerRef.current = el;
        registerRef(page.index, el);
      }}
      className="page-wrapper"
      style={{
        width: `${displayWidth}px`,
        height: `${displayHeight}px`,
        cursor:
          toolMode === "add-text"
            ? "crosshair"
            : toolMode === "add-image"
            ? "copy"
            : "default",
      }}
      onClick={handlePageClick}
    >
      <div className="page-badge">{page.index + 1}</div>

      {inView ? (
        <img
          className="page-img"
          src={pageRenderUrl(docId, page.index, version, renderDpi)}
          alt={`Page ${page.index + 1}`}
          draggable={false}
        />
      ) : (
        <div
          style={{
            width: "100%",
            height: "100%",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            color: "#94a3b8",
            fontSize: 13,
          }}
        >
          Page {page.index + 1}
        </div>
      )}

      {/* Search highlights */}
      {inView &&
        searchRects.map((r, i) => (
          <div key={i} className="search-highlight" style={boxStyle(r)} />
        ))}

      {/* Editable text blocks overlay */}
      {inView &&
        toolMode === "edit-text" &&
        elements?.text_blocks.map((block) => (
          <div
            key={block.id}
            className="text-block-hit"
            style={boxStyle(block.bbox)}
            onClick={(e) => openTextBlockEditor(block, e)}
            title="Click to edit text directly"
          />
        ))}

      {/* Inline direct text editor (draggable + resizable) */}
      {textEditor && (
        <div
          className="inline-editor-wrap"
          style={{
            left: `${textEditor.draftBbox[0] * scale}px`,
            top: `${textEditor.draftBbox[1] * scale}px`,
            width: `${Math.max(80, (textEditor.draftBbox[2] - textEditor.draftBbox[0]) * scale + 18)}px`,
            height: `${Math.max(30, (textEditor.draftBbox[3] - textEditor.draftBbox[1]) * scale + 12)}px`,
          }}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="floating-bar">
            <span
              className="drag-grip"
              title="Drag to move this text box anywhere on the page"
              onMouseDown={(e) => {
                e.stopPropagation();
                dragState.current = {
                  target: "text",
                  kind: "move",
                  startX: e.clientX,
                  startY: e.clientY,
                  origBbox: [...textEditor.draftBbox],
                };
              }}
            >
              <GripVertical size={14} /> Move
            </span>

            <select
              value={textEditor.fontFamily}
              onChange={(e) =>
                setTextEditor({
                  ...textEditor,
                  fontFamily: e.target.value as TextEditorState["fontFamily"],
                })
              }
              title="Font Family"
            >
              <option value="sans-serif">Sans</option>
              <option value="serif">Serif</option>
              <option value="monospace">Mono</option>
            </select>

            <input
              type="number"
              min={6}
              max={72}
              step={0.5}
              value={textEditor.fontSize}
              onChange={(e) =>
                setTextEditor({ ...textEditor, fontSize: Number(e.target.value) || 11 })
              }
              style={{ width: 54 }}
              title="Font Size (pt)"
            />

            <button
              className={`btn sm ${textEditor.bold ? "active" : ""}`}
              onClick={() => setTextEditor({ ...textEditor, bold: !textEditor.bold })}
              title="Bold"
            >
              <b>B</b>
            </button>
            <button
              className={`btn sm ${textEditor.italic ? "active" : ""}`}
              onClick={() => setTextEditor({ ...textEditor, italic: !textEditor.italic })}
              title="Italic"
            >
              <i>I</i>
            </button>

            <input
              type="color"
              value={textEditor.color}
              onChange={(e) => setTextEditor({ ...textEditor, color: e.target.value })}
              title="Text Color"
            />

            <button
              className="btn sm primary"
              disabled={saving}
              onClick={() => commitTextEdit(false)}
              title="Apply text edit to PDF"
            >
              <Check size={13} /> Apply
            </button>
            {textEditor.mode === "edit" && (
              <button
                className="btn sm danger"
                disabled={saving}
                onClick={() => commitTextEdit(true)}
                title="Delete this text block (keeps background & lines intact)"
              >
                <Trash2 size={13} />
              </button>
            )}
            <button
              className="btn sm"
              disabled={saving}
              onClick={() => setTextEditor(null)}
              title="Cancel"
            >
              <X size={13} />
            </button>
          </div>

          <textarea
            className="inline-textarea"
            autoFocus
            value={textEditor.text}
            onChange={(e) => setTextEditor({ ...textEditor, text: e.target.value })}
            style={{
              fontFamily: textEditor.fontFamily,
              fontSize: `${textEditor.fontSize * scale}px`,
              color: textEditor.color,
              fontWeight: textEditor.bold ? "bold" : "normal",
              fontStyle: textEditor.italic ? "italic" : "normal",
              textAlign: textEditor.align,
            }}
          />
          <div
            className="resize-handle-text"
            title="Drag to resize text box"
            onMouseDown={(e) => {
              e.stopPropagation();
              dragState.current = {
                target: "text",
                kind: "resize",
                startX: e.clientX,
                startY: e.clientY,
                origBbox: [...textEditor.draftBbox],
              };
            }}
          />
        </div>
      )}

      {/* Editable image objects overlay */}
      {inView &&
        toolMode === "edit-object" &&
        elements?.images.map((img) => {
          const isSel = selectedObj?.obj.id === img.id;
          if (isSel) return null;
          return (
            <div
              key={img.id}
              className="object-hit"
              style={boxStyle(img.bbox)}
              onClick={(e) => {
                e.stopPropagation();
                setSelectedObj({ obj: img, draftBbox: [...img.bbox] });
              }}
              title="Click to select, move, resize, replace or delete image"
            />
          );
        })}

      {/* Active selected image object with drag + resize + toolbar */}
      {selectedObj && (
        <div
          className="object-selected"
          style={boxStyle(selectedObj.draftBbox)}
          onClick={(e) => e.stopPropagation()}
          onMouseDown={(e) => {
            e.stopPropagation();
            dragState.current = {
              target: "object",
              kind: "move",
              startX: e.clientX,
              startY: e.clientY,
              origBbox: [...selectedObj.draftBbox],
            };
          }}
        >
          <div className="floating-bar" onMouseDown={(e) => e.stopPropagation()}>
            <button
              className="btn sm primary"
              disabled={saving}
              onClick={commitObjectMoveResize}
              title="Save new position and size"
            >
              <Check size={13} /> Apply
            </button>
            <button
              className="btn sm"
              disabled={saving}
              onClick={() => replaceInputRef.current?.click()}
              title="Replace with another image"
            >
              <ImagePlus size={13} /> Replace
            </button>
            <button
              className="btn sm danger"
              disabled={saving}
              onClick={commitObjectDelete}
              title="Delete image object"
            >
              <Trash2 size={13} /> Delete
            </button>
            <button
              className="btn sm"
              disabled={saving}
              onClick={() => setSelectedObj(null)}
              title="Cancel"
            >
              <X size={13} />
            </button>
          </div>
          <div
            className="resize-handle"
            onMouseDown={(e) => {
              e.stopPropagation();
              dragState.current = {
                target: "object",
                kind: "resize",
                startX: e.clientX,
                startY: e.clientY,
                origBbox: [...selectedObj.draftBbox],
              };
            }}
          />
        </div>
      )}

      <input
        ref={replaceInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif,image/bmp"
        style={{ display: "none" }}
        onClick={(e) => e.stopPropagation()}
        onChange={handleReplaceImageFile}
      />
      <input
        ref={addImageInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif,image/bmp"
        style={{ display: "none" }}
        onClick={(e) => e.stopPropagation()}
        onChange={handleAddImageFile}
      />
    </div>
  );
};

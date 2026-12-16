import React, { useCallback, useEffect, useRef, useState } from "react";
import { GripVertical, ImagePlus, Trash2, X } from "lucide-react";
import {
  addImageObject,
  addMarkup,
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
  markupColor: string;
  markupWidth: number;
  pendingSignature: File | null;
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
  originalText: string;
  text: string;
  fontFamily: "sans-serif" | "serif" | "monospace";
  fontSize: number;
  color: string;
  bgColor: string;
  bold: boolean;
  italic: boolean;
  align: "left" | "center" | "right";
}

function bboxChanged(a: [number, number, number, number], b: [number, number, number, number]): boolean {
  return (
    Math.abs(a[0] - b[0]) > 1.0 ||
    Math.abs(a[1] - b[1]) > 1.0 ||
    Math.abs(a[2] - b[2]) > 1.0 ||
    Math.abs(a[3] - b[3]) > 1.0
  );
}

export const PageCanvas: React.FC<Props> = ({
  docId,
  version,
  page,
  zoom,
  toolMode,
  markupColor,
  markupWidth,
  pendingSignature,
  searchRects,
  onDocUpdated,
  onError,
  onToolModeChange,
  onVisible,
  registerRef,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const editorWrapRef = useRef<HTMLDivElement | null>(null);
  const replaceInputRef = useRef<HTMLInputElement | null>(null);
  const addImageInputRef = useRef<HTMLInputElement | null>(null);
  const pendingImagePoint = useRef<{ x: number; y: number } | null>(null);

  const [inView, setInView] = useState(false);
  const [elements, setElements] = useState<PageElements | null>(null);
  const [textEditor, setTextEditor] = useState<TextEditorState | null>(null);
  const [saving, setSaving] = useState(false);

  const [selectedObj, setSelectedObj] = useState<{
    obj: ImageObject;
    draftBbox: [number, number, number, number];
  } | null>(null);

  const [markupDraft, setMarkupDraft] = useState<{
    kind: "highlight" | "rect" | "line" | "arrow" | "draw";
    start: [number, number];
    end: [number, number];
    points: [number, number][];
  } | null>(null);
  const markupDraftRef = useRef(markupDraft);
  markupDraftRef.current = markupDraft;

  const isMarkupTool =
    toolMode === "highlight" ||
    toolMode === "draw" ||
    toolMode === "rect" ||
    toolMode === "arrow" ||
    toolMode === "line";

  // Refs to latest states for auto-apply on mouseup / outside click
  const selectedObjRef = useRef(selectedObj);
  selectedObjRef.current = selectedObj;
  const textEditorRef = useRef(textEditor);
  textEditorRef.current = textEditor;

  const dragState = useRef<{
    target: "object" | "text";
    kind: "move" | "resize";
    startX: number;
    startY: number;
    origBbox: [number, number, number, number];
  } | null>(null);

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

  useEffect(() => {
    if (!inView) return;
    if (toolMode !== "edit-text" && toolMode !== "edit-object") return;
    let cancelled = false;
    getPageElements(docId, page.index)
      .then((data) => {
        if (!cancelled) setElements(data);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [docId, page.index, version, inView, toolMode]);

  useEffect(() => {
    setTextEditor(null);
    setSelectedObj(null);
  }, [toolMode, version]);

  const commitTextEdit = useCallback(
    async (deleteOnly = false) => {
      const ed = textEditorRef.current;
      if (!ed || saving) return;

      // Skip no-op edits when user clicked outside without changing anything
      if (
        !deleteOnly &&
        ed.mode === "edit" &&
        ed.text === ed.originalText &&
        !bboxChanged(ed.oldBbox, ed.draftBbox)
      ) {
        setTextEditor(null);
        return;
      }

      setSaving(true);
      try {
        if (ed.mode === "edit") {
          const updated = await editTextBlock(docId, page.index, {
            old_bbox: ed.oldBbox,
            new_text: deleteOnly ? "" : ed.text,
            new_bbox: ed.draftBbox,
            font_family: ed.fontFamily,
            font_size: ed.fontSize,
            color_hex: ed.color,
            bold: ed.bold,
            italic: ed.italic,
            align: ed.align,
            bg_color: ed.bgColor,
          });
          setTextEditor(null);
          onDocUpdated(updated, deleteOnly ? "Text deleted" : "Text saved");
        } else {
          if (!ed.text.trim()) {
            setTextEditor(null);
            return;
          }
          const updated = await addTextBox(docId, page.index, {
            bbox: ed.draftBbox,
            text: ed.text,
            font_family: ed.fontFamily,
            font_size: ed.fontSize,
            color_hex: ed.color,
            bold: ed.bold,
            italic: ed.italic,
            align: ed.align,
          });
          setTextEditor(null);
          onDocUpdated(updated, "Text added");
        }
      } catch (err) {
        onError((err as Error).message);
      } finally {
        setSaving(false);
      }
    },
    [docId, page.index, saving, onDocUpdated, onError]
  );

  const commitObjectMoveResize = useCallback(
    async (sel: { obj: ImageObject; draftBbox: [number, number, number, number] }) => {
      if (!bboxChanged(sel.obj.bbox, sel.draftBbox)) return;
      setSaving(true);
      try {
        const updated = await editObject(docId, page.index, {
          action: "move_resize",
          xref: sel.obj.xref,
          old_bbox: sel.obj.bbox,
          new_bbox: sel.draftBbox,
        });
        setSelectedObj(null);
        onDocUpdated(updated, "Object updated");
      } catch (err) {
        onError((err as Error).message);
      } finally {
        setSaving(false);
      }
    },
    [docId, page.index, onDocUpdated, onError]
  );

  const commitObjectDelete = useCallback(async () => {
    const sel = selectedObjRef.current;
    if (!sel) return;
    setSaving(true);
    try {
      const updated = await editObject(docId, page.index, {
        action: "delete",
        xref: sel.obj.xref,
        old_bbox: sel.obj.bbox,
      });
      setSelectedObj(null);
      onDocUpdated(updated, "Object deleted");
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }, [docId, page.index, onDocUpdated, onError]);

  // Global mouse move/up: drag/resize + AUTO-APPLY on mouseup for objects!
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
      const ds = dragState.current;
      dragState.current = null;
      if (ds?.target === "object" && selectedObjRef.current) {
        commitObjectMoveResize(selectedObjRef.current);
      }
    };

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [scale, page.width, page.height, commitObjectMoveResize]);

  // Auto-apply text edit when clicking outside the text editor box
  useEffect(() => {
    if (!textEditor) return;
    const onOutsideDown = (e: MouseEvent) => {
      if (dragState.current) return;
      if (editorWrapRef.current && !editorWrapRef.current.contains(e.target as Node)) {
        commitTextEdit(false);
      }
    };
    document.addEventListener("mousedown", onOutsideDown);
    return () => document.removeEventListener("mousedown", onOutsideDown);
  }, [textEditor, commitTextEdit]);

  // Keyboard shortcuts: Escape cancels, Delete removes selected image object
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (textEditorRef.current) setTextEditor(null);
        if (selectedObjRef.current) setSelectedObj(null);
      } else if (
        (e.key === "Delete" || e.key === "Backspace") &&
        selectedObjRef.current &&
        !textEditorRef.current &&
        (e.target as HTMLElement)?.tagName !== "INPUT" &&
        (e.target as HTMLElement)?.tagName !== "TEXTAREA"
      ) {
        e.preventDefault();
        commitObjectDelete();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [commitObjectDelete]);

  const handlePageClick = async (e: React.MouseEvent<HTMLDivElement>) => {
    if (!containerRef.current) return;
    if (e.target instanceof HTMLInputElement) return;
    if (e.clientX === 0 && e.clientY === 0) return;

    // Deselect object if clicking blank page area
    if (toolMode === "edit-object" && selectedObj) {
      setSelectedObj(null);
      return;
    }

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
        originalText: "",
        text: "",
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
    } else if (toolMode === "sign" && pendingSignature) {
      setSaving(true);
      try {
        const w = 160;
        const h = 65;
        const bbox: [number, number, number, number] = [
          xPt,
          yPt,
          Math.min(page.width - 8, xPt + w),
          Math.min(page.height - 8, yPt + h),
        ];
        const updated = await addImageObject(docId, page.index, pendingSignature, bbox);
        onDocUpdated(updated, "Signature placed — drag or resize anytime");
        onToolModeChange?.("edit-object");
      } catch (err) {
        onError((err as Error).message);
      } finally {
        setSaving(false);
      }
    }
  };

  const openTextBlockEditor = (block: TextBlock, e: React.MouseEvent) => {
    e.stopPropagation();
    setTextEditor({
      mode: "edit",
      oldBbox: block.bbox,
      draftBbox: [...block.bbox],
      originalText: block.text,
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
      onDocUpdated(updated, "Image inserted — drag or resize anytime");
      onToolModeChange?.("edit-object");
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handleMarkupMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!isMarkupTool || !containerRef.current || e.button !== 0) return;
    const rect = containerRef.current.getBoundingClientRect();
    const xPt = Math.max(0, Math.min(page.width, (e.clientX - rect.left) / scale));
    const yPt = Math.max(0, Math.min(page.height, (e.clientY - rect.top) / scale));
    setMarkupDraft({
      kind: toolMode as "highlight" | "rect" | "line" | "arrow" | "draw",
      start: [xPt, yPt],
      end: [xPt, yPt],
      points: [[xPt, yPt]],
    });
  };

  useEffect(() => {
    if (!markupDraft) return;
    const onMove = (e: MouseEvent) => {
      if (!containerRef.current) return;
      const rect = containerRef.current.getBoundingClientRect();
      const xPt = Math.max(0, Math.min(page.width, (e.clientX - rect.left) / scale));
      const yPt = Math.max(0, Math.min(page.height, (e.clientY - rect.top) / scale));
      setMarkupDraft((prev) => {
        if (!prev) return null;
        if (prev.kind === "draw") {
          const last = prev.points[prev.points.length - 1];
          if (Math.hypot(xPt - last[0], yPt - last[1]) < 1.5) return prev;
          return { ...prev, end: [xPt, yPt], points: [...prev.points, [xPt, yPt]] };
        }
        return { ...prev, end: [xPt, yPt] };
      });
    };

    const onUp = async () => {
      const draft = markupDraftRef.current;
      setMarkupDraft(null);
      if (!draft) return;
      const dx = Math.abs(draft.end[0] - draft.start[0]);
      const dy = Math.abs(draft.end[1] - draft.start[1]);
      if (draft.kind === "draw" && draft.points.length < 2) return;
      if (draft.kind !== "draw" && dx < 3 && dy < 3) return;

      setSaving(true);
      try {
        const bbox: [number, number, number, number] =
          draft.kind === "line" || draft.kind === "arrow"
            ? [draft.start[0], draft.start[1], draft.end[0], draft.end[1]]
            : [
                Math.min(draft.start[0], draft.end[0]),
                Math.min(draft.start[1], draft.end[1]),
                Math.max(draft.start[0], draft.end[0]),
                Math.max(draft.start[1], draft.end[1]),
              ];
        const updated = await addMarkup(docId, page.index, {
          kind: draft.kind,
          color_hex: markupColor,
          stroke_width: markupWidth,
          bbox: draft.kind === "draw" ? undefined : bbox,
          points: draft.kind === "draw" ? draft.points : undefined,
        });
        onDocUpdated(updated);
      } catch (err) {
        onError((err as Error).message);
      } finally {
        setSaving(false);
      }
    };

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [markupDraft !== null, docId, page.index, page.width, page.height, scale, markupColor, markupWidth, onDocUpdated, onError]);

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
          toolMode === "add-text" || toolMode === "sign" || isMarkupTool
            ? "crosshair"
            : toolMode === "add-image"
            ? "copy"
            : "default",
      }}
      onClick={handlePageClick}
      onMouseDown={handleMarkupMouseDown}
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

      {/* Live SVG preview while drawing highlight / pen / rect / arrow / line */}
      {markupDraft && (
        <svg
          className="markup-preview-svg"
          width={displayWidth}
          height={displayHeight}
        >
          {markupDraft.kind === "highlight" && (
            <rect
              x={Math.min(markupDraft.start[0], markupDraft.end[0]) * scale}
              y={Math.min(markupDraft.start[1], markupDraft.end[1]) * scale}
              width={Math.abs(markupDraft.end[0] - markupDraft.start[0]) * scale}
              height={Math.abs(markupDraft.end[1] - markupDraft.start[1]) * scale}
              fill={markupColor}
              fillOpacity={0.38}
            />
          )}
          {markupDraft.kind === "rect" && (
            <rect
              x={Math.min(markupDraft.start[0], markupDraft.end[0]) * scale}
              y={Math.min(markupDraft.start[1], markupDraft.end[1]) * scale}
              width={Math.abs(markupDraft.end[0] - markupDraft.start[0]) * scale}
              height={Math.abs(markupDraft.end[1] - markupDraft.start[1]) * scale}
              fill="none"
              stroke={markupColor}
              strokeWidth={markupWidth * scale}
            />
          )}
          {(markupDraft.kind === "line" || markupDraft.kind === "arrow") && (
            <line
              x1={markupDraft.start[0] * scale}
              y1={markupDraft.start[1] * scale}
              x2={markupDraft.end[0] * scale}
              y2={markupDraft.end[1] * scale}
              stroke={markupColor}
              strokeWidth={markupWidth * scale}
              strokeLinecap="round"
            />
          )}
          {markupDraft.kind === "draw" && (
            <polyline
              fill="none"
              stroke={markupColor}
              strokeWidth={markupWidth * scale}
              strokeLinecap="round"
              strokeLinejoin="round"
              points={markupDraft.points.map((p) => `${p[0] * scale},${p[1] * scale}`).join(" ")}
            />
          )}
        </svg>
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
            title="Click to edit text directly (click outside to auto-save, Esc to cancel)"
          />
        ))}

      {/* Inline direct text editor (auto-saves on outside click or Ctrl+Enter) */}
      {textEditor && (
        <div
          ref={editorWrapRef}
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
              title="Cancel (Esc)"
            >
              <X size={13} />
            </button>
          </div>

          <textarea
            className="inline-textarea"
            autoFocus
            placeholder="Type text... (click outside or Ctrl+Enter to save)"
            value={textEditor.text}
            onChange={(e) => setTextEditor({ ...textEditor, text: e.target.value })}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                e.preventDefault();
                commitTextEdit(false);
              } else if (e.key === "Escape") {
                e.preventDefault();
                setTextEditor(null);
              }
            }}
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

      {/* Editable image / signature objects overlay */}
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
              title="Click to drag, resize (auto-saves on release), replace, or press Delete"
            />
          );
        })}

      {/* Active selected image/signature object (auto-applies on mouseup!) */}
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
              title="Delete object (Delete key)"
            >
              <Trash2 size={13} /> Delete
            </button>
            <button
              className="btn sm"
              disabled={saving}
              onClick={() => setSelectedObj(null)}
              title="Deselect (Esc)"
            >
              <X size={13} />
            </button>
          </div>
          <div
            className="resize-handle"
            title="Drag corner to resize (auto-saves on release)"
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

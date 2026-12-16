import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUpRight,
  BoxSelect,
  Download,
  FilePlus,
  FileUp,
  FolderOpen,
  Hand,
  Highlighter,
  ImagePlus,
  Minimize2,
  Pencil,
  PenTool,
  Plus,
  Redo2,
  RefreshCw,
  RotateCw,
  ScanText,
  Scissors,
  Search,
  Square,
  Trash2,
  Type,
  Undo2,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import {
  addBlankPage,
  closeDoc,
  createBlankPdf,
  deletePages,
  downloadUrl,
  extractPages,
  mergePdf,
  redoDoc,
  reorderPages,
  rotatePages,
  searchDoc,
  undoDoc,
  uploadPdf,
} from "./api";
import { ConvertModal } from "./components/ConvertModal";
import { ExtractModal } from "./components/ExtractModal";
import { OcrModal } from "./components/OcrModal";
import { PageCanvas } from "./components/PageCanvas";
import { SignatureModal } from "./components/SignatureModal";
import { ThumbnailSidebar } from "./components/ThumbnailSidebar";
import { DocInfo, SearchMatch, ToolMode } from "./types";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

const TOOL_HINTS: Record<ToolMode, string> = {
  view: "Scroll, zoom, search, or drag thumbnails in the sidebar to reorder pages.",
  "edit-text": "Click any text block to edit — click outside (or Ctrl+Enter) to auto-save, Esc to cancel.",
  "add-text": "Click anywhere on a page to add text — drag Move handle, click outside to auto-save.",
  "edit-object": "Click any image or signature — drag/resize auto-saves on release, Delete key removes.",
  "add-image": "Click anywhere on a page to insert an image or logo.",
  sign: "Click anywhere on a page to stamp your signature (then drag or resize anytime).",
  highlight: "Drag over text or areas to highlight — auto-saves on release (Ctrl+Z to undo).",
  draw: "Click and drag to draw freehand — auto-saves on release (Ctrl+Z to undo).",
  rect: "Click and drag to draw a rectangle — auto-saves on release (Ctrl+Z to undo).",
  arrow: "Click and drag to draw an arrow — auto-saves on release (Ctrl+Z to undo).",
  line: "Click and drag to draw a straight line — auto-saves on release (Ctrl+Z to undo).",
};

export const App: React.FC = () => {
  const [docs, setDocs] = useState<DocInfo[]>([]);
  const [activeDocId, setActiveDocId] = useState<string | null>(null);
  const [toolMode, setToolMode] = useState<ToolMode>("view");
  const [zoom, setZoom] = useState<number>(100);
  const [selectedPages, setSelectedPages] = useState<Set<number>>(new Set([0]));
  const [lastSelectedPage, setLastSelectedPage] = useState<number>(0);
  const [activePage, setActivePage] = useState<number>(0);
  const [jumpInput, setJumpInput] = useState<string>("1");

  const [searchQuery, setSearchQuery] = useState<string>("");
  const [searchMatches, setSearchMatches] = useState<SearchMatch[]>([]);
  const [toast, setToast] = useState<{ msg: string; error?: boolean } | null>(null);
  const [showSignModal, setShowSignModal] = useState(false);
  const [showExtractModal, setShowExtractModal] = useState(false);
  const [showOcrModal, setShowOcrModal] = useState(false);
  const [showConvertModal, setShowConvertModal] = useState(false);
  const [pendingSignature, setPendingSignature] = useState<File | null>(null);
  const [markupColor, setMarkupColor] = useState<string>("#facc15");
  const [markupWidth, setMarkupWidth] = useState<number>(2.5);

  const isMarkupMode =
    toolMode === "highlight" ||
    toolMode === "draw" ||
    toolMode === "rect" ||
    toolMode === "arrow" ||
    toolMode === "line";

  const openInputRef = useRef<HTMLInputElement | null>(null);
  const mergeInputRef = useRef<HTMLInputElement | null>(null);
  const pageRefs = useRef<Map<number, HTMLDivElement>>(new Map());

  const activeDoc = useMemo(
    () => docs.find((d) => d.doc_id === activeDocId) ?? null,
    [docs, activeDocId]
  );

  const showToast = useCallback((msg: string, error = false) => {
    setToast({ msg, error });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3200);
    return () => clearTimeout(t);
  }, [toast]);

  const updateDocInList = useCallback(
    (updated: DocInfo, msg?: string) => {
      setDocs((prev) => prev.map((d) => (d.doc_id === updated.doc_id ? updated : d)));
      setSelectedPages((prev) => {
        const next = new Set<number>();
        prev.forEach((p) => {
          if (p < updated.page_count) next.add(p);
        });
        if (next.size === 0 && updated.page_count > 0) next.add(0);
        return next;
      });
      if (msg) showToast(msg);
    },
    [showToast]
  );

  const handleOpenFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    for (const file of Array.from(files)) {
      try {
        const info = await uploadPdf(file);
        setDocs((prev) => [...prev, info]);
        setActiveDocId(info.doc_id);
        setSelectedPages(new Set([0]));
        setActivePage(0);
        setJumpInput("1");
        setSearchMatches([]);
        showToast(`Opened ${info.filename} (${info.page_count} pages)`);
      } catch (err) {
        showToast((err as Error).message, true);
      }
    }
  };

  const handleCreateBlank = async () => {
    try {
      const info = await createBlankPdf(`Document_${docs.length + 1}.pdf`);
      setDocs((prev) => [...prev, info]);
      setActiveDocId(info.doc_id);
      setSelectedPages(new Set([0]));
      setActivePage(0);
      setJumpInput("1");
      showToast("Created new blank PDF");
    } catch (err) {
      showToast((err as Error).message, true);
    }
  };

  const handleCloseTab = async (docId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    await closeDoc(docId).catch(() => {});
    setDocs((prev) => {
      const next = prev.filter((d) => d.doc_id !== docId);
      if (activeDocId === docId) {
        setActiveDocId(next.length > 0 ? next[next.length - 1].doc_id : null);
      }
      return next;
    });
  };

  const handleMergeFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !activeDoc) return;
    try {
      const updated = await mergePdf(activeDoc.doc_id, file);
      updateDocInList(updated, `Merged ${file.name} (${updated.page_count} pages total)`);
    } catch (err) {
      showToast((err as Error).message, true);
    }
  };

  const handleExtractPagesList = async (pagesToExtract: number[]) => {
    if (!activeDoc || pagesToExtract.length === 0) return;
    try {
      const blob = await extractPages(activeDoc.doc_id, pagesToExtract);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${activeDoc.filename.replace(/\.pdf$/i, "")}_extracted_${pagesToExtract.length}p.pdf`;
      a.click();
      URL.revokeObjectURL(url);
      showToast(`Extracted ${pagesToExtract.length} page(s)`);
    } catch (err) {
      showToast((err as Error).message, true);
    }
  };

  const handleAddBlank = async () => {
    if (!activeDoc) return;
    try {
      const updated = await addBlankPage(activeDoc.doc_id, activePage + 1);
      updateDocInList(updated, `Inserted blank page at #${activePage + 2}`);
    } catch (err) {
      showToast((err as Error).message, true);
    }
  };

  const handleRotateSelected = async () => {
    if (!activeDoc || selectedPages.size === 0) return;
    const pages = Array.from(selectedPages);
    try {
      const updated = await rotatePages(activeDoc.doc_id, pages, 90);
      updateDocInList(updated, `Rotated ${pages.length} page(s)`);
    } catch (err) {
      showToast((err as Error).message, true);
    }
  };

  const handleDeleteSelected = async () => {
    if (!activeDoc || selectedPages.size === 0) return;
    if (selectedPages.size >= activeDoc.page_count) {
      showToast("Cannot delete all pages in a document", true);
      return;
    }
    const pages = Array.from(selectedPages);
    try {
      const updated = await deletePages(activeDoc.doc_id, pages);
      updateDocInList(updated, `Deleted ${pages.length} page(s)`);
    } catch (err) {
      showToast((err as Error).message, true);
    }
  };

  const handleReorder = async (fromIndex: number, toIndex: number) => {
    if (!activeDoc) return;
    const order = activeDoc.pages.map((p) => p.index);
    const [moved] = order.splice(fromIndex, 1);
    order.splice(toIndex, 0, moved);
    try {
      const updated = await reorderPages(activeDoc.doc_id, order);
      updateDocInList(updated, `Moved page ${fromIndex + 1} → ${toIndex + 1}`);
    } catch (err) {
      showToast((err as Error).message, true);
    }
  };

  const handleUndo = useCallback(async () => {
    if (!activeDoc || !activeDoc.can_undo) return;
    try {
      const updated = await undoDoc(activeDoc.doc_id);
      updateDocInList(updated, "Undid last change");
    } catch (err) {
      showToast((err as Error).message, true);
    }
  }, [activeDoc, updateDocInList, showToast]);

  const handleRedo = useCallback(async () => {
    if (!activeDoc || !activeDoc.can_redo) return;
    try {
      const updated = await redoDoc(activeDoc.doc_id);
      updateDocInList(updated, "Redid change");
    } catch (err) {
      showToast((err as Error).message, true);
    }
  }, [activeDoc, updateDocInList, showToast]);

  // Keyboard shortcuts: Ctrl+Z / Ctrl+Y
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && !e.shiftKey) {
        if ((e.target as HTMLElement)?.tagName === "TEXTAREA") return;
        e.preventDefault();
        handleUndo();
      } else if (
        ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") ||
        ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "z")
      ) {
        if ((e.target as HTMLElement)?.tagName === "TEXTAREA") return;
        e.preventDefault();
        handleRedo();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [handleUndo, handleRedo]);

  const handleSelectPage = (index: number, e: React.MouseEvent) => {
    if (e.shiftKey) {
      const start = Math.min(lastSelectedPage, index);
      const end = Math.max(lastSelectedPage, index);
      const next = new Set<number>(selectedPages);
      for (let i = start; i <= end; i++) next.add(i);
      setSelectedPages(next);
    } else if (e.ctrlKey || e.metaKey) {
      const next = new Set<number>(selectedPages);
      if (next.has(index)) {
        if (next.size > 1) next.delete(index);
      } else {
        next.add(index);
      }
      setSelectedPages(next);
      setLastSelectedPage(index);
    } else {
      setSelectedPages(new Set([index]));
      setLastSelectedPage(index);
    }
  };

  const jumpToPage = useCallback((index: number) => {
    const el = pageRefs.current.get(index);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "start" });
      setActivePage(index);
      setJumpInput(String(index + 1));
    }
  }, []);

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeDoc) return;
    if (!searchQuery.trim()) {
      setSearchMatches([]);
      return;
    }
    try {
      const matches = await searchDoc(activeDoc.doc_id, searchQuery);
      setSearchMatches(matches);
      if (matches.length > 0) {
        jumpToPage(matches[0].page_index);
        const total = matches.reduce((sum, m) => sum + m.count, 0);
        showToast(`Found ${total} match(es) across ${matches.length} page(s)`);
      } else {
        showToast("No matches found");
      }
    } catch (err) {
      showToast((err as Error).message, true);
    }
  };

  const searchRectsByPage = useMemo(() => {
    const map = new Map<number, [number, number, number, number][]>();
    for (const m of searchMatches) {
      map.set(m.page_index, m.rects);
    }
    return map;
  }, [searchMatches]);

  const registerPageRef = useCallback((idx: number, el: HTMLDivElement | null) => {
    if (el) pageRefs.current.set(idx, el);
    else pageRefs.current.delete(idx);
  }, []);

  const handlePageVisible = useCallback((idx: number) => {
    setActivePage(idx);
    setJumpInput(String(idx + 1));
  }, []);

  return (
    <div
      className="studio-root"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        if (e.dataTransfer.files?.length) {
          handleOpenFiles(e.dataTransfer.files);
        }
      }}
    >
      {/* Top Multi-Document Tab Bar */}
      <header className="tabs-bar">
        <div className="brand-pill">
          <img src="/logo.png" alt="Yogesh's PDF Studio" className="brand-logo-img" />
          <span className="brand-name">Yogesh's PDF Studio</span>
          <span className="pro-badge">PRO</span>
        </div>

        {docs.map((doc) => (
          <div
            key={doc.doc_id}
            className={`doc-tab ${doc.doc_id === activeDocId ? "active" : ""}`}
            onClick={() => {
              setActiveDocId(doc.doc_id);
              setSelectedPages(new Set([0]));
              setActivePage(0);
              setJumpInput("1");
              setSearchMatches([]);
            }}
          >
            <span className="doc-tab-name" title={doc.filename}>
              {doc.filename}
            </span>
            <button
              className="tab-close"
              onClick={(e) => handleCloseTab(doc.doc_id, e)}
              title="Close tab"
            >
              <X size={13} />
            </button>
          </div>
        ))}

        <button className="btn sm" onClick={() => openInputRef.current?.click()} title="Open PDF">
          <Plus size={14} />
        </button>
      </header>

      {/* PDF-XChange Pro-Style Labeled Ribbon Toolbar */}
      <div className="ribbon">
        {/* File Group */}
        <div className="ribbon-section">
          <div className="ribbon-controls">
            <button className="btn-pro primary" onClick={() => openInputRef.current?.click()}>
              <FolderOpen size={17} />
              <span>Open</span>
            </button>
            <button className="btn-pro" onClick={handleCreateBlank} title="New blank PDF">
              <FilePlus size={17} />
              <span>New</span>
            </button>
            <button
              className="btn-pro"
              disabled={!activeDoc}
              onClick={() => activeDoc && window.open(downloadUrl(activeDoc.doc_id, false), "_blank")}
              title="Save / Download edited PDF"
            >
              <Download size={17} />
              <span>Save</span>
            </button>
            <button
              className="btn-pro"
              disabled={!activeDoc}
              onClick={() => activeDoc && window.open(downloadUrl(activeDoc.doc_id, true), "_blank")}
              title="Save compressed & optimized PDF"
            >
              <Minimize2 size={17} />
              <span>Compress</span>
            </button>
          </div>
          <div className="ribbon-label">File</div>
        </div>

        {/* History Group */}
        <div className="ribbon-section">
          <div className="ribbon-controls">
            <button
              className="btn-pro"
              disabled={!activeDoc?.can_undo}
              onClick={handleUndo}
              title="Undo (Ctrl+Z)"
            >
              <Undo2 size={16} />
              <span>Undo</span>
            </button>
            <button
              className="btn-pro"
              disabled={!activeDoc?.can_redo}
              onClick={handleRedo}
              title="Redo (Ctrl+Y)"
            >
              <Redo2 size={16} />
              <span>Redo</span>
            </button>
          </div>
          <div className="ribbon-label">History</div>
        </div>

        {/* Editing & Sign Tools Group */}
        <div className="ribbon-section">
          <div className="ribbon-controls">
            <button
              className={`btn-pro ${toolMode === "view" ? "active" : ""}`}
              onClick={() => setToolMode("view")}
              title="View / Scroll Mode"
            >
              <Hand size={17} />
              <span>Hand</span>
            </button>
            <button
              className={`btn-pro ${toolMode === "edit-text" ? "active" : ""}`}
              disabled={!activeDoc}
              onClick={() => setToolMode("edit-text")}
              title="Edit existing PDF text directly"
            >
              <Type size={17} />
              <span>Edit Text</span>
            </button>
            <button
              className={`btn-pro ${toolMode === "add-text" ? "active" : ""}`}
              disabled={!activeDoc}
              onClick={() => setToolMode("add-text")}
              title="Add new text box"
            >
              <Plus size={17} />
              <span>Add Text</span>
            </button>
            <button
              className={`btn-pro ${toolMode === "edit-object" ? "active" : ""}`}
              disabled={!activeDoc}
              onClick={() => setToolMode("edit-object")}
              title="Move, resize, replace or delete images & objects"
            >
              <BoxSelect size={17} />
              <span>Objects</span>
            </button>
            <button
              className={`btn-pro ${toolMode === "add-image" ? "active" : ""}`}
              disabled={!activeDoc}
              onClick={() => setToolMode("add-image")}
              title="Insert an image or logo"
            >
              <ImagePlus size={17} />
              <span>Image</span>
            </button>
            <button
              className={`btn-pro ${toolMode === "sign" ? "active" : ""}`}
              disabled={!activeDoc}
              onClick={() => setShowSignModal(true)}
              title="Draw, type, or upload your signature and stamp it on the PDF"
            >
              <PenTool size={17} />
              <span>Sign</span>
            </button>
          </div>
          <div className="ribbon-label">Edit &amp; Sign</div>
        </div>

        {/* Markup Group */}
        <div className="ribbon-section">
          <div className="ribbon-controls">
            <button
              className={`btn-pro ${toolMode === "highlight" ? "active" : ""}`}
              disabled={!activeDoc}
              onClick={() => {
                setMarkupColor("#facc15");
                setToolMode("highlight");
              }}
              title="Highlight text or areas"
            >
              <Highlighter size={17} />
              <span>Highlight</span>
            </button>
            <button
              className={`btn-pro ${toolMode === "draw" ? "active" : ""}`}
              disabled={!activeDoc}
              onClick={() => {
                if (markupColor === "#facc15") setMarkupColor("#ef4444");
                setToolMode("draw");
              }}
              title="Freehand pen draw"
            >
              <Pencil size={17} />
              <span>Draw</span>
            </button>
            <button
              className={`btn-pro ${toolMode === "rect" ? "active" : ""}`}
              disabled={!activeDoc}
              onClick={() => {
                if (markupColor === "#facc15") setMarkupColor("#ef4444");
                setToolMode("rect");
              }}
              title="Draw rectangle box"
            >
              <Square size={17} />
              <span>Box</span>
            </button>
            <button
              className={`btn-pro ${toolMode === "arrow" ? "active" : ""}`}
              disabled={!activeDoc}
              onClick={() => {
                if (markupColor === "#facc15") setMarkupColor("#ef4444");
                setToolMode("arrow");
              }}
              title="Draw arrow callout"
            >
              <ArrowUpRight size={17} />
              <span>Arrow</span>
            </button>
          </div>
          <div className="ribbon-label">Markup</div>
        </div>

        {/* OCR & Convert Group */}
        <div className="ribbon-section">
          <div className="ribbon-controls">
            <button
              className="btn-pro"
              disabled={!activeDoc}
              onClick={() => setShowOcrModal(true)}
              title="Offline AI OCR (RapidOCR) — make scanned PDFs searchable & editable"
            >
              <ScanText size={17} color="#38bdf8" />
              <span>OCR</span>
            </button>
            <button
              className="btn-pro"
              onClick={() => setShowConvertModal(true)}
              title="Convert PDF to Word, Excel, PNG/JPG, or Images to PDF"
            >
              <RefreshCw size={17} color="#34d399" />
              <span>Convert</span>
            </button>
          </div>
          <div className="ribbon-label">AI &amp; Convert</div>
        </div>

        {/* Page Actions Group */}
        <div className="ribbon-section">
          <div className="ribbon-controls">
            <button
              className="btn-pro"
              disabled={!activeDoc}
              onClick={() => mergeInputRef.current?.click()}
              title="Merge another PDF into this document"
            >
              <FileUp size={17} />
              <span>Merge</span>
            </button>
            <button
              className="btn-pro"
              disabled={!activeDoc}
              onClick={() => setShowExtractModal(true)}
              title="Extract custom page ranges (e.g. 1-3, 5, 8-12)"
            >
              <Scissors size={17} />
              <span>Extract</span>
            </button>
            <button
              className="btn-pro"
              disabled={!activeDoc || selectedPages.size === 0}
              onClick={handleRotateSelected}
              title="Rotate selected pages 90°"
            >
              <RotateCw size={17} />
              <span>Rotate</span>
            </button>
            <button
              className="btn-pro danger"
              disabled={!activeDoc || selectedPages.size === 0 || selectedPages.size >= activeDoc.page_count}
              onClick={handleDeleteSelected}
              title="Delete selected pages"
            >
              <Trash2 size={17} />
              <span>Delete</span>
            </button>
          </div>
          <div className="ribbon-label">Organize Pages</div>
        </div>

        {/* Zoom, Page Jump & Search Group */}
        <div className="ribbon-section" style={{ borderRight: "none" }}>
          <div className="ribbon-controls" style={{ gap: 6 }}>
            <div className="zoom-pill">
              <button
                className="btn sm"
                disabled={!activeDoc}
                onClick={() => setZoom((z) => Math.max(40, z - 15))}
                title="Zoom Out"
              >
                <ZoomOut size={13} />
              </button>
              <span style={{ minWidth: 40, textAlign: "center", fontSize: 12, fontWeight: 500 }}>
                {zoom}%
              </span>
              <button
                className="btn sm"
                disabled={!activeDoc}
                onClick={() => setZoom((z) => Math.min(250, z + 15))}
                title="Zoom In"
              >
                <ZoomIn size={13} />
              </button>
            </div>

            {activeDoc && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const n = Number(jumpInput);
                  if (!Number.isNaN(n) && n >= 1 && n <= activeDoc.page_count) {
                    jumpToPage(n - 1);
                  }
                }}
                style={{ display: "flex", alignItems: "center", gap: 4 }}
              >
                <input
                  className="page-jump-input"
                  value={jumpInput}
                  onChange={(e) => setJumpInput(e.target.value)}
                  title="Jump to page number"
                />
                <span style={{ color: "var(--text-muted)", fontSize: 12 }}>
                  / {activeDoc.page_count}
                </span>
              </form>
            )}

            {activeDoc && (
              <form className="search-box" onSubmit={handleSearch}>
                <Search size={13} color="#94a0b4" />
                <input
                  placeholder="Find text..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
                {searchQuery && (
                  <button
                    type="button"
                    className="tab-close"
                    onClick={() => {
                      setSearchQuery("");
                      setSearchMatches([]);
                    }}
                  >
                    <X size={12} />
                  </button>
                )}
              </form>
            )}
          </div>
          <div className="ribbon-label">View &amp; Search</div>
        </div>
      </div>

      {/* Contextual Markup Style Bar */}
      {activeDoc && isMarkupMode && (
        <div className="markup-subbar">
          <span style={{ fontSize: 11.5, color: "var(--text-muted)", fontWeight: 600 }}>
            Markup Style:
          </span>
          {["#facc15", "#ef4444", "#2563eb", "#10b981", "#f472b6", "#0f172a"].map((c) => (
            <button
              key={c}
              className={`color-swatch ${markupColor === c ? "selected" : ""}`}
              style={{ background: c }}
              onClick={() => setMarkupColor(c)}
              title={c}
            />
          ))}
          {toolMode !== "highlight" && (
            <label style={{ display: "flex", alignItems: "center", gap: 6, marginLeft: 10, fontSize: 11.5, color: "var(--text-muted)" }}>
              Width:
              <input
                type="range"
                min={1}
                max={8}
                step={0.5}
                value={markupWidth}
                onChange={(e) => setMarkupWidth(Number(e.target.value))}
                style={{ width: 80 }}
              />
              <span>{markupWidth}pt</span>
            </label>
          )}
        </div>
      )}

      {/* Main Content Area */}
      {activeDoc ? (
        <div className="workspace">
          <ThumbnailSidebar
            doc={activeDoc}
            selectedPages={selectedPages}
            activePage={activePage}
            onSelectPage={handleSelectPage}
            onJumpToPage={jumpToPage}
            onReorder={handleReorder}
            onAddBlank={handleAddBlank}
            onMergeClick={() => mergeInputRef.current?.click()}
            onExtractSelected={() => setShowExtractModal(true)}
            onRotateSelected={handleRotateSelected}
            onDeleteSelected={handleDeleteSelected}
          />

          <main className="viewport">
            {activeDoc.pages.map((page) => (
              <PageCanvas
                key={`${activeDoc.doc_id}-${page.index}`}
                docId={activeDoc.doc_id}
                version={activeDoc.version}
                page={page}
                zoom={zoom}
                toolMode={toolMode}
                markupColor={markupColor}
                markupWidth={markupWidth}
                pendingSignature={pendingSignature}
                searchRects={searchRectsByPage.get(page.index) ?? []}
                onDocUpdated={updateDocInList}
                onError={(msg) => showToast(msg, true)}
                onToolModeChange={setToolMode}
                onVisible={handlePageVisible}
                registerRef={registerPageRef}
              />
            ))}
          </main>
        </div>
      ) : (
        <div className="empty-state">
          <div className="drop-card">
            <img src="/logo.png" alt="Yogesh's PDF Studio" className="hero-logo-img" />
            <h1>Yogesh's PDF Studio</h1>
            <p className="hero-subtitle">
              Drop any PDF here (even 100+ pages) to edit text directly, move or replace images,
              sign documents, merge, reorder, and extract custom page ranges — 100% local &amp; private.
            </p>
            <div className="drop-actions">
              <button className="btn primary lg" onClick={() => openInputRef.current?.click()}>
                <FolderOpen size={16} /> Open PDF File
              </button>
              <button className="btn lg subtle" onClick={handleCreateBlank}>
                <FilePlus size={16} /> New Blank PDF
              </button>
            </div>
            <div className="feature-pills">
              <span>Offline AI OCR</span>
              <span>PDF → Word &amp; Excel</span>
              <span>Direct Text Edit</span>
              <span>Highlight &amp; Draw</span>
              <span>Digital Sign Pad</span>
              <span>100+ Page Engine</span>
            </div>
          </div>
        </div>
      )}

      {/* Status Bar */}
      <footer className="status-bar">
        <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span className="engine-dot" />
          {TOOL_HINTS[toolMode]}
        </span>
        <span>
          {activeDoc
            ? `${activeDoc.filename} • ${activeDoc.page_count} page(s) • ${formatBytes(
                activeDoc.file_size
              )} • v${activeDoc.version}`
            : "Yogesh's PDF Studio PRO • Native C MuPDF Engine"}
        </span>
      </footer>

      {toast && <div className={`toast ${toast.error ? "error" : ""}`}>{toast.msg}</div>}

      {showSignModal && (
        <SignatureModal
          onConfirm={(sigFile) => {
            setPendingSignature(sigFile);
            setShowSignModal(false);
            setToolMode("sign");
            showToast("Click anywhere on a page to place your signature");
          }}
          onClose={() => setShowSignModal(false)}
        />
      )}

      {showExtractModal && activeDoc && (
        <ExtractModal
          pageCount={activeDoc.page_count}
          selectedPages={selectedPages}
          activePage={activePage}
          onExtract={handleExtractPagesList}
          onClose={() => setShowExtractModal(false)}
        />
      )}

      {showOcrModal && activeDoc && (
        <OcrModal
          doc={activeDoc}
          activePage={activePage}
          onDocUpdated={updateDocInList}
          onError={(msg) => showToast(msg, true)}
          onClose={() => setShowOcrModal(false)}
        />
      )}

      {showConvertModal && (
        <ConvertModal
          doc={activeDoc}
          onNewDocOpened={(info, msg) => {
            setDocs((prev) => [...prev, info]);
            setActiveDocId(info.doc_id);
            setSelectedPages(new Set([0]));
            setActivePage(0);
            setJumpInput("1");
            setSearchMatches([]);
            showToast(msg);
          }}
          onError={(msg) => showToast(msg, true)}
          onClose={() => setShowConvertModal(false)}
        />
      )}

      <input
        ref={openInputRef}
        type="file"
        accept="application/pdf,.pdf"
        multiple
        style={{ display: "none" }}
        onChange={(e) => {
          handleOpenFiles(e.target.files);
          e.target.value = "";
        }}
      />
      <input
        ref={mergeInputRef}
        type="file"
        accept="application/pdf,.pdf"
        style={{ display: "none" }}
        onChange={handleMergeFile}
      />
    </div>
  );
};

import React, { useEffect, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  FilePlus2,
  FileUp,
  RotateCw,
  Scissors,
  Trash2,
} from "lucide-react";
import { pageThumbUrl } from "../api";
import { DocInfo, PageMeta } from "../types";

interface Props {
  doc: DocInfo;
  selectedPages: Set<number>;
  activePage: number;
  onSelectPage: (index: number, e: React.MouseEvent) => void;
  onJumpToPage: (index: number) => void;
  onReorder: (fromIndex: number, toIndex: number) => void;
  onAddBlank: () => void;
  onMergeClick: () => void;
  onExtractSelected: () => void;
  onRotateSelected: () => void;
  onDeleteSelected: () => void;
}

const ThumbItem: React.FC<{
  docId: string;
  version: number;
  page: PageMeta;
  selected: boolean;
  isDragging: boolean;
  isDragOver: boolean;
  onClick: (e: React.MouseEvent) => void;
  onDragStart: (e: React.DragEvent) => void;
  onDragOver: (e: React.DragEvent) => void;
  onDrop: (e: React.DragEvent) => void;
  onDragEnd: () => void;
}> = ({
  docId,
  version,
  page,
  selected,
  isDragging,
  isDragOver,
  onClick,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
}) => {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const obs = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) setVisible(true);
      },
      { rootMargin: "300px 0px" }
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  const aspectRatio = page.height / Math.max(page.width, 1);
  const estHeight = Math.round(140 * aspectRatio);

  return (
    <div
      ref={ref}
      className={`thumb-card ${selected ? "selected" : ""} ${
        isDragOver ? "drag-over" : ""
      } ${isDragging ? "dragging" : ""}`}
      draggable
      onClick={onClick}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDrop={onDrop}
      onDragEnd={onDragEnd}
      title={`Page ${page.index + 1} — Drag to reorder, Ctrl/Shift+Click to multi-select`}
    >
      <div className="thumb-img-wrap" style={{ minHeight: `${estHeight}px` }}>
        {visible ? (
          <img
            src={pageThumbUrl(docId, page.index, version, 160)}
            alt={`Page ${page.index + 1}`}
            loading="lazy"
            draggable={false}
          />
        ) : (
          <span style={{ color: "#94a3b8", fontSize: 11 }}>p.{page.index + 1}</span>
        )}
      </div>
      <div className="thumb-label">Page {page.index + 1}</div>
    </div>
  );
};

export const ThumbnailSidebar: React.FC<Props> = ({
  doc,
  selectedPages,
  activePage,
  onSelectPage,
  onJumpToPage,
  onReorder,
  onAddBlank,
  onMergeClick,
  onExtractSelected,
  onRotateSelected,
  onDeleteSelected,
}) => {
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [dragOver, setDragOver] = useState<number | null>(null);
  const [moveTargetInput, setMoveTargetInput] = useState<string>("");

  const selCount = selectedPages.size;
  const singleSelected = selCount === 1 ? Array.from(selectedPages)[0] : activePage;

  const handleMoveToNumber = (e: React.FormEvent) => {
    e.preventDefault();
    const targetNum = Number(moveTargetInput);
    if (
      Number.isNaN(targetNum) ||
      targetNum < 1 ||
      targetNum > doc.page_count ||
      targetNum - 1 === singleSelected
    ) {
      return;
    }
    onReorder(singleSelected, targetNum - 1);
    setMoveTargetInput("");
  };

  return (
    <aside className="sidebar">
      <div className="sidebar-header">
        <div className="sidebar-title-row">
          <span>Pages ({doc.page_count})</span>
          <span>{selCount > 0 ? `${selCount} sel` : `p.${activePage + 1}`}</span>
        </div>
        <div className="sidebar-actions">
          <button className="btn sm" onClick={onAddBlank} title="Add blank page after current">
            <FilePlus2 size={13} /> Add
          </button>
          <button className="btn sm" onClick={onMergeClick} title="Merge another PDF">
            <FileUp size={13} /> Merge
          </button>
          <button className="btn sm" onClick={onExtractSelected} title="Extract custom pages">
            <Scissors size={13} /> Extract
          </button>
          <button
            className="btn sm"
            onClick={onRotateSelected}
            disabled={selCount === 0}
            title="Rotate selected pages 90° clockwise"
          >
            <RotateCw size={13} />
          </button>
          <button
            className="btn sm danger"
            onClick={onDeleteSelected}
            disabled={selCount === 0 || selCount >= doc.page_count}
            title="Delete selected pages"
          >
            <Trash2 size={13} />
          </button>
        </div>

        {/* Fast Page Reorder Controls (works great even on 100+ page PDFs) */}
        {doc.page_count > 1 && (
          <div className="move-page-bar">
            <button
              className="btn sm"
              disabled={singleSelected <= 0}
              onClick={() => onReorder(singleSelected, singleSelected - 1)}
              title="Move page up"
            >
              <ArrowUp size={12} />
            </button>
            <button
              className="btn sm"
              disabled={singleSelected >= doc.page_count - 1}
              onClick={() => onReorder(singleSelected, singleSelected + 1)}
              title="Move page down"
            >
              <ArrowDown size={12} />
            </button>
            <form onSubmit={handleMoveToNumber} style={{ display: "flex", gap: 4, flex: 1 }}>
              <input
                className="page-jump-input"
                style={{ width: "100%", textAlign: "left", paddingLeft: 6 }}
                placeholder={`Move p.${singleSelected + 1} → #`}
                value={moveTargetInput}
                onChange={(e) => setMoveTargetInput(e.target.value)}
                title="Type target page number (e.g. 1 or last) and press Enter"
              />
            </form>
          </div>
        )}
      </div>

      <div className="thumb-list">
        {doc.pages.map((page) => (
          <ThumbItem
            key={`${doc.doc_id}-${page.index}`}
            docId={doc.doc_id}
            version={doc.version}
            page={page}
            selected={selectedPages.has(page.index)}
            isDragging={dragFrom === page.index}
            isDragOver={dragOver === page.index && dragFrom !== page.index}
            onClick={(e) => {
              onSelectPage(page.index, e);
              if (!e.ctrlKey && !e.metaKey && !e.shiftKey) {
                onJumpToPage(page.index);
              }
            }}
            onDragStart={(e) => {
              e.dataTransfer.setData("text/plain", String(page.index));
              e.dataTransfer.effectAllowed = "move";
              setDragFrom(page.index);
            }}
            onDragOver={(e) => {
              e.preventDefault();
              e.dataTransfer.dropEffect = "move";
              if (dragOver !== page.index) setDragOver(page.index);
            }}
            onDrop={(e) => {
              e.preventDefault();
              const raw = e.dataTransfer.getData("text/plain");
              const fromIdx = raw !== "" ? Number(raw) : dragFrom;
              if (fromIdx !== null && !Number.isNaN(fromIdx) && fromIdx !== page.index) {
                onReorder(fromIdx, page.index);
              }
              setDragFrom(null);
              setDragOver(null);
            }}
            onDragEnd={() => {
              setDragFrom(null);
              setDragOver(null);
            }}
          />
        ))}
      </div>
    </aside>
  );
};

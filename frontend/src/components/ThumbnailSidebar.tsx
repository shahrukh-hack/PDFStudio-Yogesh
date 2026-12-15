import React, { useEffect, useRef, useState } from "react";
import {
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
  isDragOver: boolean;
  onClick: (e: React.MouseEvent) => void;
  onDragStart: () => void;
  onDragOver: (e: React.DragEvent) => void;
  onDrop: () => void;
}> = ({
  docId,
  version,
  page,
  selected,
  isDragOver,
  onClick,
  onDragStart,
  onDragOver,
  onDrop,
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
      className={`thumb-card ${selected ? "selected" : ""} ${isDragOver ? "drag-over" : ""}`}
      draggable
      onClick={onClick}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDrop={onDrop}
      title={`Page ${page.index + 1} (Drag to reorder, Ctrl/Shift+Click to multi-select)`}
    >
      <div className="thumb-img-wrap" style={{ minHeight: `${estHeight}px` }}>
        {visible ? (
          <img
            src={pageThumbUrl(docId, page.index, version, 160)}
            alt={`Page ${page.index + 1}`}
            loading="lazy"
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

  const selCount = selectedPages.size;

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
          <button className="btn sm" onClick={onMergeClick} title="Merge another PDF into this document">
            <FileUp size={13} /> Merge
          </button>
          <button
            className="btn sm"
            onClick={onExtractSelected}
            disabled={selCount === 0}
            title="Extract selected pages to a new PDF"
          >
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
      </div>

      <div className="thumb-list">
        {doc.pages.map((page) => (
          <ThumbItem
            key={`${doc.doc_id}-${page.index}`}
            docId={doc.doc_id}
            version={doc.version}
            page={page}
            selected={selectedPages.has(page.index)}
            isDragOver={dragOver === page.index && dragFrom !== page.index}
            onClick={(e) => {
              onSelectPage(page.index, e);
              if (!e.ctrlKey && !e.metaKey && !e.shiftKey) {
                onJumpToPage(page.index);
              }
            }}
            onDragStart={() => setDragFrom(page.index)}
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(page.index);
            }}
            onDrop={() => {
              if (dragFrom !== null && dragFrom !== page.index) {
                onReorder(dragFrom, page.index);
              }
              setDragFrom(null);
              setDragOver(null);
            }}
          />
        ))}
      </div>
    </aside>
  );
};

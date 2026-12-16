export interface PageMeta {
  index: number;
  width: number;
  height: number;
  rotation: number;
}

export interface DocInfo {
  doc_id: string;
  filename: string;
  page_count: number;
  version: number;
  can_undo: boolean;
  can_redo: boolean;
  file_size: number;
  pages: PageMeta[];
}

export interface TextBlock {
  id: string;
  bbox: [number, number, number, number];
  text: string;
  font: string;
  font_family: "sans-serif" | "serif" | "monospace";
  size: number;
  color: string;
  bold: boolean;
  italic: boolean;
}

export interface ImageObject {
  id: string;
  xref: number;
  bbox: [number, number, number, number];
  width: number;
  height: number;
}

export interface PageElements {
  page_index: number;
  width: number;
  height: number;
  text_blocks: TextBlock[];
  images: ImageObject[];
}

export interface SearchMatch {
  page_index: number;
  count: number;
  rects: [number, number, number, number][];
}

export type ToolMode =
  | "view"
  | "edit-text"
  | "add-text"
  | "edit-object"
  | "add-image"
  | "sign"
  | "highlight"
  | "draw"
  | "rect"
  | "arrow"
  | "line";

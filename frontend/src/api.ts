import { DocInfo, PageElements, SearchMatch } from "./types";

const BASE = "/api";

async function handleJson<T>(res: Response): Promise<T> {
  if (!res.ok) {
    let msg = `Request failed (${res.status})`;
    try {
      const err = await res.json();
      if (err?.detail) msg = err.detail;
    } catch {
      // ignore
    }
    throw new Error(msg);
  }
  return res.json() as Promise<T>;
}

export function pageRenderUrl(docId: string, pageIndex: number, version: number, dpi = 144): string {
  return `${BASE}/docs/${docId}/pages/${pageIndex}/render?dpi=${dpi}&v=${version}`;
}

export function pageThumbUrl(docId: string, pageIndex: number, version: number, width = 160): string {
  return `${BASE}/docs/${docId}/pages/${pageIndex}/thumb?width=${width}&v=${version}`;
}

export function downloadUrl(docId: string, compress = false): string {
  return `${BASE}/docs/${docId}/download?compress=${compress ? "true" : "false"}`;
}

export async function uploadPdf(file: File): Promise<DocInfo> {
  const fd = new FormData();
  fd.append("file", file);
  const res = await fetch(`${BASE}/docs/upload`, { method: "POST", body: fd });
  return handleJson<DocInfo>(res);
}

export async function createBlankPdf(filename = "Untitled.pdf"): Promise<DocInfo> {
  const res = await fetch(`${BASE}/docs/new?filename=${encodeURIComponent(filename)}`, {
    method: "POST",
  });
  return handleJson<DocInfo>(res);
}

export async function closeDoc(docId: string): Promise<void> {
  await fetch(`${BASE}/docs/${docId}`, { method: "DELETE" });
}

export async function getPageElements(docId: string, pageIndex: number): Promise<PageElements> {
  const res = await fetch(`${BASE}/docs/${docId}/pages/${pageIndex}/elements`);
  return handleJson<PageElements>(res);
}

export async function editTextBlock(
  docId: string,
  pageIndex: number,
  payload: {
    old_bbox: [number, number, number, number];
    new_text: string;
    new_bbox?: [number, number, number, number];
    font_family: string;
    font_size: number;
    color_hex: string;
    bold: boolean;
    italic: boolean;
    align: string;
    bg_color: string;
  }
): Promise<DocInfo> {
  const res = await fetch(`${BASE}/docs/${docId}/pages/${pageIndex}/edit-text`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return handleJson<DocInfo>(res);
}

export async function addTextBox(
  docId: string,
  pageIndex: number,
  payload: {
    bbox: [number, number, number, number];
    text: string;
    font_family: string;
    font_size: number;
    color_hex: string;
    bold: boolean;
    italic: boolean;
    align: string;
  }
): Promise<DocInfo> {
  const res = await fetch(`${BASE}/docs/${docId}/pages/${pageIndex}/add-text`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return handleJson<DocInfo>(res);
}

export async function editObject(
  docId: string,
  pageIndex: number,
  payload: {
    action: "delete" | "move_resize";
    xref: number;
    old_bbox: [number, number, number, number];
    new_bbox?: [number, number, number, number];
  }
): Promise<DocInfo> {
  const res = await fetch(`${BASE}/docs/${docId}/pages/${pageIndex}/edit-object`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return handleJson<DocInfo>(res);
}

export async function replaceImageObject(
  docId: string,
  pageIndex: number,
  file: File,
  xref: number,
  bbox: [number, number, number, number]
): Promise<DocInfo> {
  const fd = new FormData();
  fd.append("file", file);
  fd.append("xref", String(xref));
  fd.append("x0", String(bbox[0]));
  fd.append("y0", String(bbox[1]));
  fd.append("x1", String(bbox[2]));
  fd.append("y1", String(bbox[3]));
  const res = await fetch(`${BASE}/docs/${docId}/pages/${pageIndex}/replace-image`, {
    method: "POST",
    body: fd,
  });
  return handleJson<DocInfo>(res);
}

export async function addImageObject(
  docId: string,
  pageIndex: number,
  file: File,
  bbox: [number, number, number, number]
): Promise<DocInfo> {
  const fd = new FormData();
  fd.append("file", file);
  fd.append("x0", String(bbox[0]));
  fd.append("y0", String(bbox[1]));
  fd.append("x1", String(bbox[2]));
  fd.append("y1", String(bbox[3]));
  const res = await fetch(`${BASE}/docs/${docId}/pages/${pageIndex}/add-image`, {
    method: "POST",
    body: fd,
  });
  return handleJson<DocInfo>(res);
}

export async function mergePdf(docId: string, file: File, insertAt?: number): Promise<DocInfo> {
  const fd = new FormData();
  fd.append("file", file);
  if (insertAt !== undefined) {
    fd.append("insert_at", String(insertAt));
  }
  const res = await fetch(`${BASE}/docs/${docId}/merge`, { method: "POST", body: fd });
  return handleJson<DocInfo>(res);
}

export async function extractPages(docId: string, pages: number[]): Promise<Blob> {
  const res = await fetch(`${BASE}/docs/${docId}/extract`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ pages }),
  });
  if (!res.ok) {
    throw new Error(`Extract failed (${res.status})`);
  }
  return res.blob();
}

export async function addBlankPage(docId: string, insertAt?: number): Promise<DocInfo> {
  const res = await fetch(`${BASE}/docs/${docId}/pages/add`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ insert_at: insertAt ?? null }),
  });
  return handleJson<DocInfo>(res);
}

export async function deletePages(docId: string, pages: number[]): Promise<DocInfo> {
  const res = await fetch(`${BASE}/docs/${docId}/pages/delete`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ pages }),
  });
  return handleJson<DocInfo>(res);
}

export async function rotatePages(docId: string, pages: number[], angle = 90): Promise<DocInfo> {
  const res = await fetch(`${BASE}/docs/${docId}/pages/rotate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ pages, angle }),
  });
  return handleJson<DocInfo>(res);
}

export async function reorderPages(docId: string, newOrder: number[]): Promise<DocInfo> {
  const res = await fetch(`${BASE}/docs/${docId}/pages/reorder`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ new_order: newOrder }),
  });
  return handleJson<DocInfo>(res);
}

export async function searchDoc(docId: string, query: string): Promise<SearchMatch[]> {
  const res = await fetch(`${BASE}/docs/${docId}/search?q=${encodeURIComponent(query)}`);
  const data = await handleJson<{ matches: SearchMatch[] }>(res);
  return data.matches;
}

export async function undoDoc(docId: string): Promise<DocInfo> {
  const res = await fetch(`${BASE}/docs/${docId}/undo`, { method: "POST" });
  return handleJson<DocInfo>(res);
}

export async function redoDoc(docId: string): Promise<DocInfo> {
  const res = await fetch(`${BASE}/docs/${docId}/redo`, { method: "POST" });
  return handleJson<DocInfo>(res);
}

export async function addMarkup(
  docId: string,
  pageIndex: number,
  payload: {
    kind: "highlight" | "rect" | "line" | "arrow" | "draw";
    color_hex: string;
    stroke_width: number;
    bbox?: [number, number, number, number];
    points?: [number, number][];
  }
): Promise<DocInfo> {
  const res = await fetch(`${BASE}/docs/${docId}/pages/${pageIndex}/markup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return handleJson<DocInfo>(res);
}

export async function runOcr(
  docId: string,
  pages: number[] | null = null,
  dpi = 180
): Promise<DocInfo & { ocr_stats?: { pages_processed: number; lines_detected: number } }> {
  const res = await fetch(`${BASE}/docs/${docId}/ocr`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ pages, dpi }),
  });
  return handleJson(res);
}

export function exportDocxUrl(docId: string): string {
  return `${BASE}/docs/${docId}/export/docx`;
}

export function exportXlsxUrl(docId: string): string {
  return `${BASE}/docs/${docId}/export/xlsx`;
}

export function exportImagesZipUrl(docId: string, fmt: "png" | "jpg" = "png", dpi = 150): string {
  return `${BASE}/docs/${docId}/export/images?fmt=${fmt}&dpi=${dpi}`;
}

export async function createPdfFromImages(files: File[]): Promise<DocInfo> {
  const fd = new FormData();
  for (const f of files) {
    fd.append("files", f);
  }
  const res = await fetch(`${BASE}/docs/from-images`, { method: "POST", body: fd });
  return handleJson<DocInfo>(res);
}

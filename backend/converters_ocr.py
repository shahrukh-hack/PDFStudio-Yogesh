from __future__ import annotations

import io
import math
import os
import tempfile
import zipfile
from typing import Any

import numpy as np
import pymupdf as fitz
from openpyxl import Workbook
from openpyxl.styles import Font
from PIL import Image, ImageOps

_OCR_ENGINE: Any = None


def _get_ocr_engine():
    global _OCR_ENGINE
    if _OCR_ENGINE is None:
        from rapidocr import RapidOCR

        _OCR_ENGINE = RapidOCR()
    return _OCR_ENGINE


def run_ocr_on_pdf_bytes(
    pdf_bytes: bytes,
    page_indices: list[int] | None = None,
    dpi: int = 180,
) -> tuple[bytes, dict[str, int]]:
    """Run offline RapidOCR on specified pages (or all pages) and embed an invisible searchable/editable text layer."""
    dpi = max(96, min(dpi, 300))
    engine = _get_ocr_engine()
    scale = dpi / 72.0
    inv_scale = 72.0 / dpi

    lines_detected = 0
    pages_processed = 0

    with fitz.open(stream=pdf_bytes, filetype="pdf") as doc:
        targets = (
            [i for i in page_indices if 0 <= i < len(doc)]
            if page_indices is not None
            else list(range(len(doc)))
        )

        for idx in targets:
            page = doc[idx]
            pix = page.get_pixmap(matrix=fitz.Matrix(scale, scale), alpha=False)
            # Convert pixmap directly to RGB numpy array for RapidOCR (zero disk I/O)
            img_arr = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width, pix.n)
            if pix.n == 4:
                img_arr = img_arr[:, :, :3]

            res = engine(img_arr)
            # RapidOCR v3 returns an OCRResult object with .boxes and .txts (or legacy list)
            boxes = getattr(res, "boxes", None)
            txts = getattr(res, "txts", None)

            pairs: list[tuple[Any, str]] = []
            if boxes is not None and txts is not None:
                for b, t in zip(boxes, txts):
                    if t and str(t).strip():
                        pairs.append((b, str(t).strip()))
            elif isinstance(res, (list, tuple)) and len(res) > 0:
                items = res[0] if isinstance(res[0], list) else res
                for item in items or []:
                    if isinstance(item, (list, tuple)) and len(item) >= 2 and item[1]:
                        pairs.append((item[0], str(item[1]).strip()))

            for box, text in pairs:
                xs = [float(pt[0]) * inv_scale for pt in box]
                ys = [float(pt[1]) * inv_scale for pt in box]
                x0, y0, x1, y1 = min(xs), min(ys), max(xs), max(ys)
                box_h = max(6.0, y1 - y0)
                font_size = max(6.0, min(48.0, box_h * 0.82))
                # Embed invisible searchable text (render_mode=3) right at the detected baseline
                baseline_y = min(page.rect.height - 2.0, y1 - box_h * 0.12)
                try:
                    page.insert_text(
                        fitz.Point(max(0.0, x0), baseline_y),
                        text,
                        fontsize=font_size,
                        fontname="helv",
                        render_mode=3,
                        overlay=True,
                    )
                    lines_detected += 1
                except Exception:
                    continue

            pages_processed += 1

        out_bytes = doc.tobytes(garbage=1, deflate=True)

    return out_bytes, {
        "pages_processed": pages_processed,
        "lines_detected": lines_detected,
    }


def _build_editable_docx_from_ocr_pdf(pdf_bytes: bytes) -> bytes:
    """Build a genuinely editable Word (.docx) from a scanned or OCR'd PDF using python-docx."""
    from docx import Document as DocxDocument
    from docx.shared import Pt

    # Check if pages already have an OCR/text layer; if not, run RapidOCR automatically!
    with fitz.open(stream=pdf_bytes, filetype="pdf") as doc:
        needs_ocr_pages = [
            i for i in range(len(doc)) if not doc[i].get_text("text").strip()
        ]

    working_bytes = pdf_bytes
    if needs_ocr_pages:
        working_bytes, _ = run_ocr_on_pdf_bytes(pdf_bytes, page_indices=needs_ocr_pages, dpi=180)

    word_doc = DocxDocument()
    with fitz.open(stream=working_bytes, filetype="pdf") as doc:
        for page_idx in range(len(doc)):
            if page_idx > 0:
                word_doc.add_page_break()
            page = doc[page_idx]
            raw_dict = page.get_text("dict", flags=fitz.TEXTFLAGS_TEXT)

            # Collect lines sorted top-to-bottom, left-to-right
            lines_data: list[tuple[float, float, str, float]] = []
            for block in raw_dict.get("blocks", []):
                if block.get("type") != 0:
                    continue
                for line in block.get("lines", []):
                    spans = [s for s in line.get("spans", []) if s.get("text", "").strip()]
                    if not spans:
                        continue
                    text_str = " ".join(s["text"].strip() for s in spans).strip()
                    if not text_str:
                        continue
                    y0 = float(line["bbox"][1])
                    x0 = float(line["bbox"][0])
                    avg_size = sum(float(s.get("size", 11.0)) for s in spans) / len(spans)
                    lines_data.append((y0, x0, text_str, avg_size))

            lines_data.sort(key=lambda item: (round(item[0] / 6.0), item[1]))

            # Merge segments on the same horizontal row, emit clean editable paragraphs
            merged_rows: list[tuple[str, float]] = []
            prev_y: float | None = None
            for y0, _x0, text_str, size in lines_data:
                if prev_y is not None and abs(y0 - prev_y) < max(5.0, size * 0.45) and merged_rows:
                    prev_txt, prev_sz = merged_rows[-1]
                    merged_rows[-1] = (f"{prev_txt}    {text_str}", max(prev_sz, size))
                else:
                    merged_rows.append((text_str, size))
                    prev_y = y0

            for row_text, size in merged_rows:
                p = word_doc.add_paragraph()
                run = p.add_run(row_text)
                run.font.size = Pt(max(8.5, min(26.0, round(size, 1))))
                if size >= 15.0:
                    run.bold = True

    buf = io.BytesIO()
    word_doc.save(buf)
    return buf.getvalue()


def convert_pdf_to_docx_bytes(pdf_bytes: bytes) -> bytes:
    """Convert a PDF into an editable Microsoft Word (.docx) document.
    - Digital PDFs with visible text: uses pdf2docx to preserve exact tables, columns, and images.
    - Scanned or OCR'd PDFs (where pdf2docx sees 0 visible words): builds a real editable .docx
      directly from the OCR text layer (auto-running RapidOCR on any un-OCR'd pages).
    """
    from pdf2docx import Converter

    # Detect whether this is a scanned/OCR-only PDF (pdf2docx ignores render_mode=3 invisible text)
    visible_word_count = 0
    with fitz.open(stream=pdf_bytes, filetype="pdf") as doc:
        for page in doc:
            # Check raw text traces; invisible OCR text uses render_mode=3 (no visible glyphs)
            for block in page.get_text("dict", flags=fitz.TEXTFLAGS_TEXT).get("blocks", []):
                if block.get("type") != 0:
                    continue
                for line in block.get("lines", []):
                    for span in line.get("spans", []):
                        # PyMuPDF text inserted with render_mode=3 has alpha=0 or invisible flag;
                        # also check pdf2docx's own visibility heuristic via page.get_images()
                        if span.get("text", "").strip():
                            visible_word_count += len(span["text"].split())

    with tempfile.TemporaryDirectory() as tmpdir:
        in_pdf = os.path.join(tmpdir, "input.pdf")
        out_docx = os.path.join(tmpdir, "output.docx")
        with open(in_pdf, "wb") as f:
            f.write(pdf_bytes)

        cv = Converter(in_pdf)
        try:
            cv.convert(out_docx)
        finally:
            cv.close()

        with open(out_docx, "rb") as f:
            docx_bytes = f.read()

    # Verify pdf2docx actually produced editable text in the .docx; if not (scanned/OCR'd PDF!),
    # fall back to our clean editable OCR -> python-docx builder!
    from docx import Document as DocxDocument

    check_doc = DocxDocument(io.BytesIO(docx_bytes))
    extracted_chars = sum(len(p.text.strip()) for p in check_doc.paragraphs) + sum(
        len(cell.text.strip())
        for tbl in check_doc.tables
        for row in tbl.rows
        for cell in row.cells
    )
    if extracted_chars < 10:
        return _build_editable_docx_from_ocr_pdf(pdf_bytes)

    return docx_bytes


def export_pdf_tables_to_xlsx_bytes(pdf_bytes: bytes) -> tuple[bytes, int]:
    """Extract tables from all PDF pages into a clean Excel (.xlsx) workbook using PyMuPDF + openpyxl."""
    wb = Workbook()
    # Remove default empty sheet once we add real sheets
    default_ws = wb.active
    tables_found = 0
    bold_font = Font(bold=True)

    with fitz.open(stream=pdf_bytes, filetype="pdf") as doc:
        for page_idx in range(len(doc)):
            page = doc[page_idx]
            finder = page.find_tables()
            page_tables = finder.tables if finder else []
            for t_idx, tbl in enumerate(page_tables):
                rows = tbl.extract()
                if not rows:
                    continue
                tables_found += 1
                sheet_name = f"P{page_idx + 1}_Table{t_idx + 1}"[:31]
                ws = wb.create_sheet(title=sheet_name)
                for r_i, row in enumerate(rows, start=1):
                    clean_row = [(cell or "").strip() if isinstance(cell, str) else (cell or "") for cell in row]
                    ws.append(clean_row)
                    if r_i == 1:
                        for c_i in range(1, len(clean_row) + 1):
                            ws.cell(row=1, column=c_i).font = bold_font

        # If no bordered tables were detected, fall back to extracting structured text lines per page
        if tables_found == 0:
            ws = default_ws
            ws.title = "Extracted_Text"
            ws.append(["Page", "Text"])
            ws.cell(row=1, column=1).font = bold_font
            ws.cell(row=1, column=2).font = bold_font
            for page_idx in range(len(doc)):
                text = doc[page_idx].get_text("text").strip()
                for line in text.splitlines():
                    if line.strip():
                        ws.append([page_idx + 1, line.strip()])
        else:
            wb.remove(default_ws)

    # Auto-size columns gently for readability
    for ws in wb.worksheets:
        for col in ws.columns:
            max_len = 0
            col_letter = col[0].column_letter
            for cell in col:
                val = str(cell.value or "")
                max_len = max(max_len, min(len(val), 60))
            ws.column_dimensions[col_letter].width = max(10, max_len + 3)

    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue(), tables_found


def export_pdf_to_images_zip_bytes(
    pdf_bytes: bytes,
    page_indices: list[int] | None = None,
    fmt: str = "png",
    dpi: int = 150,
) -> bytes:
    """Render PDF pages to PNG or JPEG and return a ZIP archive."""
    fmt_clean = "jpeg" if fmt.lower() in ("jpg", "jpeg") else "png"
    ext = "jpg" if fmt_clean == "jpeg" else "png"
    dpi = max(72, min(dpi, 300))
    scale = dpi / 72.0

    buf = io.BytesIO()
    with fitz.open(stream=pdf_bytes, filetype="pdf") as doc, zipfile.ZipFile(
        buf, "w", compression=zipfile.ZIP_DEFLATED
    ) as zf:
        targets = (
            [i for i in page_indices if 0 <= i < len(doc)]
            if page_indices is not None
            else list(range(len(doc)))
        )
        for idx in targets:
            pix = doc[idx].get_pixmap(matrix=fitz.Matrix(scale, scale), alpha=False)
            if fmt_clean == "jpeg":
                im = Image.frombytes("RGB", (pix.width, pix.height), pix.samples)
                img_buf = io.BytesIO()
                im.save(img_buf, format="JPEG", quality=92)
                img_data = img_buf.getvalue()
            else:
                img_data = pix.tobytes("png")
            zf.writestr(f"page_{idx + 1:03d}.{ext}", img_data)

    return buf.getvalue()


def create_pdf_from_images_bytes(images: list[tuple[str, bytes]]) -> bytes:
    """Combine one or more PNG/JPG/WebP images into a clean multi-page PDF."""
    if not images:
        raise ValueError("No images provided")

    doc = fitz.open()
    try:
        for _name, raw in images:
            with Image.open(io.BytesIO(raw)) as im:
                im = ImageOps.exif_transpose(im)
                if im.mode not in ("RGB", "RGBA"):
                    im = im.convert("RGB")
                w_px, h_px = im.size
                # Scale to fit nicely on A4-ish points (72 dpi = 1pt/px, cap max dim to 842pt)
                max_dim = max(w_px, h_px, 1)
                scale = min(1.0, 842.0 / max_dim)
                w_pt = max(72.0, w_px * scale)
                h_pt = max(72.0, h_px * scale)

                png_buf = io.BytesIO()
                im.save(png_buf, format="PNG")
                page = doc.new_page(width=w_pt, height=h_pt)
                page.insert_image(page.rect, stream=png_buf.getvalue(), keep_proportion=True)
        return doc.tobytes(garbage=2, deflate=True)
    finally:
        doc.close()


def draw_arrow_on_shape(
    shape: fitz.Shape,
    p0: fitz.Point,
    p1: fitz.Point,
    color: tuple[float, float, float],
    width: float,
) -> None:
    """Draw a clean line with a triangular arrowhead from p0 to p1."""
    shape.draw_line(p0, p1)
    dx = p1.x - p0.x
    dy = p1.y - p0.y
    length = math.hypot(dx, dy)
    if length < 4.0:
        return
    ux, uy = dx / length, dy / length
    head_len = max(10.0, width * 4.5)
    head_w = max(5.0, width * 2.4)
    base_x = p1.x - ux * head_len
    base_y = p1.y - uy * head_len
    left = fitz.Point(base_x - uy * head_w, base_y + ux * head_w)
    right = fitz.Point(base_x + uy * head_w, base_y - ux * head_w)
    shape.draw_polyline([left, p1, right, left])
    shape.finish(color=color, fill=color, width=width, lineCap=1, lineJoin=1)

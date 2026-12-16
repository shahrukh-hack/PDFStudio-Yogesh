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


def _sample_patch_colors(patch_rgb: np.ndarray) -> tuple[tuple[int, int, int], tuple[int, int, int], bool]:
    """Sample (bg_rgb, fg_rgb, is_bold) from an RGB text box crop."""
    h, w = patch_rgb.shape[:2]
    if h < 3 or w < 3:
        return (255, 255, 255), (0, 0, 0), False

    # Border pixels estimate the local background color
    border = np.concatenate(
        [
            patch_rgb[0, :, :],
            patch_rgb[-1, :, :],
            patch_rgb[:, 0, :],
            patch_rgb[:, -1, :],
        ],
        axis=0,
    )
    bg = np.median(border, axis=0)

    # Ink pixels are the pixels furthest in RGB distance from local background
    flat = patch_rgb.reshape(-1, 3).astype(np.float32)
    dist = np.linalg.norm(flat - bg.astype(np.float32), axis=1)
    max_d = float(np.max(dist)) if len(dist) else 0.0
    if max_d < 25.0:
        return (int(bg[0]), int(bg[1]), int(bg[2])), (0, 0, 0), False

    ink_mask = dist >= max(28.0, max_d * 0.45)
    ink_pixels = flat[ink_mask]
    if len(ink_pixels) == 0:
        fg = np.array([0.0, 0.0, 0.0])
        ink_ratio = 0.0
    else:
        # Use strongest 40% of ink pixels to avoid anti-aliased edge washout
        ink_dists = dist[ink_mask]
        strong_thresh = float(np.percentile(ink_dists, 60))
        strong_px = ink_pixels[ink_dists >= strong_thresh]
        fg = np.median(strong_px if len(strong_px) > 0 else ink_pixels, axis=0)
        ink_ratio = len(ink_pixels) / max(len(flat), 1)

    is_bold = ink_ratio > 0.27
    return (
        (int(np.clip(bg[0], 0, 255)), int(np.clip(bg[1], 0, 255)), int(np.clip(bg[2], 0, 255))),
        (int(np.clip(fg[0], 0, 255)), int(np.clip(fg[1], 0, 255)), int(np.clip(fg[2], 0, 255))),
        is_bold,
    )


def _deskew_image_rgb(img_rgb: np.ndarray) -> np.ndarray:
    """Straighten slightly tilted scanned pages (0.25° to 5.0°) so form boxes & lines align cleanly."""
    import cv2

    gray = cv2.cvtColor(img_rgb, cv2.COLOR_RGB2GRAY)
    edges = cv2.Canny(gray, 50, 150, apertureSize=3)
    h, w = gray.shape[:2]
    lines = cv2.HoughLinesP(
        edges,
        rho=1,
        theta=np.pi / 180.0,
        threshold=120,
        minLineLength=max(80, w // 6),
        maxLineGap=12,
    )
    if lines is None or len(lines) == 0:
        return img_rgb

    angles: list[float] = []
    for x1, y1, x2, y2 in lines.reshape(-1, 4):
        dx, dy = int(x2) - int(x1), int(y2) - int(y1)
        if abs(dx) < 40:
            continue
        ang = math.degrees(math.atan2(dy, dx))
        if -5.0 <= ang <= 5.0:
            angles.append(ang)

    if len(angles) < 2:
        return img_rgb
    median_angle = float(np.median(angles))
    if abs(median_angle) < 0.25:
        return img_rgb

    center = (w / 2.0, h / 2.0)
    rot_mat = cv2.getRotationMatrix2D(center, median_angle, 1.0)
    return cv2.warpAffine(
        img_rgb,
        rot_mat,
        (w, h),
        flags=cv2.INTER_CUBIC,
        borderMode=cv2.BORDER_CONSTANT,
        borderValue=(255, 255, 255),
    )


def _reconstruct_digital_pdf_from_scan(pdf_bytes: bytes, dpi: int = 240) -> bytes:
    """Reconstruct a clean digital PDF from a scanned PDF so pdf2docx preserves layout:
    1. Render at 240 DPI and run RapidOCR for sharp small-text & number recognition.
    2. Sample real text ink color, local background color, and boldness per box.
    3. Erase text -> detect complete 4-sided form input boxes & square checkboxes as crisp vectors,
       plus faint gray horizontal/vertical divider lines.
    4. Extract ONLY dense non-text graphics (logos/photos, density >= 16%, no text overlap) as images.
    5. Rebuild each page with vector boxes/checkboxes/lines + cropped logos + real visible (render_mode=0) text.
    """
    import cv2

    engine = _get_ocr_engine()
    scale = dpi / 72.0
    inv_scale = 72.0 / dpi

    out_doc = fitz.open()
    try:
        with fitz.open(stream=pdf_bytes, filetype="pdf") as src_doc:
            for idx in range(len(src_doc)):
                src_page = src_doc[idx]
                w_pt, h_pt = src_page.rect.width, src_page.rect.height
                new_page = out_doc.new_page(width=w_pt, height=h_pt)

                pix = src_page.get_pixmap(matrix=fitz.Matrix(scale, scale), alpha=False)
                img_rgb = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width, pix.n).copy()
                if pix.n == 4:
                    img_rgb = img_rgb[:, :, :3].copy()
                # Straighten slightly tilted scanned pages before OCR & box/line extraction
                img_rgb = _deskew_image_rgb(img_rgb)
                H, W = img_rgb.shape[:2]

                # 1. Run RapidOCR on the 240 DPI rendered page
                res = engine(img_rgb)
                boxes = getattr(res, "boxes", None)
                txts = getattr(res, "txts", None)
                ocr_items: list[list[Any]] = []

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

                clean_rgb = img_rgb.copy()

                # 2. Sample real text/bg colors & erase text from clean_rgb (only inside text bounds)
                for box, text in pairs:
                    xs = [int(round(float(pt[0]))) for pt in box]
                    ys = [int(round(float(pt[1]))) for pt in box]
                    x0 = max(0, min(xs))
                    y0 = max(0, min(ys))
                    x1 = min(W, max(xs))
                    y1 = min(H, max(ys))
                    if x1 - x0 < 3 or y1 - y0 < 3:
                        continue
                    pad_x0, pad_y0 = max(0, x0 - 1), max(0, y0 - 1)
                    pad_x1, pad_y1 = min(W, x1 + 1), min(H, y1 + 1)
                    patch = img_rgb[pad_y0:pad_y1, pad_x0:pad_x1]
                    bg_rgb, fg_rgb, is_bold = _sample_patch_colors(patch)
                    ocr_items.append([x0, y0, x1, y1, text, bg_rgb, fg_rgb, is_bold])
                    clean_rgb[pad_y0:pad_y1, pad_x0:pad_x1] = bg_rgb

                # 3. Extract non-white mask (sensitive enough to catch faint light-gray dividers)
                dist_white = np.linalg.norm(255.0 - clean_rgb.astype(np.float32), axis=2)
                non_white = (dist_white > 10.0).astype(np.uint8) * 255

                shape = new_page.new_shape()
                vector_drawn = False
                handled_mask = np.zeros((H, W), dtype=np.uint8)

                # Register Segoe UI Symbol (Windows) for crisp inline ☐ / ☒ checkbox glyphs
                sym_font_path = r"C:\Windows\Fonts\seguisym.ttf"
                has_sym_font = os.path.exists(sym_font_path)
                if has_sym_font:
                    new_page.insert_font(fontname="sym", fontfile=sym_font_path)

                # 3a. Detect complete hollow 4-sided rectangles (form input boxes & square checkboxes)
                #     strictly requiring a LIGHT/WHITE interior so solid/colorful logos are NEVER punched out!
                orig_dist = np.linalg.norm(255.0 - img_rgb.astype(np.float32), axis=2)
                orig_edges = (orig_dist > 20.0).astype(np.uint8) * 255
                box_cnts, _ = cv2.findContours(orig_edges, cv2.RETR_LIST, cv2.CHAIN_APPROX_SIMPLE)
                seen_boxes: list[tuple[int, int, int, int]] = []
                inline_checkboxes: list[tuple[float, float, float, bool]] = []

                for cnt in box_cnts:
                    bx, by, bw, bh = cv2.boundingRect(cnt)
                    if bw < 16 or bh < 16 or bw > W * 0.92 or bh > H * 0.22:
                        continue
                    peri = cv2.arcLength(cnt, True)
                    approx = cv2.approxPolyDP(cnt, 0.035 * peri, True)
                    if len(approx) < 4 or len(approx) > 6:
                        continue
                    if bw <= 8 or bh <= 8:
                        continue

                    # Check all 4 border edges are present
                    border_top = float(np.mean(orig_edges[by : by + 3, bx : bx + bw] > 0))
                    border_bot = float(np.mean(orig_edges[max(0, by + bh - 3) : by + bh, bx : bx + bw] > 0))
                    border_lft = float(np.mean(orig_edges[by : by + bh, bx : bx + 3] > 0))
                    border_rgt = float(np.mean(orig_edges[by : by + bh, max(0, bx + bw - 3) : bx + bw] > 0))
                    if min(border_top, border_bot, border_lft, border_rgt) < 0.50:
                        continue

                    # CRITICAL: Verify the interior is predominantly WHITE (hollow box, NOT a dark/colorful logo!)
                    inset = max(4, min(bw, bh) // 5)
                    interior_rgb = img_rgb[by + inset : by + bh - inset, bx + inset : bx + bw - inset]
                    if interior_rgb.size == 0:
                        continue
                    interior_white_ratio = float(
                        np.mean(np.min(interior_rgb, axis=2) > 195)
                    )
                    if interior_white_ratio < 0.52:
                        continue

                    # Deduplicate near-identical inner/outer contour pairs
                    is_dup = any(
                        abs(bx - sx) <= 8 and abs(by - sy) <= 8 and abs(bw - sw) <= 12 and abs(bh - sh) <= 12
                        for sx, sy, sw, sh in seen_boxes
                    )
                    if is_dup:
                        continue
                    seen_boxes.append((bx, by, bw, bh))

                    aspect = bw / max(float(bh), 1.0)
                    is_checkbox = (16 <= bw <= 56 and 16 <= bh <= 56 and 0.75 <= aspect <= 1.32)
                    is_input_box = (bw >= 55 and 22 <= bh <= 140)
                    if not (is_checkbox or is_input_box):
                        continue

                    rect_pt = fitz.Rect(bx * inv_scale, by * inv_scale, (bx + bw) * inv_scale, (by + bh) * inv_scale)

                    if is_checkbox:
                        # Check if checkbox has an 'X' or tick mark inside (white ratio < 0.90 means dark mark inside)
                        is_checked = interior_white_ratio < 0.88
                        if has_sym_font:
                            inline_checkboxes.append((rect_pt.x0, rect_pt.y1, rect_pt.height, is_checked))
                        else:
                            shape.draw_rect(rect_pt)
                            shape.finish(color=(0.2, 0.2, 0.2), fill=None, width=0.85)
                            vector_drawn = True
                            if is_checked:
                                pad_pt = max(2.0, rect_pt.width * 0.22)
                                shape.draw_line(
                                    fitz.Point(rect_pt.x0 + pad_pt, rect_pt.y0 + pad_pt),
                                    fitz.Point(rect_pt.x1 - pad_pt, rect_pt.y1 - pad_pt),
                                )
                                shape.draw_line(
                                    fitz.Point(rect_pt.x1 - pad_pt, rect_pt.y0 + pad_pt),
                                    fitz.Point(rect_pt.x0 + pad_pt, rect_pt.y1 - pad_pt),
                                )
                                shape.finish(color=(0.1, 0.1, 0.1), width=0.9, lineCap=1)

                        # Strip stray OCR 'X' inside or glued to this checkbox (e.g. 'XEFT' -> 'EFT')
                        for item in ocr_items:
                            ix0, iy0, ix1, iy1, itxt = item[0], item[1], item[2], item[3], item[4]
                            if abs(iy0 - by) <= bh + 4 and abs(ix0 - bx) <= bw + 10:
                                stripped = itxt.strip()
                                if stripped.upper() in ("X", "V", "[]", "[X]", "☐", "☑", "☒"):
                                    item[4] = ""
                                elif len(stripped) >= 3 and stripped[0] in ("X", "x") and stripped[1].isupper():
                                    item[4] = stripped[1:].lstrip()
                                    item[0] = max(ix0, bx + bw + 4)

                        cv2.rectangle(handled_mask, (max(0, bx - 3), max(0, by - 3)), (min(W, bx + bw + 3), min(H, by + bh + 3)), 255, thickness=-1)
                    else:
                        # Form input box (Company Name, ABN, ACN) -> crisp complete 4-sided vector rectangle
                        edge_px = img_rgb[by : by + 2, bx : bx + bw].reshape(-1, 3)
                        bcol = np.median(edge_px, axis=0) / 255.0
                        shape.draw_rect(rect_pt)
                        shape.finish(color=(float(bcol[0]), float(bcol[1]), float(bcol[2])), fill=None, width=1.0)
                        vector_drawn = True
                        cv2.rectangle(handled_mask, (max(0, bx - 3), max(0, by - 3)), (min(W, bx + bw + 3), min(H, by + bh + 3)), 255, thickness=8)

                # 3b. Detect horizontal & vertical divider lines (including faint light-gray lines)
                h_len = max(30, W // 30)
                v_len = max(30, H // 30)
                h_kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (h_len, 1))
                v_kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (1, v_len))
                line_source = cv2.bitwise_and(non_white, cv2.bitwise_not(handled_mask))
                h_lines_mask = cv2.morphologyEx(line_source, cv2.MORPH_OPEN, h_kernel)
                v_lines_mask = cv2.morphologyEx(line_source, cv2.MORPH_OPEN, v_kernel)

                # Track ONLY true thin lines (never thick solid logos!) so logos are NEVER sliced!
                actual_thin_lines = np.zeros((H, W), dtype=np.uint8)

                h_cnts, _ = cv2.findContours(h_lines_mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
                for cnt in h_cnts:
                    lx, ly, lw, lh = cv2.boundingRect(cnt)
                    if lw >= h_len and lh <= 14:
                        line_patch = clean_rgb[ly : ly + lh, lx : lx + lw]
                        col = np.median(line_patch.reshape(-1, 3), axis=0) / 255.0
                        ymid = (ly + lh / 2.0) * inv_scale
                        shape.draw_line(fitz.Point(lx * inv_scale, ymid), fitz.Point((lx + lw) * inv_scale, ymid))
                        shape.finish(color=(float(col[0]), float(col[1]), float(col[2])), width=max(0.55, lh * inv_scale))
                        vector_drawn = True
                        cv2.drawContours(actual_thin_lines, [cnt], -1, 255, thickness=-1)

                v_cnts, _ = cv2.findContours(v_lines_mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
                for cnt in v_cnts:
                    lx, ly, lw, lh = cv2.boundingRect(cnt)
                    if lh >= v_len and lw <= 14:
                        line_patch = clean_rgb[ly : ly + lh, lx : lx + lw]
                        col = np.median(line_patch.reshape(-1, 3), axis=0) / 255.0
                        xmid = (lx + lw / 2.0) * inv_scale
                        shape.draw_line(fitz.Point(xmid, ly * inv_scale), fitz.Point(xmid, (ly + lh) * inv_scale))
                        shape.finish(color=(float(col[0]), float(col[1]), float(col[2])), width=max(0.55, lw * inv_scale))
                        vector_drawn = True
                        cv2.drawContours(actual_thin_lines, [cnt], -1, 255, thickness=-1)

                # Remove ONLY verified thin lines from remaining raster mask (preserves 100% of logos!)
                thin_lines = cv2.dilate(actual_thin_lines, np.ones((3, 3), np.uint8))
                rem_mask = cv2.bitwise_and(line_source, cv2.bitwise_not(thin_lines))

                # 3c. Extract dense graphics (logos, photos, banners) + colored pen-ink signatures/handwriting
                grouped = cv2.dilate(rem_mask, cv2.getStructuringElement(cv2.MORPH_RECT, (6, 6)))
                g_cnts, _ = cv2.findContours(grouped, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
                page_area = float(W * H)

                for cnt in g_cnts:
                    gx, gy, gw, gh = cv2.boundingRect(cnt)
                    area = float(gw * gh)
                    if gw < 18 or gh < 14 or area < 400 or area > page_area * 0.45:
                        continue

                    sub_mask = rem_mask[gy : gy + gh, gx : gx + gw] > 0
                    fill_density = float(np.mean(sub_mask))
                    region = clean_rgb[gy : gy + gh, gx : gx + gw]

                    # Detect colored ink (e.g., blue pen signature or handwritten date)
                    ink_px = region[sub_mask]
                    has_colored_ink = False
                    if len(ink_px) > 20:
                        sat = np.max(ink_px, axis=1).astype(np.float32) - np.min(ink_px, axis=1).astype(np.float32)
                        has_colored_ink = float(np.mean(sat)) > 26.0

                    min_density = 0.045 if has_colored_ink else 0.16
                    if fill_density < min_density:
                        continue

                    # Reject non-ink raster cutouts that overlap OCR text boxes
                    text_overlap_count = sum(
                        1
                        for item in ocr_items
                        if item[4]
                        and min(gx + gw, item[2]) - max(gx, item[0]) > 6
                        and min(gy + gh, item[3]) - max(gy, item[1]) > 6
                    )
                    std_val = float(np.std(region))
                    rect_pt = fitz.Rect(gx * inv_scale, gy * inv_scale, (gx + gw) * inv_scale, (gy + gh) * inv_scale)

                    if std_val < 18.0:
                        # Uniform colored banner / shaded box -> crisp vector rectangle (safe behind text!)
                        fill_col = np.median(region.reshape(-1, 3), axis=0) / 255.0
                        shape.draw_rect(rect_pt)
                        shape.finish(color=None, fill=(float(fill_col[0]), float(fill_col[1]), float(fill_col[2])))
                        vector_drawn = True
                    elif text_overlap_count == 0 or has_colored_ink:
                        # Dense graphic (logo/photo) or colored handwritten signature -> crisp cropped PNG!
                        crop_pil = Image.fromarray(region, mode="RGB")
                        img_buf = io.BytesIO()
                        crop_pil.save(img_buf, format="PNG")
                        new_page.insert_image(rect_pt, stream=img_buf.getvalue(), keep_proportion=False, overlay=True)

                if vector_drawn:
                    shape.commit(overlay=True)

                # 3d. Render detected checkboxes as crisp inline Unicode ☐ / ☒ glyphs (zero vertical drift!)
                for cb_x0, cb_y1, cb_h_pt, is_checked in inline_checkboxes:
                    glyph = "\u2612" if is_checked else "\u2610"
                    cb_font_size = max(9.0, min(18.0, cb_h_pt * 1.15))
                    try:
                        new_page.insert_text(
                            fitz.Point(cb_x0, min(h_pt - 2.0, cb_y1 - cb_h_pt * 0.08)),
                            glyph,
                            fontsize=cb_font_size,
                            fontname="sym",
                            color=(0.15, 0.15, 0.15),
                            render_mode=0,
                            overlay=True,
                        )
                    except Exception:
                        continue

                # 4. Insert every OCR text line as REAL VISIBLE colored text (render_mode=0)
                for x0, y0, x1, y1, text, _bg_rgb, fg_rgb, is_bold in ocr_items:
                    if not text:
                        continue
                    box_w_pt = max(10.0, (x1 - x0) * inv_scale)
                    box_h_pt = max(6.0, (y1 - y0) * inv_scale)
                    fontname = "hebo" if is_bold else "helv"
                    fontsize = max(6.0, min(42.0, box_h_pt * 0.78))

                    text_len_pt = fitz.get_text_length(text, fontname=fontname, fontsize=fontsize)
                    if text_len_pt > box_w_pt * 1.05 and text_len_pt > 0:
                        fontsize = max(5.5, fontsize * (box_w_pt / text_len_pt))

                    baseline_y = min(h_pt - 2.0, (y1 * inv_scale) - box_h_pt * 0.14)
                    color_f = (fg_rgb[0] / 255.0, fg_rgb[1] / 255.0, fg_rgb[2] / 255.0)
                    try:
                        new_page.insert_text(
                            fitz.Point(x0 * inv_scale, baseline_y),
                            text,
                            fontsize=fontsize,
                            fontname=fontname,
                            color=color_f,
                            render_mode=0,
                            overlay=True,
                        )
                    except Exception:
                        continue

        return out_doc.tobytes(garbage=1, deflate=True)
    finally:
        out_doc.close()


def _run_pdf2docx(pdf_bytes: bytes) -> bytes:
    from pdf2docx import Converter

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
            return f.read()


def _docx_text_char_count(docx_bytes: bytes) -> int:
    from docx import Document as DocxDocument

    check_doc = DocxDocument(io.BytesIO(docx_bytes))
    return sum(len(p.text.strip()) for p in check_doc.paragraphs) + sum(
        len(cell.text.strip())
        for tbl in check_doc.tables
        for row in tbl.rows
        for cell in row.cells
    )


def convert_pdf_to_docx_bytes(pdf_bytes: bytes) -> bytes:
    """Convert a PDF into an editable Microsoft Word (.docx) document preserving layout.
    1. First try pdf2docx directly (fast & exact for native digital PDFs).
    2. If the PDF is scanned or OCR-only (pdf2docx yields < 10 chars), run our 5-step
       Digital Reconstruction pipeline (RapidOCR + OpenCV vector lines/boxes/logos + visible colored text)
       and feed that reconstructed digital PDF into pdf2docx so Word retains tables, boxes, logos & colors!
    3. Final fallback: plain editable OCR paragraphs via python-docx.
    """
    docx_bytes = _run_pdf2docx(pdf_bytes)
    if _docx_text_char_count(docx_bytes) >= 10:
        return docx_bytes

    # Scanned / OCR-only PDF -> Reconstruct digital PDF with logos, lines, boxes, colored visible text -> pdf2docx
    try:
        reconstructed_pdf = _reconstruct_digital_pdf_from_scan(pdf_bytes, dpi=240)
        reconstructed_docx = _run_pdf2docx(reconstructed_pdf)
        if _docx_text_char_count(reconstructed_docx) >= 10:
            return reconstructed_docx
    except Exception:
        pass

    return _build_editable_docx_from_ocr_pdf(pdf_bytes)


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

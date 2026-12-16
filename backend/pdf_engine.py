from __future__ import annotations

import html as html_lib
import io
import uuid
from dataclasses import dataclass, field
from typing import Any

import pymupdf as fitz  # PyMuPDF
from PIL import Image, ImageOps


MAX_UNDO_HISTORY = 25


def _int_color_to_hex(color_int: int) -> str:
    r = (color_int >> 16) & 255
    g = (color_int >> 8) & 255
    b = color_int & 255
    return f"#{r:02x}{g:02x}{b:02x}"


def _hex_to_rgb_float(color_hex: str) -> tuple[float, float, float]:
    h = color_hex.strip().lstrip("#")
    if len(h) == 3:
        h = "".join(c * 2 for c in h)
    if len(h) != 6:
        return (1.0, 1.0, 1.0)
    return (
        int(h[0:2], 16) / 255.0,
        int(h[2:4], 16) / 255.0,
        int(h[4:6], 16) / 255.0,
    )


def _normalize_image_png(image_bytes: bytes) -> tuple[bytes, int, int]:
    """Decode any image format (PNG/JPG/WebP/BMP/GIF) via Pillow and return clean RGBA PNG bytes + (w, h)."""
    with Image.open(io.BytesIO(image_bytes)) as im:
        im = ImageOps.exif_transpose(im)
        if im.mode not in ("RGB", "RGBA"):
            im = im.convert("RGBA")
        w, h = im.size
        buf = io.BytesIO()
        im.save(buf, format="PNG")
        return buf.getvalue(), max(w, 1), max(h, 1)


def _stamp_image_safe(
    page: fitz.Page,
    rect: fitz.Rect,
    image_bytes: bytes,
    keep_proportion: bool = True,
) -> None:
    """Insert an image via a clean 1-page overlay Form XObject.
    Works reliably on broken-/Resources PDFs, any image size/format, and any page rotation (0/90/180/270).
    """
    png_bytes, img_w, img_h = _normalize_image_png(image_bytes)
    target = fitz.Rect(rect)
    if keep_proportion and target.width > 0 and target.height > 0:
        scale = min(target.width / img_w, target.height / img_h)
        new_w = max(8.0, img_w * scale)
        new_h = max(8.0, img_h * scale)
        target = fitz.Rect(target.x0, target.y0, target.x0 + new_w, target.y0 + new_h)

    overlay_doc = fitz.open()
    try:
        op = overlay_doc.new_page(width=max(target.width, 1.0), height=max(target.height, 1.0))
        op.insert_image(op.rect, stream=png_bytes, keep_proportion=False)
        rot = page.rotation % 360
        unrot_target = target * page.derotation_matrix if rot != 0 else target
        page.show_pdf_page(unrot_target, overlay_doc, 0, rotate=-rot, overlay=True)
    finally:
        overlay_doc.close()


def _map_font_family(font_name: str) -> str:
    low = (font_name or "").lower()
    if any(k in low for k in ("courier", "mono", "consolas", "code")):
        return "monospace"
    if any(k in low for k in ("times", "serif", "georgia", "garamond", "cambria")):
        return "serif"
    return "sans-serif"


@dataclass
class DocumentSession:
    doc_id: str
    filename: str
    pdf_bytes: bytes
    version: int = 1
    undo_stack: list[bytes] = field(default_factory=list)
    redo_stack: list[bytes] = field(default_factory=list)

    def _open(self) -> fitz.Document:
        return fitz.open(stream=self.pdf_bytes, filetype="pdf")

    def _commit(self, doc: fitz.Document, push_undo: bool = True) -> None:
        if push_undo:
            self.undo_stack.append(self.pdf_bytes)
            if len(self.undo_stack) > MAX_UNDO_HISTORY:
                self.undo_stack.pop(0)
            self.redo_stack.clear()
        self.pdf_bytes = doc.tobytes(garbage=1, deflate=True)
        self.version += 1

    def get_info(self) -> dict[str, Any]:
        with self._open() as doc:
            pages = []
            for idx in range(len(doc)):
                page = doc[idx]
                rect = page.rect
                pages.append(
                    {
                        "index": idx,
                        "width": round(rect.width, 2),
                        "height": round(rect.height, 2),
                        "rotation": page.rotation,
                    }
                )
            return {
                "doc_id": self.doc_id,
                "filename": self.filename,
                "page_count": len(doc),
                "version": self.version,
                "can_undo": len(self.undo_stack) > 0,
                "can_redo": len(self.redo_stack) > 0,
                "file_size": len(self.pdf_bytes),
                "pages": pages,
            }

    def render_page(self, page_index: int, dpi: int = 144) -> bytes:
        dpi = max(36, min(dpi, 300))
        with self._open() as doc:
            if page_index < 0 or page_index >= len(doc):
                raise IndexError("Page index out of range")
            page = doc[page_index]
            scale = dpi / 72.0
            pix = page.get_pixmap(matrix=fitz.Matrix(scale, scale), alpha=False)
            return pix.tobytes("png")

    def render_thumbnail(self, page_index: int, target_width: int = 180) -> bytes:
        target_width = max(60, min(target_width, 400))
        with self._open() as doc:
            if page_index < 0 or page_index >= len(doc):
                raise IndexError("Page index out of range")
            page = doc[page_index]
            scale = target_width / max(page.rect.width, 1.0)
            pix = page.get_pixmap(matrix=fitz.Matrix(scale, scale), alpha=False)
            return pix.tobytes("png")

    def get_page_elements(self, page_index: int) -> dict[str, Any]:
        with self._open() as doc:
            if page_index < 0 or page_index >= len(doc):
                raise IndexError("Page index out of range")
            page = doc[page_index]
            rect = page.rect

            text_blocks: list[dict[str, Any]] = []
            raw_dict = page.get_text("dict", flags=fitz.TEXTFLAGS_TEXT)
            seg_counter = 0
            for block in raw_dict.get("blocks", []):
                if block.get("type") != 0:
                    continue
                for line in block.get("lines", []):
                    spans = [s for s in line.get("spans", []) if s.get("text", "").strip()]
                    if not spans:
                        continue
                    # Split line into separate column-aware segments whenever there is a
                    # noticeable horizontal gap (e.g., invoice label on left, price on right).
                    spans.sort(key=lambda s: s["bbox"][0])
                    groups: list[list[dict[str, Any]]] = [[spans[0]]]
                    for sp in spans[1:]:
                        prev = groups[-1][-1]
                        gap = sp["bbox"][0] - prev["bbox"][2]
                        threshold = max(14.0, float(prev.get("size", 10.0)) * 1.35)
                        if gap > threshold:
                            groups.append([sp])
                        else:
                            groups[-1].append(sp)

                    for grp in groups:
                        text_str = "".join(s.get("text", "") for s in grp).strip()
                        if not text_str:
                            continue
                        x0 = min(float(s["bbox"][0]) for s in grp)
                        y0 = min(float(s["bbox"][1]) for s in grp)
                        x1 = max(float(s["bbox"][2]) for s in grp)
                        y1 = max(float(s["bbox"][3]) for s in grp)

                        dom = max(grp, key=lambda s: len(s.get("text", "")))
                        flags = int(dom.get("flags", 0))
                        font_raw = str(dom.get("font", "Helvetica"))
                        is_bold = bool(flags & 16) or ("bold" in font_raw.lower())
                        is_italic = bool(flags & 2) or (
                            "italic" in font_raw.lower() or "oblique" in font_raw.lower()
                        )
                        size = round(float(dom.get("size", 11.0)), 1)
                        color_hex = _int_color_to_hex(int(dom.get("color", 0)))

                        text_blocks.append(
                            {
                                "id": f"txt-{page_index}-{seg_counter}",
                                "bbox": [round(x0, 2), round(y0, 2), round(x1, 2), round(y1, 2)],
                                "text": text_str,
                                "font": font_raw,
                                "font_family": _map_font_family(font_raw),
                                "size": size,
                                "color": color_hex,
                                "bold": is_bold,
                                "italic": is_italic,
                            }
                        )
                        seg_counter += 1

            images: list[dict[str, Any]] = []
            seen_keys: set[tuple[int, float, float, float, float]] = set()
            rot_mat = page.rotation_matrix if (page.rotation % 360) != 0 else None
            for img_idx, info in enumerate(page.get_image_info(xrefs=True)):
                bbox_raw = info.get("bbox")
                if not bbox_raw:
                    continue
                r_box = fitz.Rect(bbox_raw)
                if rot_mat is not None:
                    r_box = r_box * rot_mat
                bbox = [round(float(r_box.x0), 2), round(float(r_box.y0), 2), round(float(r_box.x1), 2), round(float(r_box.y1), 2)]
                xref = int(info.get("xref", 0))
                key = (xref, bbox[0], bbox[1], bbox[2], bbox[3])
                if key in seen_keys:
                    continue
                seen_keys.add(key)
                if (bbox[2] - bbox[0]) < 4 or (bbox[3] - bbox[1]) < 4:
                    continue
                img_w = int(info.get("width", 0))
                img_h = int(info.get("height", 0))
                # Skip 1x1 dummy placeholder images left behind by PyMuPDF delete_image()
                if img_w <= 1 and img_h <= 1:
                    continue
                images.append(
                    {
                        "id": f"img-{page_index}-{img_idx}-{xref}",
                        "xref": xref,
                        "bbox": bbox,
                        "width": img_w,
                        "height": img_h,
                    }
                )

            return {
                "page_index": page_index,
                "width": round(rect.width, 2),
                "height": round(rect.height, 2),
                "text_blocks": text_blocks,
                "images": images,
            }

    def edit_text_block(
        self,
        page_index: int,
        old_bbox: list[float],
        new_text: str,
        new_bbox: list[float] | None = None,
        font_family: str = "sans-serif",
        font_size: float = 11.0,
        color_hex: str = "#000000",
        bold: bool = False,
        italic: bool = False,
        align: str = "left",
        bg_color: str = "transparent",
    ) -> dict[str, Any]:
        with self._open() as doc:
            if page_index < 0 or page_index >= len(doc):
                raise IndexError("Page index out of range")
            page = doc[page_index]

            # 1. Cleanly remove ONLY the old text glyphs without painting any opaque box
            #    over backgrounds, borders, table lines, or images (fill=False).
            redact_rect = fitz.Rect(old_bbox)
            redact_rect = fitz.Rect(
                max(0, redact_rect.x0 - 0.5),
                max(0, redact_rect.y0 - 0.5),
                min(page.rect.width, redact_rect.x1 + 0.5),
                min(page.rect.height, redact_rect.y1 + 0.5),
            )
            fill_val = False if (not bg_color or bg_color.lower() == "transparent") else _hex_to_rgb_float(bg_color)
            page.add_redact_annot(redact_rect, fill=fill_val)
            page.apply_redactions(
                images=fitz.PDF_REDACT_IMAGE_NONE,
                graphics=fitz.PDF_REDACT_LINE_ART_NONE,
            )

            # 2. Insert replacement text at EXACT font size (never auto-shrinking)
            if new_text.strip():
                target = fitz.Rect(new_bbox if new_bbox else old_bbox)
                line_count = max(1, len(new_text.splitlines()))
                min_h = max(target.height, font_size * 1.6 * line_count + 8.0)
                target = fitz.Rect(
                    target.x0,
                    target.y0,
                    min(page.rect.width - 4.0, max(target.x1, target.x0 + 36.0)),
                    min(page.rect.height - 4.0, target.y0 + min_h),
                )
                self._insert_styled_html(
                    page=page,
                    rect=target,
                    text=new_text,
                    font_family=font_family,
                    font_size=font_size,
                    color_hex=color_hex,
                    bold=bold,
                    italic=italic,
                    align=align,
                )

            self._commit(doc)
        return self.get_info()

    def add_text_box(
        self,
        page_index: int,
        bbox: list[float],
        text: str,
        font_family: str = "sans-serif",
        font_size: float = 12.0,
        color_hex: str = "#000000",
        bold: bool = False,
        italic: bool = False,
        align: str = "left",
    ) -> dict[str, Any]:
        with self._open() as doc:
            if page_index < 0 or page_index >= len(doc):
                raise IndexError("Page index out of range")
            page = doc[page_index]
            rect = fitz.Rect(bbox)
            self._insert_styled_html(
                page=page,
                rect=rect,
                text=text,
                font_family=font_family,
                font_size=font_size,
                color_hex=color_hex,
                bold=bold,
                italic=italic,
                align=align,
            )
            self._commit(doc)
        return self.get_info()

    def _insert_styled_html(
        self,
        page: fitz.Page,
        rect: fitz.Rect,
        text: str,
        font_family: str,
        font_size: float,
        color_hex: str,
        bold: bool,
        italic: bool,
        align: str,
    ) -> None:
        safe_family = font_family if font_family in ("sans-serif", "serif", "monospace") else "sans-serif"
        safe_align = align if align in ("left", "center", "right", "justify") else "left"
        weight = "bold" if bold else "normal"
        style = "italic" if italic else "normal"
        escaped_lines = "<br/>".join(html_lib.escape(line) for line in text.splitlines())
        css = (
            f"body {{ margin: 0; padding: 0; font-family: {safe_family}; "
            f"font-size: {font_size}pt; color: {color_hex}; "
            f"font-weight: {weight}; font-style: {style}; "
            f"text-align: {safe_align}; line-height: 1.2; }}"
        )
        html_doc = f"<div>{escaped_lines}</div>"
        # Use scale_low=1.0 so MuPDF NEVER silently shrinks the user's font size.
        spare, _ = page.insert_htmlbox(rect, html_doc, css=css, scale_low=1.0)
        if spare < 0:
            # Expand box vertically/horizontally to fit at exact 100% font size
            expanded = fitz.Rect(
                rect.x0,
                rect.y0,
                min(page.rect.width - 4.0, max(rect.x1, rect.x0 + 200.0)),
                min(page.rect.height - 4.0, rect.y1 + 160.0),
            )
            page.insert_htmlbox(expanded, html_doc, css=css, scale_low=1.0)

    def edit_image_object(
        self,
        page_index: int,
        action: str,
        xref: int,
        old_bbox: list[float],
        new_bbox: list[float] | None = None,
        new_image_bytes: bytes | None = None,
    ) -> dict[str, Any]:
        with self._open() as doc:
            if page_index < 0 or page_index >= len(doc):
                raise IndexError("Page index out of range")
            page = doc[page_index]

            extracted_bytes: bytes | None = None
            if action == "move_resize":
                if xref > 0:
                    extracted = doc.extract_image(xref)
                    if extracted:
                        smask = int(extracted.get("smask", 0) or 0)
                        if smask > 0:
                            # Re-attach PDF Soft Mask (alpha channel) so transparent signatures/logos never turn black
                            base_pix = fitz.Pixmap(doc, xref)
                            mask_pix = fitz.Pixmap(doc, smask)
                            if base_pix.n - base_pix.alpha > 3:
                                base_pix = fitz.Pixmap(fitz.csRGB, base_pix)
                            rgba_pix = fitz.Pixmap(base_pix, mask_pix)
                            extracted_bytes = rgba_pix.tobytes("png")
                        elif extracted.get("image"):
                            extracted_bytes = extracted["image"]
                if not extracted_bytes:
                    # Fallback: clip existing region as high-res PNG
                    pix = page.get_pixmap(clip=fitz.Rect(old_bbox), matrix=fitz.Matrix(2, 2))
                    extracted_bytes = pix.tobytes("png")

            # Remove original image from page
            removed = False
            if xref > 0:
                try:
                    page.delete_image(xref)
                    removed = True
                except Exception:
                    removed = False
            if not removed:
                page.add_redact_annot(fitz.Rect(old_bbox), fill=(1, 1, 1))
                page.apply_redactions(text=fitz.PDF_REDACT_TEXT_NONE)

            if action == "move_resize" and extracted_bytes and new_bbox:
                _stamp_image_safe(page, fitz.Rect(new_bbox), extracted_bytes, keep_proportion=False)
            elif action == "replace" and new_image_bytes:
                target = fitz.Rect(new_bbox if new_bbox else old_bbox)
                _stamp_image_safe(page, target, new_image_bytes, keep_proportion=True)
            elif action == "delete":
                pass
            else:
                raise ValueError(f"Unsupported or incomplete image action: {action}")

            self._commit(doc)
        return self.get_info()

    def add_image(self, page_index: int, bbox: list[float], image_bytes: bytes) -> dict[str, Any]:
        with self._open() as doc:
            if page_index < 0 or page_index >= len(doc):
                raise IndexError("Page index out of range")
            page = doc[page_index]
            r = fitz.Rect(bbox)
            w = max(24.0, min(r.width, page.rect.width - 16.0))
            h = max(24.0, min(r.height, page.rect.height - 16.0))
            x0 = max(4.0, min(r.x0, page.rect.width - w - 4.0))
            y0 = max(4.0, min(r.y0, page.rect.height - h - 4.0))
            clamped = fitz.Rect(x0, y0, x0 + w, y0 + h)
            _stamp_image_safe(page, clamped, image_bytes, keep_proportion=True)
            self._commit(doc)
        return self.get_info()

    def merge_pdf(self, other_bytes: bytes, insert_at: int | None = None) -> dict[str, Any]:
        with self._open() as doc, fitz.open(stream=other_bytes, filetype="pdf") as other:
            if insert_at is None or insert_at < 0 or insert_at > len(doc):
                insert_at = len(doc)
            doc.insert_pdf(other, start_at=insert_at)
            self._commit(doc)
        return self.get_info()

    def extract_pages(self, page_indices: list[int]) -> bytes:
        with self._open() as doc:
            valid = [i for i in page_indices if 0 <= i < len(doc)]
            if not valid:
                raise ValueError("No valid pages selected for extraction")
            out = fitz.open()
            for idx in valid:
                out.insert_pdf(doc, from_page=idx, to_page=idx)
            data = out.tobytes(garbage=3, deflate=True)
            out.close()
            return data

    def add_blank_page(
        self, insert_at: int | None = None, width: float | None = None, height: float | None = None
    ) -> dict[str, Any]:
        with self._open() as doc:
            if insert_at is None or insert_at < 0 or insert_at > len(doc):
                insert_at = len(doc)
            if width is None or height is None:
                if len(doc) > 0:
                    ref_idx = min(max(insert_at - 1, 0), len(doc) - 1)
                    ref_rect = doc[ref_idx].rect
                    width = ref_rect.width
                    height = ref_rect.height
                else:
                    width, height = 595.0, 842.0  # A4
            doc.new_page(pno=insert_at, width=width, height=height)
            self._commit(doc)
        return self.get_info()

    def delete_pages(self, page_indices: list[int]) -> dict[str, Any]:
        with self._open() as doc:
            unique_sorted = sorted({i for i in page_indices if 0 <= i < len(doc)}, reverse=True)
            if not unique_sorted:
                raise ValueError("No valid pages to delete")
            if len(unique_sorted) >= len(doc):
                raise ValueError("Cannot delete all pages in a document")
            for idx in unique_sorted:
                doc.delete_page(idx)
            self._commit(doc)
        return self.get_info()

    def rotate_pages(self, page_indices: list[int], angle: int) -> dict[str, Any]:
        if angle % 90 != 0:
            raise ValueError("Rotation angle must be a multiple of 90")
        with self._open() as doc:
            for idx in page_indices:
                if 0 <= idx < len(doc):
                    page = doc[idx]
                    page.set_rotation((page.rotation + angle) % 360)
            self._commit(doc)
        return self.get_info()

    def reorder_pages(self, new_order: list[int]) -> dict[str, Any]:
        with self._open() as doc:
            if len(new_order) != len(doc) or set(new_order) != set(range(len(doc))):
                raise ValueError("new_order must be a permutation of all page indices")
            doc.select(new_order)
            self._commit(doc)
        return self.get_info()

    def search(self, query: str, max_results: int = 200) -> list[dict[str, Any]]:
        q = query.strip()
        if not q:
            return []
        results: list[dict[str, Any]] = []
        with self._open() as doc:
            for idx in range(len(doc)):
                page = doc[idx]
                rects = page.search_for(q)
                if rects:
                    results.append(
                        {
                            "page_index": idx,
                            "count": len(rects),
                            "rects": [[round(r.x0, 2), round(r.y0, 2), round(r.x1, 2), round(r.y1, 2)] for r in rects],
                        }
                    )
                    if sum(r["count"] for r in results) >= max_results:
                        break
        return results

    def undo(self) -> dict[str, Any]:
        if not self.undo_stack:
            return self.get_info()
        self.redo_stack.append(self.pdf_bytes)
        self.pdf_bytes = self.undo_stack.pop()
        self.version += 1
        return self.get_info()

    def redo(self) -> dict[str, Any]:
        if not self.redo_stack:
            return self.get_info()
        self.undo_stack.append(self.pdf_bytes)
        self.pdf_bytes = self.redo_stack.pop()
        self.version += 1
        return self.get_info()

    def export_pdf(self, compress: bool = False) -> bytes:
        if not compress:
            return self.pdf_bytes
        with self._open() as doc:
            return doc.tobytes(garbage=4, deflate=True, clean=True)

    def add_markup(
        self,
        page_index: int,
        kind: str,
        color_hex: str = "#facc15",
        stroke_width: float = 2.5,
        bbox: list[float] | None = None,
        points: list[list[float]] | None = None,
    ) -> dict[str, Any]:
        """Add visual markup (highlight, rect, line, arrow, freehand draw) directly onto a page."""
        from converters_ocr import draw_arrow_on_shape

        rgb = _hex_to_rgb_float(color_hex)
        with self._open() as doc:
            if page_index < 0 or page_index >= len(doc):
                raise IndexError("Page index out of range")
            page = doc[page_index]
            rot = page.rotation % 360
            derot = page.derotation_matrix if rot != 0 else None

            def _pt(x: float, y: float) -> fitz.Point:
                p = fitz.Point(x, y)
                return p * derot if derot is not None else p

            def _rect(b: list[float]) -> fitz.Rect:
                r = fitz.Rect(b)
                return r * derot if derot is not None else r

            shape = page.new_shape()
            if kind == "highlight" and bbox:
                r = _rect(bbox)
                shape.draw_rect(r)
                shape.finish(color=None, fill=rgb, fill_opacity=0.36)
            elif kind == "rect" and bbox:
                r = _rect(bbox)
                shape.draw_rect(r)
                shape.finish(color=rgb, fill=None, width=max(0.75, stroke_width))
            elif kind == "line" and bbox:
                p0 = _pt(bbox[0], bbox[1])
                p1 = _pt(bbox[2], bbox[3])
                shape.draw_line(p0, p1)
                shape.finish(color=rgb, width=max(0.75, stroke_width), lineCap=1)
            elif kind == "arrow" and bbox:
                p0 = _pt(bbox[0], bbox[1])
                p1 = _pt(bbox[2], bbox[3])
                draw_arrow_on_shape(shape, p0, p1, rgb, max(0.75, stroke_width))
            elif kind == "draw" and points and len(points) >= 2:
                pts = [_pt(p[0], p[1]) for p in points]
                shape.draw_polyline(pts)
                shape.finish(color=rgb, width=max(0.75, stroke_width), lineCap=1, lineJoin=1)
            else:
                raise ValueError(f"Invalid markup payload for kind={kind}")

            shape.commit(overlay=True)
            self._commit(doc)
        return self.get_info()

    def apply_ocr(
        self,
        page_indices: list[int] | None = None,
        dpi: int = 180,
    ) -> dict[str, Any]:
        """Run offline RapidOCR and commit searchable/editable text layer (undoable via Ctrl+Z)."""
        from converters_ocr import run_ocr_on_pdf_bytes

        new_bytes, stats = run_ocr_on_pdf_bytes(self.pdf_bytes, page_indices=page_indices, dpi=dpi)
        self.undo_stack.append(self.pdf_bytes)
        if len(self.undo_stack) > MAX_UNDO_HISTORY:
            self.undo_stack.pop(0)
        self.redo_stack.clear()
        self.pdf_bytes = new_bytes
        self.version += 1
        info = self.get_info()
        info["ocr_stats"] = stats
        return info


class DocumentManager:
    def __init__(self) -> None:
        self._sessions: dict[str, DocumentSession] = {}

    def open_document(self, filename: str, pdf_bytes: bytes) -> DocumentSession:
        # Validate PDF opens cleanly
        with fitz.open(stream=pdf_bytes, filetype="pdf") as doc:
            if len(doc) == 0:
                raise ValueError("PDF has 0 pages")
        doc_id = uuid.uuid4().hex[:12]
        session = DocumentSession(doc_id=doc_id, filename=filename, pdf_bytes=pdf_bytes)
        self._sessions[doc_id] = session
        return session

    def create_blank(self, filename: str = "Untitled.pdf") -> DocumentSession:
        doc = fitz.open()
        doc.new_page(width=595, height=842)
        data = doc.tobytes(deflate=True)
        doc.close()
        return self.open_document(filename, data)

    def get(self, doc_id: str) -> DocumentSession:
        if doc_id not in self._sessions:
            raise KeyError(f"Document not found: {doc_id}")
        return self._sessions[doc_id]

    def close(self, doc_id: str) -> None:
        self._sessions.pop(doc_id, None)

    def list_docs(self) -> list[dict[str, Any]]:
        return [s.get_info() for s in self._sessions.values()]

from __future__ import annotations

import io
import time

import pymupdf as fitz
from fastapi.testclient import TestClient
from PIL import Image

from main import app
from pdf_engine import DocumentManager


def _make_png_bytes(color=(220, 40, 40), size=(80, 60)) -> bytes:
    img = Image.new("RGB", size, color)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def _make_sample_pdf(num_pages: int = 3, with_image: bool = False) -> bytes:
    doc = fitz.open()
    img_bytes = _make_png_bytes() if with_image else None
    for i in range(num_pages):
        page = doc.new_page(width=595, height=842)
        page.insert_text((72, 90), f"Invoice Title - Page {i + 1}", fontsize=18)
        page.insert_text((72, 140), f"Customer: Acme Corp | Amount: $1,250.00 | Ref #{1000 + i}", fontsize=11)
        if with_image and i == 0 and img_bytes:
            page.insert_image(fitz.Rect(72, 220, 232, 340), stream=img_bytes)
    data = doc.tobytes(deflate=True)
    doc.close()
    return data


def test_120_page_performance_and_page_operations():
    t0 = time.perf_counter()
    pdf_120 = _make_sample_pdf(num_pages=120)
    mgr = DocumentManager()
    session = mgr.open_document("big_report_120.pdf", pdf_120)

    info = session.get_info()
    assert info["page_count"] == 120

    # Render page 87 (0-based 86) & thumbnail
    png = session.render_page(86, dpi=144)
    assert png.startswith(b"\x89PNG")
    thumb = session.render_thumbnail(86)
    assert thumb.startswith(b"\x89PNG")

    # Search across all 120 pages
    matches = session.search("Ref #1099")
    assert len(matches) == 1
    assert matches[0]["page_index"] == 99

    # Delete 10 pages (pages 10..19)
    info = session.delete_pages(list(range(10, 20)))
    assert info["page_count"] == 110

    # Merge a 5-page PDF at the end
    extra_5 = _make_sample_pdf(num_pages=5)
    info = session.merge_pdf(extra_5)
    assert info["page_count"] == 115

    # Add 1 blank page
    info = session.add_blank_page(insert_at=0)
    assert info["page_count"] == 116

    # Extract 3 pages
    extracted_bytes = session.extract_pages([0, 50, 115])
    with fitz.open(stream=extracted_bytes, filetype="pdf") as ex_doc:
        assert len(ex_doc) == 3

    # Rotate & reorder
    info = session.rotate_pages([0], 90)
    assert info["pages"][0]["rotation"] == 90

    elapsed = time.perf_counter() - t0
    # Entire 120-page workflow must finish well under 5 seconds
    assert elapsed < 5.0, f"120-page workflow took too long: {elapsed:.2f}s"


def test_direct_inline_text_edit_and_undo_redo():
    mgr = DocumentManager()
    session = mgr.open_document("invoice.pdf", _make_sample_pdf(num_pages=2))

    elems = session.get_page_elements(0)
    assert len(elems["text_blocks"]) >= 2

    target_block = next(b for b in elems["text_blocks"] if "Acme Corp" in b["text"])
    session.edit_text_block(
        page_index=0,
        old_bbox=target_block["bbox"],
        new_text="Customer: Sample Corp | Amount: $2,499.00 | PAID",
        font_family="sans-serif",
        font_size=11.0,
        color_hex="#000000",
        bold=True,
    )

    assert len(session.search("Sample Corp")) == 1
    # Page 0 should no longer contain "Acme Corp" (Page 1 still untouched)
    acme_pages = [m["page_index"] for m in session.search("Acme Corp")]
    assert 0 not in acme_pages
    assert 1 in acme_pages

    # Undo restores original text on Page 0
    session.undo()
    acme_pages_after_undo = [m["page_index"] for m in session.search("Acme Corp")]
    assert 0 in acme_pages_after_undo
    assert len(session.search("Sample Corp")) == 0

    # Redo re-applies edited text
    session.redo()
    assert len(session.search("Sample Corp")) == 1


def test_image_object_move_replace_delete():
    mgr = DocumentManager()
    session = mgr.open_document("with_logo.pdf", _make_sample_pdf(num_pages=1, with_image=True))

    elems = session.get_page_elements(0)
    assert len(elems["images"]) == 1
    img = elems["images"][0]

    # Move & resize
    new_bbox = [250.0, 300.0, 420.0, 420.0]
    session.edit_image_object(
        page_index=0,
        action="move_resize",
        xref=img["xref"],
        old_bbox=img["bbox"],
        new_bbox=new_bbox,
    )
    elems2 = session.get_page_elements(0)
    assert len(elems2["images"]) == 1
    moved = elems2["images"][0]
    assert abs(moved["bbox"][0] - 250.0) < 5.0

    # Replace image
    green_png = _make_png_bytes(color=(30, 180, 70))
    session.edit_image_object(
        page_index=0,
        action="replace",
        xref=moved["xref"],
        old_bbox=moved["bbox"],
        new_bbox=moved["bbox"],
        new_image_bytes=green_png,
    )
    elems3 = session.get_page_elements(0)
    assert len(elems3["images"]) == 1

    # Delete image
    session.edit_image_object(
        page_index=0,
        action="delete",
        xref=elems3["images"][0]["xref"],
        old_bbox=elems3["images"][0]["bbox"],
    )
    elems4 = session.get_page_elements(0)
    assert len(elems4["images"]) == 0


def test_fastapi_endpoints_roundtrip():
    client = TestClient(app)
    r = client.get("/api/health")
    assert r.status_code == 200
    assert r.json()["status"] == "ok"

    pdf_bytes = _make_sample_pdf(num_pages=4)
    up = client.post("/api/docs/upload", files={"file": ("demo.pdf", pdf_bytes, "application/pdf")})
    assert up.status_code == 200
    doc_id = up.json()["doc_id"]
    assert up.json()["page_count"] == 4

    # Reorder pages
    re = client.post(f"/api/docs/{doc_id}/pages/reorder", json={"new_order": [3, 2, 1, 0]})
    assert re.status_code == 200

    # Download compressed PDF
    dl = client.get(f"/api/docs/{doc_id}/download?compress=true")
    assert dl.status_code == 200
    assert dl.content.startswith(b"%PDF")


def test_invoice_column_split_and_transparent_redaction_preserves_lines():
    # Create an invoice-like PDF with two columns on the same row and a horizontal border line
    doc = fitz.open()
    page = doc.new_page(width=595, height=842)
    page.insert_text((72, 200), "Total", fontsize=12)
    page.insert_text((280, 200), "$292.11 (includes GST)", fontsize=12)
    # Draw a black horizontal border line right below the text
    page.draw_line(fitz.Point(72, 206), fitz.Point(450, 206), color=(0, 0, 0), width=2)
    pdf_bytes = doc.tobytes(deflate=True)
    doc.close()

    mgr = DocumentManager()
    session = mgr.open_document("invoice_cols.pdf", pdf_bytes)

    # 1. Must split left column ("Total") and right column ("$292.11 (includes GST)") into 2 separate boxes
    elems = session.get_page_elements(0)
    texts = [b["text"] for b in elems["text_blocks"]]
    assert any("Total" in t and "292.11" not in t for t in texts), f"Columns were merged: {texts}"
    price_block = next(b for b in elems["text_blocks"] if "292.11" in b["text"])

    # 2. Edit only the right column to "$292.11" with transparent redaction
    session.edit_text_block(
        page_index=0,
        old_bbox=price_block["bbox"],
        new_text="$292.11",
        new_bbox=price_block["bbox"],
        font_family="sans-serif",
        font_size=12.0,
        color_hex="#000000",
        bold=True,
        bg_color="transparent",
    )

    # "Total" must still be untouched on the left, and "(includes GST)" must be gone
    assert len(session.search("Total")) == 1
    assert len(session.search("292.11")) == 1
    assert len(session.search("GST")) == 0

    # Verify edited text kept exact 12.0pt font size (did NOT shrink)
    elems_after = session.get_page_elements(0)
    edited_price = next(b for b in elems_after["text_blocks"] if "292.11" in b["text"])
    assert abs(edited_price["size"] - 12.0) < 0.2, f"Font shrank to {edited_price['size']}pt!"

    # 3. Verify the black horizontal border line at y=206 under x=300 was NOT erased
    png = session.render_page(0, dpi=72)
    im = Image.open(io.BytesIO(png)).convert("RGB")
    # Check dark pixels near (300, 206)
    dark_pixels = sum(
        1 for y in range(204, 209) for x in range(290, 320) if im.getpixel((x, y))[0] < 80
    )
    assert dark_pixels > 15, f"Border line was erased! Only {dark_pixels} dark pixels found."


def test_add_image_renders_visible_pixels_and_is_editable():
    mgr = DocumentManager()
    session = mgr.create_blank("img_test.pdf")

    # Create a bright red WebP image (tests Pillow normalization + self-contained XObject embedding)
    img = Image.new("RGB", (120, 80), (235, 30, 30))
    buf = io.BytesIO()
    img.save(buf, format="WEBP")
    webp_bytes = buf.getvalue()

    session.add_image(page_index=0, bbox=[100.0, 120.0, 260.0, 240.0], image_bytes=webp_bytes)

    # 1. Must render visible red pixels at (100..260, 120..226)
    png = session.render_page(0, dpi=72)
    rendered = Image.open(io.BytesIO(png)).convert("RGB")
    red_pixels = sum(
        1
        for y in range(130, 210)
        for x in range(110, 250)
        if rendered.getpixel((x, y))[0] > 200 and rendered.getpixel((x, y))[1] < 60
    )
    assert red_pixels > 5000, f"Inserted image not visible! Only {red_pixels} red pixels found."

    # 2. Must be detected in get_page_elements and cleanly deletable
    elems = session.get_page_elements(0)
    assert len(elems["images"]) == 1
    session.edit_image_object(
        page_index=0,
        action="delete",
        xref=elems["images"][0]["xref"],
        old_bbox=elems["images"][0]["bbox"],
    )
    elems_after = session.get_page_elements(0)
    assert len(elems_after["images"]) == 0


def test_add_image_on_rotated_pages_all_angles():
    img = Image.new("RGBA", (800, 600), (235, 30, 30, 255))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    png_bytes = buf.getvalue()

    for angle in (0, 90, 180, 270):
        mgr = DocumentManager()
        session = mgr.create_blank(f"rot_{angle}.pdf")
        if angle != 0:
            session.rotate_pages([0], angle)
        session.add_image(page_index=0, bbox=[100.0, 120.0, 260.0, 240.0], image_bytes=png_bytes)

        rendered_png = session.render_page(0, dpi=72)
        rendered = Image.open(io.BytesIO(rendered_png)).convert("RGB")
        red_pixels = sum(
            1
            for y in range(130, 230)
            for x in range(110, 250)
            if rendered.getpixel((x, y))[0] > 200 and rendered.getpixel((x, y))[1] < 60
        )
        assert red_pixels > 5000, f"Image invisible on {angle}° rotated page! ({red_pixels} red px)"
        # Element overlay box must also match visual coordinates (100, 120)
        elems = session.get_page_elements(0)
        assert len(elems["images"]) == 1
        bx0, by0 = elems["images"][0]["bbox"][0], elems["images"][0]["bbox"][1]
        assert abs(bx0 - 100.0) < 3.0 and abs(by0 - 120.0) < 3.0, f"Misaligned overlay on {angle}°: {(bx0, by0)}"


def test_move_transparent_signature_preserves_alpha_no_black_box():
    # Create a transparent RGBA signature PNG (transparent background + blue ink stripe)
    sig = Image.new("RGBA", (200, 80), (0, 0, 0, 0))
    for x in range(40, 160):
        for y in range(35, 45):
            sig.putpixel((x, y), (20, 60, 200, 255))
    buf = io.BytesIO()
    sig.save(buf, format="PNG")
    sig_bytes = buf.getvalue()

    mgr = DocumentManager()
    session = mgr.create_blank("sig_move.pdf")
    session.add_image(page_index=0, bbox=[80.0, 100.0, 240.0, 164.0], image_bytes=sig_bytes)

    elems = session.get_page_elements(0)
    assert len(elems["images"]) == 1
    img_obj = elems["images"][0]

    # Move & resize the transparent signature
    session.edit_image_object(
        page_index=0,
        action="move_resize",
        xref=img_obj["xref"],
        old_bbox=img_obj["bbox"],
        new_bbox=[200.0, 220.0, 380.0, 290.0],
    )

    # Render page and verify background inside the moved signature box is WHITE (not black!)
    rendered = Image.open(io.BytesIO(session.render_page(0, dpi=72))).convert("RGB")
    corner_px = rendered.getpixel((205, 225))
    assert corner_px[0] > 240 and corner_px[1] > 240 and corner_px[2] > 240, (
        f"Transparent signature background turned dark: {corner_px}"
    )


def test_markup_highlight_draw_rect_arrow_and_undo():
    mgr = DocumentManager()
    session = mgr.create_blank("markup.pdf")

    session.add_markup(0, kind="highlight", color_hex="#facc15", bbox=[50, 50, 250, 80])
    session.add_markup(0, kind="rect", color_hex="#ef4444", stroke_width=3.0, bbox=[60, 100, 260, 200])
    session.add_markup(0, kind="arrow", color_hex="#2563eb", stroke_width=2.5, bbox=[70, 240, 240, 300])
    session.add_markup(0, kind="draw", color_hex="#10b981", stroke_width=3.0, points=[[80, 320], [120, 350], [180, 330]])

    # Verify yellow highlight pixels actually rendered on the page
    rendered = Image.open(io.BytesIO(session.render_page(0, dpi=72))).convert("RGB")
    px = rendered.getpixel((120, 65))
    assert px[0] > 230 and px[1] > 210 and px[2] < 210, f"Highlight did not render: {px}"

    v_before = session.version
    session.undo()
    assert session.version == v_before + 1


def test_conversions_docx_xlsx_images_and_images_to_pdf():
    import zipfile
    from openpyxl import load_workbook

    client = TestClient(app)
    pdf_bytes = _make_sample_pdf(num_pages=2)
    up = client.post("/api/docs/upload", files={"file": ("report.pdf", pdf_bytes, "application/pdf")})
    assert up.status_code == 200
    doc_id = up.json()["doc_id"]

    # 1. PDF -> Word (.docx)
    r_docx = client.get(f"/api/docs/{doc_id}/export/docx")
    assert r_docx.status_code == 200
    assert r_docx.content.startswith(b"PK") and len(r_docx.content) > 1000

    # 2. PDF -> Excel (.xlsx)
    r_xlsx = client.get(f"/api/docs/{doc_id}/export/xlsx")
    assert r_xlsx.status_code == 200
    wb = load_workbook(io.BytesIO(r_xlsx.content))
    assert len(wb.sheetnames) >= 1

    # 3. PDF -> Images ZIP
    r_zip = client.get(f"/api/docs/{doc_id}/export/images?fmt=png&dpi=96")
    assert r_zip.status_code == 200
    with zipfile.ZipFile(io.BytesIO(r_zip.content)) as zf:
        assert "page_001.png" in zf.namelist()
        assert "page_002.png" in zf.namelist()

    # 4. Images -> Multi-page PDF
    img1 = _make_png_bytes(color=(200, 40, 40), size=(200, 150))
    img2 = _make_png_bytes(color=(40, 180, 40), size=(200, 150))
    r_from = client.post(
        "/api/docs/from-images",
        files=[
            ("files", ("one.png", img1, "image/png")),
            ("files", ("two.png", img2, "image/png")),
        ],
    )
    assert r_from.status_code == 200
    assert r_from.json()["page_count"] == 2


def test_offline_rapidocr_makes_scanned_pdf_searchable():
    # Build a rasterized image-only "scanned" PDF (zero text layer!)
    src = fitz.open()
    sp = src.new_page(width=595, height=300)
    sp.insert_text((60, 120), "INVOICE TOTAL 292.11", fontsize=28)
    scan_png = sp.get_pixmap(matrix=fitz.Matrix(2, 2), alpha=False).tobytes("png")
    src.close()

    scanned_doc = fitz.open()
    p = scanned_doc.new_page(width=595, height=300)
    p.insert_image(p.rect, stream=scan_png)
    scanned_bytes = scanned_doc.tobytes(deflate=True)
    scanned_doc.close()

    mgr = DocumentManager()
    session = mgr.open_document("scanned_invoice.pdf", scanned_bytes)
    assert len(session.search("INVOICE")) == 0  # confirms image-only scan

    info = session.apply_ocr(page_indices=[0], dpi=180)
    assert info["ocr_stats"]["pages_processed"] == 1
    assert info["ocr_stats"]["lines_detected"] >= 1
    assert len(session.search("INVOICE")) == 1

    # Converting an OCR'd scanned PDF to Word (.docx) must produce REAL editable text!
    from docx import Document as DocxDocument
    from converters_ocr import convert_pdf_to_docx_bytes

    docx_bytes = convert_pdf_to_docx_bytes(session.pdf_bytes)
    wd = DocxDocument(io.BytesIO(docx_bytes))
    all_word_text = "\n".join(p.text for p in wd.paragraphs) + "\n" + "\n".join(
        cell.text for tbl in wd.tables for row in tbl.rows for cell in row.cells
    )
    assert "INVOICE" in all_word_text.upper(), f"Scanned PDF -> DOCX had no editable text: {all_word_text!r}"


def test_scanned_invoice_layout_reconstruction_to_word():
    """Verify scanned PDF with logo, colored banner, table lines & colored text reconstructs into editable DOCX."""
    from docx import Document as DocxDocument
    from converters_ocr import convert_pdf_to_docx_bytes

    src = fitz.open()
    p = src.new_page(width=595, height=420)
    # Multi-color gradient logo box (rich graphic, not uniform)
    logo = Image.new("RGB", (80, 50), (30, 100, 220))
    for x in range(40, 80):
        for y in range(50):
            logo.putpixel((x, y), (240, 180, 20))
    lbuf = io.BytesIO()
    logo.save(lbuf, format="PNG")
    p.insert_image(fitz.Rect(40, 30, 120, 80), stream=lbuf.getvalue())

    # Colored header banner + white text
    p.draw_rect(fitz.Rect(140, 35, 550, 75), color=None, fill=(0.12, 0.25, 0.55))
    p.insert_text((160, 62), "TAX INVOICE", fontsize=20, color=(1, 1, 1))

    # Table divider lines + colored total
    p.draw_line(fitz.Point(40, 130), fitz.Point(550, 130), color=(0, 0, 0), width=1.5)
    p.insert_text((50, 155), "Subtotal", fontsize=14, color=(0, 0, 0))
    p.insert_text((420, 155), "$278.16", fontsize=14, color=(0, 0, 0))
    p.draw_line(fitz.Point(40, 175), fitz.Point(550, 175), color=(0, 0, 0), width=1.5)
    p.insert_text((50, 205), "Total", fontsize=15, color=(0.8, 0.1, 0.1))
    p.insert_text((420, 205), "$292.11", fontsize=15, color=(0.8, 0.1, 0.1))
    p.draw_line(fitz.Point(40, 225), fitz.Point(550, 225), color=(0, 0, 0), width=1.5)

    scan_png = p.get_pixmap(matrix=fitz.Matrix(2.5, 2.5), alpha=False).tobytes("png")
    src.close()

    scanned = fitz.open()
    sp = scanned.new_page(width=595, height=420)
    sp.insert_image(sp.rect, stream=scan_png)
    scanned_bytes = scanned.tobytes(deflate=True)
    scanned.close()

    docx_bytes = convert_pdf_to_docx_bytes(scanned_bytes)
    wd = DocxDocument(io.BytesIO(docx_bytes))
    all_text = "\n".join(par.text for par in wd.paragraphs) + "\n" + "\n".join(
        cell.text for tbl in wd.tables for row in tbl.rows for cell in row.cells
    )
    assert "INVOICE" in all_text.upper()
    assert "292.11" in all_text
    # Logo or graphic must be preserved in the DOCX (inline shapes or tables)
    assert len(wd.inline_shapes) >= 1 or len(wd.tables) >= 1, "Expected logo/table layout in DOCX!"







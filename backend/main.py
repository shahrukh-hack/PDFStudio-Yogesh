from __future__ import annotations

import os
import sys
from pathlib import Path
from typing import Optional

from fastapi import FastAPI, File, Form, HTTPException, Query, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from converters_ocr import (
    convert_pdf_to_docx_bytes,
    create_pdf_from_images_bytes,
    export_pdf_tables_to_xlsx_bytes,
    export_pdf_to_images_zip_bytes,
)
from pdf_engine import DocumentManager

app = FastAPI(title="Yogesh's PDF Studio API", version="1.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

manager = DocumentManager()


class PageIndicesRequest(BaseModel):
    pages: list[int] = Field(..., min_length=1)


class RotatePagesRequest(BaseModel):
    pages: list[int] = Field(..., min_length=1)
    angle: int = 90


class ReorderPagesRequest(BaseModel):
    new_order: list[int] = Field(..., min_length=1)


class AddBlankPageRequest(BaseModel):
    insert_at: Optional[int] = None
    width: Optional[float] = None
    height: Optional[float] = None


class EditTextRequest(BaseModel):
    old_bbox: list[float] = Field(..., min_length=4, max_length=4)
    new_text: str
    new_bbox: Optional[list[float]] = None
    font_family: str = "sans-serif"
    font_size: float = 11.0
    color_hex: str = "#000000"
    bold: bool = False
    italic: bool = False
    align: str = "left"
    bg_color: str = "transparent"


class AddTextRequest(BaseModel):
    bbox: list[float] = Field(..., min_length=4, max_length=4)
    text: str
    font_family: str = "sans-serif"
    font_size: float = 12.0
    color_hex: str = "#000000"
    bold: bool = False
    italic: bool = False
    align: str = "left"


class EditObjectRequest(BaseModel):
    action: str  # "delete" | "move_resize"
    xref: int = 0
    old_bbox: list[float] = Field(..., min_length=4, max_length=4)
    new_bbox: Optional[list[float]] = None


class MarkupRequest(BaseModel):
    kind: str  # "highlight" | "rect" | "line" | "arrow" | "draw"
    color_hex: str = "#facc15"
    stroke_width: float = 2.5
    bbox: Optional[list[float]] = None
    points: Optional[list[list[float]]] = None


class OcrRequest(BaseModel):
    pages: Optional[list[int]] = None
    dpi: int = 180


def _get_session(doc_id: str):
    try:
        return manager.get(doc_id)
    except KeyError:
        raise HTTPException(status_code=404, detail="Document session not found")


@app.get("/api/health")
def health():
    return {"status": "ok", "engine": "PyMuPDF", "open_docs": len(manager.list_docs())}


@app.get("/api/docs")
def list_docs():
    return {"docs": manager.list_docs()}


@app.post("/api/docs/upload")
async def upload_pdf(file: UploadFile = File(...)):
    data = await file.read()
    if not data:
        raise HTTPException(status_code=400, detail="Empty file uploaded")
    try:
        session = manager.open_document(file.filename or "Document.pdf", data)
        return session.get_info()
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Invalid PDF file: {exc}")


@app.post("/api/docs/new")
def create_blank_pdf(filename: str = Query("Untitled.pdf")):
    session = manager.create_blank(filename)
    return session.get_info()


@app.get("/api/docs/{doc_id}")
def get_doc_info(doc_id: str):
    return _get_session(doc_id).get_info()


@app.delete("/api/docs/{doc_id}")
def close_doc(doc_id: str):
    manager.close(doc_id)
    return {"closed": doc_id}


@app.get("/api/docs/{doc_id}/pages/{page_index}/render")
def render_page(doc_id: str, page_index: int, dpi: int = Query(144, ge=36, le=300)):
    session = _get_session(doc_id)
    try:
        png = session.render_page(page_index, dpi=dpi)
        return Response(
            content=png,
            media_type="image/png",
            headers={"Cache-Control": "private, max-age=3600"},
        )
    except IndexError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@app.get("/api/docs/{doc_id}/pages/{page_index}/thumb")
def render_thumb(doc_id: str, page_index: int, width: int = Query(170, ge=60, le=400)):
    session = _get_session(doc_id)
    try:
        png = session.render_thumbnail(page_index, target_width=width)
        return Response(
            content=png,
            media_type="image/png",
            headers={"Cache-Control": "private, max-age=3600"},
        )
    except IndexError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@app.get("/api/docs/{doc_id}/pages/{page_index}/elements")
def get_page_elements(doc_id: str, page_index: int):
    session = _get_session(doc_id)
    try:
        return session.get_page_elements(page_index)
    except IndexError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@app.post("/api/docs/{doc_id}/pages/{page_index}/edit-text")
def edit_text(doc_id: str, page_index: int, body: EditTextRequest):
    session = _get_session(doc_id)
    try:
        return session.edit_text_block(
            page_index=page_index,
            old_bbox=body.old_bbox,
            new_text=body.new_text,
            new_bbox=body.new_bbox,
            font_family=body.font_family,
            font_size=body.font_size,
            color_hex=body.color_hex,
            bold=body.bold,
            italic=body.italic,
            align=body.align,
            bg_color=body.bg_color,
        )
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/docs/{doc_id}/pages/{page_index}/add-text")
def add_text(doc_id: str, page_index: int, body: AddTextRequest):
    session = _get_session(doc_id)
    try:
        return session.add_text_box(
            page_index=page_index,
            bbox=body.bbox,
            text=body.text,
            font_family=body.font_family,
            font_size=body.font_size,
            color_hex=body.color_hex,
            bold=body.bold,
            italic=body.italic,
            align=body.align,
        )
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/docs/{doc_id}/pages/{page_index}/edit-object")
def edit_object(doc_id: str, page_index: int, body: EditObjectRequest):
    session = _get_session(doc_id)
    try:
        return session.edit_image_object(
            page_index=page_index,
            action=body.action,
            xref=body.xref,
            old_bbox=body.old_bbox,
            new_bbox=body.new_bbox,
        )
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/docs/{doc_id}/pages/{page_index}/replace-image")
async def replace_image(
    doc_id: str,
    page_index: int,
    file: UploadFile = File(...),
    xref: int = Form(0),
    x0: float = Form(...),
    y0: float = Form(...),
    x1: float = Form(...),
    y1: float = Form(...),
):
    session = _get_session(doc_id)
    img_bytes = await file.read()
    try:
        return session.edit_image_object(
            page_index=page_index,
            action="replace",
            xref=xref,
            old_bbox=[x0, y0, x1, y1],
            new_bbox=[x0, y0, x1, y1],
            new_image_bytes=img_bytes,
        )
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/docs/{doc_id}/pages/{page_index}/add-image")
async def add_image(
    doc_id: str,
    page_index: int,
    file: UploadFile = File(...),
    x0: float = Form(...),
    y0: float = Form(...),
    x1: float = Form(...),
    y1: float = Form(...),
):
    session = _get_session(doc_id)
    img_bytes = await file.read()
    try:
        return session.add_image(page_index=page_index, bbox=[x0, y0, x1, y1], image_bytes=img_bytes)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/docs/{doc_id}/merge")
async def merge_pdf(
    doc_id: str,
    file: UploadFile = File(...),
    insert_at: Optional[int] = Form(None),
):
    session = _get_session(doc_id)
    other_bytes = await file.read()
    try:
        return session.merge_pdf(other_bytes=other_bytes, insert_at=insert_at)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Merge failed: {exc}")


@app.post("/api/docs/{doc_id}/extract")
def extract_pages(doc_id: str, body: PageIndicesRequest):
    session = _get_session(doc_id)
    try:
        pdf_bytes = session.extract_pages(body.pages)
        stem = Path(session.filename).stem
        out_name = f"{stem}_extracted.pdf"
        return Response(
            content=pdf_bytes,
            media_type="application/pdf",
            headers={"Content-Disposition": f'attachment; filename="{out_name}"'},
        )
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/docs/{doc_id}/pages/add")
def add_blank_page(doc_id: str, body: AddBlankPageRequest):
    session = _get_session(doc_id)
    try:
        return session.add_blank_page(insert_at=body.insert_at, width=body.width, height=body.height)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/docs/{doc_id}/pages/delete")
def delete_pages(doc_id: str, body: PageIndicesRequest):
    session = _get_session(doc_id)
    try:
        return session.delete_pages(body.pages)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/docs/{doc_id}/pages/rotate")
def rotate_pages(doc_id: str, body: RotatePagesRequest):
    session = _get_session(doc_id)
    try:
        return session.rotate_pages(body.pages, body.angle)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/docs/{doc_id}/pages/reorder")
def reorder_pages(doc_id: str, body: ReorderPagesRequest):
    session = _get_session(doc_id)
    try:
        return session.reorder_pages(body.new_order)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.get("/api/docs/{doc_id}/search")
def search_doc(doc_id: str, q: str = Query(..., min_length=1)):
    session = _get_session(doc_id)
    return {"query": q, "matches": session.search(q)}


@app.post("/api/docs/{doc_id}/undo")
def undo(doc_id: str):
    return _get_session(doc_id).undo()


@app.post("/api/docs/{doc_id}/redo")
def redo(doc_id: str):
    return _get_session(doc_id).redo()


@app.get("/api/docs/{doc_id}/download")
def download_pdf(doc_id: str, compress: bool = Query(False)):
    session = _get_session(doc_id)
    data = session.export_pdf(compress=compress)
    safe_name = os.path.basename(session.filename) or "document.pdf"
    if not safe_name.lower().endswith(".pdf"):
        safe_name += ".pdf"
    return Response(
        content=data,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="{safe_name}"'},
    )


@app.post("/api/docs/{doc_id}/pages/{page_index}/markup")
def add_markup(doc_id: str, page_index: int, body: MarkupRequest):
    session = _get_session(doc_id)
    try:
        return session.add_markup(
            page_index=page_index,
            kind=body.kind,
            color_hex=body.color_hex,
            stroke_width=body.stroke_width,
            bbox=body.bbox,
            points=body.points,
        )
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/docs/{doc_id}/ocr")
def ocr_document(doc_id: str, body: OcrRequest):
    session = _get_session(doc_id)
    try:
        return session.apply_ocr(page_indices=body.pages, dpi=body.dpi)
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"OCR failed: {exc}")


@app.get("/api/docs/{doc_id}/export/docx")
def export_docx(doc_id: str):
    session = _get_session(doc_id)
    try:
        docx_bytes = convert_pdf_to_docx_bytes(session.pdf_bytes)
        stem = Path(session.filename).stem or "document"
        return Response(
            content=docx_bytes,
            media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            headers={"Content-Disposition": f'attachment; filename="{stem}.docx"'},
        )
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Word conversion failed: {exc}")


@app.get("/api/docs/{doc_id}/export/xlsx")
def export_xlsx(doc_id: str):
    session = _get_session(doc_id)
    try:
        xlsx_bytes, tables_found = export_pdf_tables_to_xlsx_bytes(session.pdf_bytes)
        stem = Path(session.filename).stem or "document"
        return Response(
            content=xlsx_bytes,
            media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            headers={
                "Content-Disposition": f'attachment; filename="{stem}_tables.xlsx"',
                "X-Tables-Found": str(tables_found),
            },
        )
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Excel export failed: {exc}")


@app.get("/api/docs/{doc_id}/export/images")
def export_images_zip(
    doc_id: str,
    fmt: str = Query("png"),
    dpi: int = Query(150, ge=72, le=300),
):
    session = _get_session(doc_id)
    try:
        zip_bytes = export_pdf_to_images_zip_bytes(session.pdf_bytes, fmt=fmt, dpi=dpi)
        stem = Path(session.filename).stem or "document"
        return Response(
            content=zip_bytes,
            media_type="application/zip",
            headers={"Content-Disposition": f'attachment; filename="{stem}_{fmt}.zip"'},
        )
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Image export failed: {exc}")


@app.post("/api/docs/from-images")
async def create_pdf_from_images(files: list[UploadFile] = File(...)):
    if not files:
        raise HTTPException(status_code=400, detail="No images uploaded")
    items: list[tuple[str, bytes]] = []
    for f in files:
        raw = await f.read()
        if raw:
            items.append((f.filename or "image.png", raw))
    try:
        pdf_bytes = create_pdf_from_images_bytes(items)
        first_stem = Path(items[0][0]).stem if items else "Images"
        session = manager.open_document(f"{first_stem}_combined.pdf", pdf_bytes)
        return session.get_info()
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Images to PDF failed: {exc}")


# Serve built frontend (supports both dev repo layout and PyInstaller frozen bundle)
if getattr(sys, "frozen", False) and hasattr(sys, "_MEIPASS"):
    _dist_dir = Path(sys._MEIPASS) / "frontend_dist"
else:
    _dist_dir = Path(__file__).resolve().parent.parent / "frontend" / "dist"

if _dist_dir.exists():
    app.mount("/", StaticFiles(directory=str(_dist_dir), html=True), name="static")

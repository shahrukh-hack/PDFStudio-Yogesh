# PDF Studio

A fast, 100% local PDF editor inspired by PDF-XChange Pro — powered by **React + TypeScript** on the frontend and **Python + PyMuPDF (MuPDF C engine)** on the backend, designed to be packaged as a lightweight **Tauri (Rust)** desktop app or hosted on your office LAN.

## Features (Phase 1–3 Built & Verified)

- **100+ Page Virtualized Viewer:** Only visible pages and thumbnails are rendered in memory (flat RAM usage, smooth scrolling).
- **Multi-Tab Workspace:** Open multiple PDFs side-by-side or drag-and-drop files onto the window.
- **Page Organizer:** Drag-and-drop reorder, **Merge PDFs**, **Extract selected pages**, **Add blank pages**, **Rotate 90°**, **Delete pages**.
- **Direct Inline Text Editing:** Click any text block on a page to edit it directly like a document with font family, size, bold/italic, color, background fill, and automatic line reflow.
- **Object Editing:** Select any image/logo object on a page to **drag-to-move**, **resize**, **replace**, or **delete**, plus insert new images/text boxes anywhere.
- **Full-Text Search & Undo/Redo:** Instant search across all pages with visual highlights + `Ctrl+Z` / `Ctrl+Y` undo/redo history.
- **Save & Compress:** Export standard or garbage-collected compressed PDFs.

## Quick Start (Windows)

```powershell
# Run the built studio (serves both UI and API on http://localhost:8765)
.\start_pdf_studio.ps1
```

Or run in development mode (hot-reload):

```powershell
# Terminal 1 — Backend
cd backend
.\.venv\Scripts\uvicorn.exe main:app --reload --port 8765

# Terminal 2 — Frontend
cd frontend
npm run dev
```

## Roadmap

- **Phase 4:** Annotations (highlight, draw, sticky notes, stamps), fillable AcroForms, true structural redaction, password protect/unlock.
- **Phase 5:** OCR for scanned PDFs (Tesseract), PDF ↔ Images/Office conversion, and **Tauri (Rust)** standalone Windows `.exe` packaging.

<p align="center">
  <img src="frontend/public/logo.png" alt="Yogesh's PDF Studio Logo" width="110" />
</p>

<h1 align="center">Yogesh's PDF Studio PRO</h1>

<p align="center">
  A fast, 100% offline &amp; private PDF editor for Windows — edit text directly like a document, sign PDFs, move or replace images, merge, reorder, and extract pages without subscriptions or cloud uploads.
</p>

---

## Quick Download & Run (Windows — No Installation Needed)

You do **not** need Python, Node.js, or any technical setup to use this app:

1. Go to the **[Latest Release](https://github.com/shahrukh-hack/PDFStudio-Yogesh/releases/tag/latest)** page.
2. Download **`YogeshPDFStudio-Portable-Win64.zip`**.
3. Right-click the ZIP file and select **Extract All...** (for example, to your Desktop or Documents).
4. Open the extracted **`YogeshPDFStudio`** folder and double-click **`YogeshPDFStudio.exe`**.

> **First time only (Windows Security popup):**  
> Because this is an independent open-source app, Windows Defender SmartScreen may show *"Windows protected your PC"* on the first launch. Click **More info → Run anyway** once, and Windows will remember it.

The app opens automatically in your browser (Edge / Chrome) and runs **100% locally on your PC** — your PDFs never leave your computer. Click **Quit App** in the small control window when finished.

---

## Key Features

| Category | What You Can Do |
| :--- | :--- |
| **Fast 100+ Page Viewer** | Open large PDFs (100+ pages) smoothly with virtualized rendering, multi-tab support, zoom, jump-to-page, and full-text search with highlights. |
| **Direct Inline Text Editing** | Click any text on a page to edit it directly like a Word document. Automatically preserves table columns, exact font sizes, and underlying borders/backgrounds. |
| **Add & Drag Text** | Drop a new text box anywhere on a page, drag it to the exact spot, resize it, and click outside to auto-save. |
| **Edit Images & Objects** | Click any image or logo to drag, resize (auto-saves on release), replace with another image, or press `Delete` to remove. |
| **Sign Documents** | Built-in **Sign Studio** — draw with your mouse, type in cursive script, or upload a transparent signature image. Saves your signature locally for 1-click reuse. |
| **Organize Pages** | Drag-and-drop thumbnails to reorder pages, use **Move p.X → #** for large files, **Merge** multiple PDFs, **Extract custom page ranges** (e.g. `1-3, 5, 8-12`, Odd/Even), **Add blank pages**, **Rotate 90°**, and **Delete**. |
| **Undo / Redo & Compress** | Full `Ctrl+Z` / `Ctrl+Y` history and 1-click **Save** or **Compress** export. |

---

## Architecture

- **Frontend:** React + TypeScript + Vite (desktop-style labeled ribbon UI + virtualized canvas)
- **PDF Engine:** Python + FastAPI + **PyMuPDF** (native C MuPDF engine)
- **Packaging:** PyInstaller portable Windows bundle built automatically via GitHub Actions

---

## For Developers: Run From Source

### Prerequisites
- Python 3.12+
- Node.js 20+

### 1. Setup Backend
```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\pip.exe install -r requirements.txt
```

### 2. Setup Frontend & Build
```powershell
cd frontend
npm install
npm run build
```

### 3. Launch Locally (or on Office/Home LAN)
```powershell
.\start_pdf_studio.ps1
```
Open **http://localhost:8765** in your browser.

### 4. Run Tests
```powershell
cd backend
.\.venv\Scripts\pytest.exe -v
```

### 5. Build Portable Windows ZIP Locally
```powershell
.\build_portable.ps1
```
Output is written to `release/YogeshPDFStudio-Portable-Win64.zip`.

---

## Roadmap

- **Annotations & Markup:** Text highlighter, freehand pen, arrows/shapes, sticky notes, and stamps (`PAID`, `APPROVED`, `CONFIDENTIAL`).
- **Security & Forms:** Permanent area redaction, password protect/unlock, and interactive AcroForms.
- **OCR & Conversions:** Searchable/editable scanned PDFs via Tesseract OCR and PDF ↔ Office/Images export.

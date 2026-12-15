from __future__ import annotations

import os
import socket
import sys
import threading
import time
import urllib.request
import webbrowser
from pathlib import Path

import uvicorn

from main import app


def find_free_port(preferred: int = 8765) -> int:
    for port in (preferred, 8766, 8767, 8768, 0):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            try:
                s.bind(("127.0.0.1", port))
                return int(s.getsockname()[1])
            except OSError:
                continue
    return 8765


def wait_for_server(port: int, timeout: float = 12.0) -> bool:
    deadline = time.time() + timeout
    url = f"http://127.0.0.1:{port}/api/health"
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=1.0) as resp:
                if resp.status == 200:
                    return True
        except Exception:
            time.sleep(0.15)
    return False


def main() -> None:
    port = find_free_port(8765)
    url = f"http://127.0.0.1:{port}"

    # Disable uvicorn's default console logging config so --windowed/.exe never fails on None stdout
    config = uvicorn.Config(
        app,
        host="127.0.0.1",
        port=port,
        log_level="warning",
        log_config=None,
    )
    server = uvicorn.Server(config)
    server_thread = threading.Thread(target=server.run, daemon=True)
    server_thread.start()

    ready = wait_for_server(port)
    if ready and os.environ.get("PDFSTUDIO_NO_BROWSER") != "1":
        webbrowser.open(url)

    # Headless self-test mode (used by automated verification)
    if os.environ.get("PDFSTUDIO_HEADLESS_TEST") == "1":
        print(f"READY:{url}", flush=True)
        time.sleep(float(os.environ.get("PDFSTUDIO_TEST_SECONDS", "5")))
        server.should_exit = True
        server_thread.join(timeout=3)
        return

    # Clean lightweight desktop control window (keeps server alive & exits cleanly on close)
    try:
        import tkinter as tk

        root = tk.Tk()
        root.title("Yogesh's PDF Studio PRO")
        root.geometry("360x165")
        root.resizable(False, False)
        root.configure(bg="#14171d")

        # Set window icon if available
        if getattr(sys, "frozen", False) and hasattr(sys, "_MEIPASS"):
            ico_path = Path(sys._MEIPASS) / "app_icon.ico"
        else:
            ico_path = Path(__file__).resolve().parent / "app_icon.ico"
        if ico_path.exists():
            try:
                root.iconbitmap(str(ico_path))
            except Exception:
                pass

        tk.Label(
            root,
            text="Yogesh's PDF Studio PRO",
            fg="#f1f5f9",
            bg="#14171d",
            font=("Segoe UI", 13, "bold"),
        ).pack(pady=(16, 4))

        tk.Label(
            root,
            text=f"Running locally on {url}\nKeep this small window open while editing PDFs.",
            fg="#94a3b8",
            bg="#14171d",
            font=("Segoe UI", 9),
            justify="center",
        ).pack(pady=(0, 14))

        btn_frame = tk.Frame(root, bg="#14171d")
        btn_frame.pack()

        tk.Button(
            btn_frame,
            text="Open in Browser",
            command=lambda: webbrowser.open(url),
            bg="#2563eb",
            fg="#ffffff",
            activebackground="#1d4ed8",
            activeforeground="#ffffff",
            relief="flat",
            padx=14,
            pady=6,
            font=("Segoe UI", 9, "bold"),
            cursor="hand2",
        ).pack(side="left", padx=6)

        def on_quit() -> None:
            server.should_exit = True
            root.destroy()

        tk.Button(
            btn_frame,
            text="Quit App",
            command=on_quit,
            bg="#2e3440",
            fg="#e2e8f0",
            activebackground="#ef4444",
            activeforeground="#ffffff",
            relief="flat",
            padx=14,
            pady=6,
            font=("Segoe UI", 9),
            cursor="hand2",
        ).pack(side="left", padx=6)

        root.protocol("WM_DELETE_WINDOW", on_quit)
        root.mainloop()
        server.should_exit = True
        server_thread.join(timeout=3)
    except Exception:
        # Fallback if tkinter is unavailable: keep serving until interrupted
        try:
            while server_thread.is_alive():
                time.sleep(0.5)
        except KeyboardInterrupt:
            server.should_exit = True


if __name__ == "__main__":
    main()

# Windows GUI verification — 0.1.1

The unpacked Windows x64 Electron application was launched through the native desktop on 2026-12-06.

- A real “局域听 · LAN Audio” window loaded its loopback HTTP listener page.
- The page displayed LAN connection addresses and the current pairing code.
- Clicking Connect completed pairing and enabled Start listening.
- Clicking Start listening changed the visible status to “监听已开启” and enabled Stop.
- Clicking Stop displayed “监听已停止，可再次点击开始监听。”

This verifies the unpacked desktop application and its controls. It does not verify phone capture, audible end-to-end playback, latency, or the portable EXE wrapper. The latter requires the Windows CI build and smoke check.

During the user's subsequent phone test, the user reported a normal connection. A later native window observation showed “正在传音” with more than 26 MB received. This confirms an active sender reaching the listener; the user has not yet separately confirmed audible microphone/internal playback, latency, or long-running stability.

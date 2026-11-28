' Opens the intercom panel running on the server amanatresidence (via Tailscale).
' Nothing runs on this PC: the panel works on the server around the clock.
Set sh = CreateObject("WScript.Shell")
sh.Run "https://100.86.49.22:8443/"

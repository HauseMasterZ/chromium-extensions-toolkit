# Chromium Toolkit
<p align="center">
  <img width="307" height="472" alt="image" src="https://github.com/user-attachments/assets/2caabf39-e401-491c-aaa0-f59275514db6" />
</p>

Features
- [YT Float](https://github.com/HauseMasterZ/youtube_floating_search)
- [NewTab](https://github.com/HauseMasterZ/chromium-newtab-extension)
- [CopyOnSelect](https://github.com/HauseMasterZ/copy-on-select)
- [YTMusicAudio](https://github.com/HauseMasterZ/yt-music-audio)
- [PasteGo](https://github.com/HauseMasterZ/paste-go)
- [Whatsapp Wide Layout](https://github.com/HauseMasterZ/WhatsApp-Web-Style-Tweaks)
- [Whatsapp Virtual Cam](https://github.com/HauseMasterZ/whatsapp-spoof-video)
- [AutoDarkMode](https://github.com/HauseMasterZ/auto-dark-mode)
- Tab volume control
- Tab group launchers
- Word clock display
- Local weather display
- Hardware telemetry panel
- Monitor hardware controls
- Wireless mouse controls
- Per monitor default zoom
- Per monitor incognito zoom
- Custom video seek step
- Alt select clipboard paste
- Force copy override
- Force paste override
- Clipboard reverse image search
- Reverse phone number lookup
- Product price history lookup
- Temporary email inbox client
- Signup credential generator
- Signup form autofill
- Verification email inbox watcher
- URL shortener resolver
- URL tracking parameter stripper
- Copy clean URL shortcut
- Copy raw link address
- Link security scanning
- Duplicate active tab shortcut
- Close other tabs shortcut
- Close all windows shortcut
- Clear browsing data shortcut
- Sleep background tabs shortcut
- Restore closed window shortcut
- Snap tab across monitors
- Bulk AI thread deletion
- Forum user history viewer

# INSTALLATION
- Download zip by using [this link](https://github.com/HauseMasterZ/chromium-extensions-toolkit/releases/latest/download/Toolkit.zip)
- Extract zip to any folder
- Enable Developer mode in extension setting at ```chrome://extensions```
- Select load Unpacked Extension and select the extracted folder.

# Native Host Registration

To enable hardware telemetry and DDC/CI monitor panel controls on the New Tab page:

1. Navigate to `Toolkit/native-host/`.
2. Execute `setup-host.ps1` in PowerShell (`powershell -ExecutionPolicy Bypass -File .\setup-host.ps1`).

The installer will automatically pair your extension ID, configure the native host manifest with your local path, and register the native messaging host in the Windows Registry for Google Chrome and Chromium.
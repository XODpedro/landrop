<div align="center">

<img src="build/icon.png" width="96" alt="LAN Drop icon">

# LAN Drop

**Send files between your computers and your phone over Wi-Fi.**<br>
No cloud, no cables, no accounts. Windows, macOS and Linux.

[Download](https://github.com/XODpedro/landrop/releases/latest) · [How it works](#how-it-works) · [Build from source](#build-from-source)

</div>

---

## What it does

- **Computer to computer.** Open LAN Drop on two computers on the same network and they find each other. Drop files or whole folders on a device and they go straight across.
- **You stay in control.** Nothing lands on your computer until you press **Accept**.
- **Phone, no app needed.** Scan the QR code with your phone camera. Your phone can send photos and files to the computer, and download anything you drop on the phone tile.
- **Works even when the router keeps devices apart.** On Windows, LAN Drop can turn on the PC's own Wi-Fi (mobile hotspot) and show two QR codes: one to join it, one to open LAN Drop. Still no internet needed.
- **Fast.** Files go directly over your local network at full Wi-Fi or cable speed. A 1 GB video takes seconds, not minutes.
- **Private.** Nothing goes through the internet. There is no server, no sign-up and no tracking.

## Screenshots

<p align="center"><img src="docs/windows.png" alt="LAN Drop on Windows 11 receiving photos from an iPhone" width="860"></p>
<p align="center"><sub>On Windows 11, right after receiving two photos from an iPhone.</sub></p>

<p align="center"><img src="docs/desktop.png" alt="LAN Drop window with a computer and a phone connected" width="820"></p>

<table>
<tr>
<td width="62%"><img src="docs/accept.png" alt="Accepting files from another computer"></td>
<td width="38%"><img src="docs/phone.png" alt="The phone page in the browser"></td>
</tr>
<tr>
<td align="center"><sub>Nothing arrives until you accept</sub></td>
<td align="center"><sub>Your phone, in the browser</sub></td>
</tr>
</table>

<sub>From a test run with two computers and an iPhone.</sub>

## Download

Get the latest version from [Releases](https://github.com/XODpedro/landrop/releases/latest):

| System | File |
| --- | --- |
| Windows | `LAN-Drop-x.y.z-setup.exe` (installer) or `LAN-Drop-x.y.z-portable.exe` (no install) |
| macOS (Apple Silicon) | `LAN-Drop-x.y.z-mac-arm64.dmg` |
| macOS (Intel) | `LAN-Drop-x.y.z-mac-x64.dmg` |
| Linux | `.AppImage` or `.deb` |

**First start**

- **Windows** asks whether LAN Drop may use the network. Allow it on **private networks**, otherwise other devices can't see it. The app isn't signed yet, so SmartScreen may say "Windows protected your PC": click **More info → Run anyway**.
- **macOS** asks for **Local Network** access. Allow it. The app isn't notarized yet, so the first time right-click the app and choose **Open**.

## How to use it

1. Open LAN Drop on each computer. They show up under **Devices on this network** within a few seconds.
2. Drag files or folders onto a device, or click it to pick files.
3. The other computer asks to **Accept** or **Decline**. Accepted files are saved to `Downloads/LAN Drop` (you can change this at the bottom of the window).

**With your phone**

1. Scan the QR code on the right with your phone camera and open the link.
2. Tap **Send to …** to pick photos or files. They arrive on the computer right away.
3. Drop files on the **phone tile** on the computer. They appear on your phone under **From …**, ready to download.

**Devices don't show up, or the phone says it can't connect?**

1. **Windows Firewall.** Click **Allow LAN Drop in Windows Firewall** under the QR code. It only lets in devices from your local network.
2. **Same network.** Both devices must be on the same Wi-Fi, without a VPN.
3. **Client isolation.** Many home routers, guest networks, offices and universities keep Wi-Fi devices apart, so they can't talk to each other.
   - **On Windows:** click **Use this PC's own Wi-Fi**. Scan the first QR code to join the PC's Wi-Fi, then the second to open LAN Drop. LAN Drop turns the hotspot off again when you close it.
   - **Anywhere:** turn off "client isolation" / "AP isolation" in the router, connect the computer to the router by cable, or turn on your phone's hotspot and connect the computer to it.

You can also use **Add by IP** with the address shown at the top of the other computer.

## How it works

| Part | What it does |
| --- | --- |
| Discovery | Every copy says "I'm here" with a small UDP broadcast on port `47820` every 2 seconds. Devices that go quiet for 7 seconds disappear. |
| Transfer | Each copy runs a small HTTP server on port `47821`. The sender first sends an offer (names and sizes); files only stream across after the other side accepts. Files are written to a `.part` file and renamed when every byte has arrived. |
| Phone | The same server serves a mobile page. The QR code holds a secret key made fresh each time the app starts, so only someone who can see your screen can connect. |
| Safety | Names from other devices are cleaned (no `..`, no reserved names), folders keep their shape, and nothing is ever overwritten: a second `photo.jpg` becomes `photo (2).jpg`. |

Built with [Electron](https://www.electronjs.org/). The only dependency is [`qrcode`](https://github.com/soldair/node-qrcode).

```
src/
  main.js          window, settings, IPC
  preload.js       the bridge the window may use
  core/
    discovery.js   UDP "I'm here" messages
    server.js      offers, uploads, phone page and phone API
    client.js      sending files and folders
    hotspot.js     Windows mobile hotspot (WinRT tethering API)
    util.js        network addresses, safe file names
  phone/index.html the page your phone opens
  ui/              the desktop window
test/              transfer and discovery tests
```

## Build from source

You need [Node.js](https://nodejs.org/) 20 or newer.

```bash
git clone https://github.com/XODpedro/landrop.git
cd landrop
npm install
npm start          # run it
npm test           # run the tests
npm run dist:win   # or dist:mac / dist:linux
```

Releases are built for every system by GitHub Actions when a version tag is pushed.

## License

[AGPL-3.0](LICENSE). You can use, change and share LAN Drop. If you share a changed version, keep the "Made by XODpedro" credit visible in the app (see [NOTICE](NOTICE)).

<div align="center"><sub>Made by <a href="https://github.com/XODpedro">XODpedro</a></sub></div>

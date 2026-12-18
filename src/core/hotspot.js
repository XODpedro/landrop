'use strict';
// Windows "Mobile hotspot": the computer makes its own Wi-Fi network, so a phone can
// reach LAN Drop even when the router keeps Wi-Fi devices apart (client isolation).
// Uses the WinRT tethering API through Windows PowerShell 5.1; no admin rights needed.
const { execFile } = require('child_process');

const PRELUDE = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation` + '`' + String.raw`1' })[0]
function Await($op, $type) { $t = $asTaskGeneric.MakeGenericMethod($type).Invoke($null, @($op)); $t.Wait(-1) | Out-Null; $t.Result }
$null = [Windows.Networking.Connectivity.NetworkInformation, Windows.Networking.Connectivity, ContentType = WindowsRuntime]
$null = [Windows.Networking.NetworkOperators.NetworkOperatorTetheringManager, Windows.Networking.NetworkOperators, ContentType = WindowsRuntime]
$cp = [Windows.Networking.Connectivity.NetworkInformation]::GetInternetConnectionProfile()
if ($cp -eq $null) { @{ ok = $false; error = 'no-connection' } | ConvertTo-Json -Compress; exit }
$cap = [Windows.Networking.NetworkOperators.NetworkOperatorTetheringManager]::GetTetheringCapabilityFromConnectionProfile($cp)
if ($cap.ToString() -ne 'Enabled') { @{ ok = $false; error = 'capability'; detail = $cap.ToString() } | ConvertTo-Json -Compress; exit }
$tm = [Windows.Networking.NetworkOperators.NetworkOperatorTetheringManager]::CreateFromConnectionProfile($cp)
function Report($extra) {
  $c = $tm.GetCurrentAccessPointConfiguration()
  $r = @{ ok = $true; state = $tm.TetheringOperationalState.ToString(); ssid = $c.Ssid; passphrase = $c.Passphrase; clients = $tm.ClientCount }
  if ($extra) { foreach ($k in $extra.Keys) { $r[$k] = $extra[$k] } }
  $r | ConvertTo-Json -Compress
}
`;

const ACTIONS = {
  status: 'Report $null',
  start: String.raw`
if ($tm.TetheringOperationalState.ToString() -ne 'On') {
  $res = Await ($tm.StartTetheringAsync()) ([Windows.Networking.NetworkOperators.NetworkOperatorTetheringOperationResult])
  if ($res.Status.ToString() -ne 'Success') { @{ ok = $false; error = 'start'; detail = $res.Status.ToString(); message = $res.AdditionalErrorMessage } | ConvertTo-Json -Compress; exit }
  Report @{ startedByUs = $true }
} else { Report @{ startedByUs = $false } }`,
  stop: String.raw`
if ($tm.TetheringOperationalState.ToString() -eq 'On') { $null = Await ($tm.StopTetheringAsync()) ([Windows.Networking.NetworkOperators.NetworkOperatorTetheringOperationResult]) }
Report $null`,
};

function script(action) {
  if (!ACTIONS[action]) throw new Error('unknown action');
  return `try {\n${PRELUDE}\n${ACTIONS[action]}\n} catch { @{ ok = $false; error = 'exception'; message = $_.Exception.Message } | ConvertTo-Json -Compress }`;
}

function run(action, timeout = 30000) {
  return new Promise((resolve) => {
    // For trying the window on other systems: LANDROP_FAKE_HOTSPOT=1
    if (process.env.LANDROP_FAKE_HOTSPOT) return resolve({ ok: true, state: action === 'stop' ? 'Off' : 'On', ssid: 'LAPTOP-6RIHA6CR 4821', passphrase: '72a#Lk90', clients: 0, startedByUs: action === 'start' });
    if (process.platform !== 'win32') return resolve({ ok: false, error: 'unsupported' });
    const encoded = Buffer.from(script(action), 'utf16le').toString('base64');
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], { windowsHide: true, timeout }, (err, stdout) => {
      const line = String(stdout || '').trim().split(/\r?\n/).filter(Boolean).pop() || '';
      try { return resolve(JSON.parse(line)); } catch {}
      resolve({ ok: false, error: 'exception', message: err ? String(err.message || err) : 'No answer from PowerShell' });
    });
  });
}

/** A "join this Wi-Fi" QR payload that iPhone and Android cameras understand. */
function wifiQrText(ssid, passphrase) {
  const esc = (s) => String(s).replace(/([\\;,:"])/g, '\\$1');
  return `WIFI:T:WPA;S:${esc(ssid)};P:${esc(passphrase)};;`;
}

/** Plain-language reason for a failure, for the window. */
function explain(r) {
  if (!r || r.ok) return null;
  switch (r.error) {
    case 'unsupported': return 'Only available on Windows.';
    case 'no-connection': return 'Connect this computer to a network first. Windows only shares a hotspot from an existing connection.';
    case 'capability': return r.detail === 'DisabledByGroupPolicy' ? 'Mobile hotspot is turned off by your organization.'
      : r.detail === 'DisabledBySystemCapability' || r.detail === 'DisabledByHardwareLimitation' ? "This computer's Wi-Fi card can't make a hotspot."
        : `Windows says mobile hotspot isn't available here (${r.detail}).`;
    case 'start': return r.detail === 'WiFiDeviceOff' ? 'Turn Wi-Fi on first.' : `Windows couldn't start the hotspot (${r.detail}${r.message ? ': ' + r.message : ''}).`;
    default: return "Windows couldn't start the hotspot" + (r.message ? `: ${r.message}` : '.');
  }
}

module.exports = { run, wifiQrText, explain, script };

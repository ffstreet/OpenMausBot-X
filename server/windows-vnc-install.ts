import { spawn } from "node:child_process";
import { RemoteDesktop } from "./remote-desktop.ts";
import { prepareRemoteSsh } from "./remote-ssh.ts";

type WindowsVncTarget = Extract<ConstructorParameters<typeof RemoteDesktop>[0], { kind: "windows-vnc-ssh" }>;

const installScript = String.raw`
$ErrorActionPreference = 'Stop'
$port = [int][Console]::ReadLine()
$password = [Console]::ReadLine()
if (-not [Environment]::Is64BitProcess -or $env:PROCESSOR_ARCHITECTURE -ne 'AMD64') { exit 10 }
$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { exit 11 }
if ($port -lt 1 -or $port -gt 65535 -or $password -cnotmatch '^[!-~]{8}$') { exit 12 }
$mutex = New-Object Threading.Mutex($false, 'Global\OpenMausBotTightVNCInstall')
try {
  if (-not $mutex.WaitOne(0)) { exit 13 }
} catch [Threading.AbandonedMutexException] {}
$installer = $null
try {
  # TightVNC 2.8.91 stores the eight-byte password using DES with a bit-reversed fixed key.
  $des = [Security.Cryptography.DES]::Create()
  try {
    $des.Mode = 'ECB'
    $des.Padding = 'None'
    $des.Key = [byte[]](232, 74, 214, 96, 196, 114, 26, 224)
    $encrypted = $des.CreateEncryptor().TransformFinalBlock([Text.Encoding]::ASCII.GetBytes($password), 0, 8)
  } finally { $des.Dispose() }
  $config = 'HKLM:\SOFTWARE\TightVNC\Server'
  $config32 = 'HKLM:\SOFTWARE\WOW6432Node\TightVNC\Server'
  $settings = Get-ItemProperty $config -ErrorAction SilentlyContinue
  $service = Get-Service tvnserver -ErrorAction SilentlyContinue
  if ($settings.OpenMausBotManaged -eq 1) {
    if ([Convert]::ToBase64String([byte[]]$settings.Password) -cne [Convert]::ToBase64String($encrypted) -or
        $settings.RfbPort -ne $port -or $settings.LoopbackOnly -ne 1 -or $settings.AllowLoopback -ne 1 -or
        $settings.UseVncAuthentication -ne 1 -or $settings.AcceptHttpConnections -ne 0) { exit 14 }
  } else {
    $installed = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*',
      'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*' -ErrorAction SilentlyContinue |
      Where-Object { $_.DisplayName -like 'TightVNC*' }
    if ($service -or $settings -or (Test-Path $config32) -or $installed) { exit 14 }
  }
  if (-not $service -or $service.Status -ne 'Running') {
    if (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue) { exit 15 }
  }
  if (-not $service) {
    $installer = Join-Path $env:TEMP ('omb-tightvnc-' + [Guid]::NewGuid().ToString('N') + '.msi')
    Invoke-WebRequest -UseBasicParsing -TimeoutSec 30 -Uri 'https://www.tightvnc.com/download/2.8.91/tightvnc-2.8.91-gpl-setup-64bit.msi' -OutFile $installer
    if ((Get-FileHash -Algorithm SHA256 $installer).Hash -ne '1E62D0C6A61EA0CBE8427C1ED4A926E84C53B0DA85BF97056BD2261A88AC8BF8') { exit 16 }
    if (-not (Test-Path $config)) { New-Item $config -Force | Out-Null }
    New-ItemProperty $config -Name Password -PropertyType Binary -Value $encrypted -Force | Out-Null
    $values = @{ RfbPort = $port; AllowLoopback = 1; LoopbackOnly = 1; AcceptHttpConnections = 0;
      UseVncAuthentication = 1; AcceptRfbConnections = 0; RunControlInterface = 0; OpenMausBotManaged = 1 }
    foreach ($entry in $values.GetEnumerator()) {
      New-ItemProperty $config -Name $entry.Key -PropertyType DWord -Value $entry.Value -Force | Out-Null
    }
    $arguments = @('/i', ('"' + $installer + '"'), '/quiet', '/norestart', 'ADDLOCAL=Server',
      'SERVER_REGISTER_AS_SERVICE=1', 'SERVER_ADD_FIREWALL_EXCEPTION=0', 'SERVER_ALLOW_SAS=0',
      'SET_ACCEPTRFBCONNECTIONS=1', 'VALUE_OF_ACCEPTRFBCONNECTIONS=0',
      'SET_ALLOWLOOPBACK=1', 'VALUE_OF_ALLOWLOOPBACK=1', 'SET_LOOPBACKONLY=1', 'VALUE_OF_LOOPBACKONLY=1',
      'SET_USEVNCAUTHENTICATION=1', 'VALUE_OF_USEVNCAUTHENTICATION=1',
      'SET_ACCEPTHTTPCONNECTIONS=1', 'VALUE_OF_ACCEPTHTTPCONNECTIONS=0')
    $msi = Start-Process (Join-Path $env:SystemRoot 'System32\msiexec.exe') -ArgumentList $arguments -Wait -PassThru
    if ($msi.ExitCode -ne 0) { exit 17 }
    $service = Get-Service tvnserver
  }
  $live = Get-ItemProperty $config
  if ($live.LoopbackOnly -ne 1 -or $live.AllowLoopback -ne 1 -or $live.UseVncAuthentication -ne 1 -or
      $live.AcceptHttpConnections -ne 0 -or $live.RfbPort -ne $port -or
      [Convert]::ToBase64String([byte[]]$live.Password) -cne [Convert]::ToBase64String($encrypted)) { exit 18 }
  if ($live.AcceptRfbConnections -ne 1) {
    Set-ItemProperty $config -Name AcceptRfbConnections -Value 1
    Restart-Service tvnserver
  } elseif ($service.Status -ne 'Running') {
    Start-Service tvnserver
  }
  [Console]::WriteLine('OMB_VNC_READY')
} catch {
  exit 18
} finally {
  if ($installer) { Remove-Item -LiteralPath $installer -Force -ErrorAction SilentlyContinue }
  $mutex.ReleaseMutex()
  $mutex.Dispose()
}
`;

const installErrors: Partial<Record<number, string>> = {
  10: "Automatic VNC installation requires 64-bit Windows on an x64 processor.",
  11: "Automatic VNC installation needs an SSH account with Windows administrator privileges.",
  12: "Check the VNC port and choose an eight-character VNC password.",
  13: "A VNC installation is already running on this Windows computer.",
  14: "This computer already has a different TightVNC setup. Clear the install option and use its existing settings.",
  15: "The requested VNC port is already in use on the Windows computer.",
  16: "The downloaded TightVNC installer did not match its expected checksum.",
  17: "Windows Installer could not complete the TightVNC installation.",
  18: "Windows could not download, configure or start TightVNC.",
};

export async function installWindowsVnc(target: WindowsVncTarget) {
  const ssh = prepareRemoteSsh(target.host, { ...target, kind: "password" });
  const bootstrap = Buffer.from(
    "& ([scriptblock]::Create([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::ReadLine()))))",
    "utf16le",
  ).toString("base64");
  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(ssh.command, [...ssh.args, "-o", "NumberOfPasswordPrompts=1", "--", target.host,
        "powershell.exe", "-NoProfile", "-NonInteractive", "-EncodedCommand", bootstrap], {
        env: { ...process.env, ...ssh.env }, stdio: ["pipe", "pipe", "ignore"], windowsHide: true,
        signal: AbortSignal.timeout(110_000),
      });
      let output = "";
      child.stdout.setEncoding("utf8").on("data", chunk => { output = (output + chunk).slice(-1024); });
      child.stdin.on("error", () => {});
      child.stdin.end(`${Buffer.from(installScript).toString("base64")}\n${target.vncPort}\n${target.vncPassword}\n`);
      child.once("error", error => reject(new Error(error.name === "AbortError"
        ? "VNC installation timed out. Retry with the same settings to check its status."
        : "OpenMausBot could not start SSH for the VNC installation.")));
      child.once("close", code => {
        if (code === 0 && output.trimEnd().endsWith("OMB_VNC_READY")) resolve();
        else reject(new Error((code === null ? undefined : installErrors[code])
          ?? "VNC installation could not be confirmed over SSH. Check the host key, SSH credentials and Windows OpenSSH."));
      });
    });
  } finally {
    ssh.dispose();
  }
  const desktop = new RemoteDesktop(target);
  try {
    await desktop.frame(AbortSignal.timeout(desktop.previewTimeoutMs), () => {});
  } catch {
    throw new Error("TightVNC was set up, but a desktop image could not be read through SSH. Check SSH port forwarding and the Windows desktop session, then retry with the same settings.");
  } finally {
    desktop.stop();
  }
}

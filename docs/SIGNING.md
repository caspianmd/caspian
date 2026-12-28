# Code signing

Unsigned installers don't reach users reliably:

- **Windows 11 Smart App Control** blocks an unsigned installer outright — no prompt, nothing
  happens (this is what broke the 0.2.2 update on a machine with it on). SmartScreen also warns
  about unsigned downloads.
- **macOS Gatekeeper** refuses to open an unsigned, un-notarized app downloaded from the web,
  and auto-update on macOS only works for signed apps.

`.github/workflows/release.yml` signs each platform **only when its secrets are set**;
without them it still builds, unsigned, with a warning in the run. Once set up, the Windows job
also fails if the installer it produced isn't validly signed, so an unsigned release can't slip
out by accident.

## Windows — Azure Trusted Signing

Microsoft's own signing service (also called Artifact Signing). Its certificates are trusted by
Smart App Control and SmartScreen immediately; about US$10/month (Basic).

1. In the [Azure portal](https://portal.azure.com), create a **Trusted Signing account** (pick a
   region; note its endpoint, e.g. `https://eus.codesigning.azure.net/`).
2. In it, complete **Identity validation** (organisation, or individual developer where
   available) — Microsoft verifies it, which can take a few days.
3. Create a **Certificate profile** of type *Public Trust* using that identity. Note its name and
   the certificate's subject name (e.g. `Caspian Ltd`) — that's the publisher name.
4. In **Microsoft Entra ID → App registrations**, register an app (e.g. `caspian-ci-signing`),
   create a **client secret**, and note the tenant ID, client (application) ID and secret value.
5. On the Trusted Signing account → **Access control (IAM)**, give that app the role
   **Trusted Signing Certificate Profile Signer**.
6. In GitHub → `caspianmd/caspian` → Settings → Secrets and variables → Actions (the build jobs read these):
   - Secrets: `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`
   - Variables: `AZURE_SIGNING_ENDPOINT`, `AZURE_SIGNING_ACCOUNT`, `AZURE_SIGNING_PROFILE`,
     `AZURE_PUBLISHER_NAME`

The publisher name is also written into the app's update config, and from then on
electron-updater only installs updates signed by that same publisher — keep it stable.

## macOS — Developer ID + notarization

1. Join the [Apple Developer Program](https://developer.apple.com/programs/) (US$99/year).
2. Create a **Developer ID Application** certificate, export it with its private key from
   Keychain Access as a `.p12`, and base64 it: `base64 -i cert.p12 | pbcopy`.
3. In App Store Connect → Users and Access → Integrations → **App Store Connect API**, create a
   key with the *Developer* role; download the `.p8` and note the key ID and issuer ID.
4. Repository secrets: `CSC_LINK` (the base64 text), `CSC_KEY_PASSWORD` (the `.p12` password),
   `APPLE_API_KEY_P8` (the `.p8` file's contents), `APPLE_API_KEY_ID`, `APPLE_API_ISSUER`.

## Checking a release

After CI runs, the Windows job log shows `Caspian-Setup-X.Y.Z.exe: Valid — CN=…`. Locally:

```powershell
Get-AuthenticodeSignature .\Caspian-Setup-X.Y.Z.exe   # Status should be Valid
```

On a Mac: `spctl -a -vv Caspian.app` should say `accepted, source=Notarized Developer ID`.

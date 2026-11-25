# Code signing

## Current status

`DailyPortal.exe` is **not signed yet**. SmartScreen therefore shows “Unknown publisher”,
and the README tells players to choose **More info → Run anyway**. The release workflow
contains the signing hook, disabled until the project is accepted by a certificate provider.

The Linux binaries do not need Authenticode; the tarball checksums in `SHA256SUMS.txt` are
what the updater verifies.

## What signing does and does not do

- It attaches an Authenticode signature and an RFC 3161 timestamp to the exe, so Windows
  shows a real publisher in the UAC prompt and the file properties.
- It does **not** guarantee an instant end to the SmartScreen warning. SmartScreen builds
  reputation from downloads; a new certificate can still warn at first. Signing is the
  prerequisite, not a magic switch.
- The updater verifies `SHA256SUMS.txt`, so the checksums must be generated **after**
  signing. The release workflow does this in the publish job.

## Recommended route: SignPath Foundation

[SignPath Foundation](https://signpath.org/) provides free code signing for open-source
projects. The certificate is issued to the foundation, so players see **SignPath
Foundation** as the publisher rather than this project. That is the trade-off for €0.

Eligibility, from the foundation's terms:

- OSI-approved license without commercial dual-licensing — this project is MIT.
- Public, maintained and **already released** in the form to be signed.
- Some verifiable reputation. A brand-new repository is likely to be refused, so apply
  after the first public release.
- A code-signing policy on the project's home page; see the README section.
- Manual approval for every signing request.
- The signed binaries must carry product name/version metadata. `build:exe` sets these
  with Bun's `--windows-title`, `--windows-publisher`, `--windows-version` and
  `--windows-description` flags; Bun only accepts them when compiling on Windows, which is
  why the release builds the exe on `windows-latest`.

### GitHub configuration

Create the SignPath project and artifact configuration for a single PE file. Then add:

| Kind | Name | Value |
|---|---|---|
| Variable | `SIGNPATH_ENABLED` | `true` |
| Variable | `SIGNPATH_ORGANIZATION_ID` | SignPath organization id |
| Variable | `SIGNPATH_PROJECT_SLUG` | project slug |
| Variable | `SIGNPATH_SIGNING_POLICY_SLUG` | signing policy slug |
| Secret | `SIGNPATH_API_TOKEN` | SignPath API token |

The `build-windows` job uploads the unsigned exe, submits it with
`signpath/github-action-submit-signing-request@v3`, waits for approval, copies the signed
exe back and verifies it with `Get-AuthenticodeSignature`. If `SIGNPATH_ENABLED` is not
`true`, the job publishes the unsigned exe exactly as before.

A release therefore pauses in the SignPath UI until an approver accepts it. That is a
foundation requirement, not a bug in the workflow.

## Alternatives

- **OV certificate** (Certum, SSL.com, Sectigo): roughly €100–300/year. The publisher is
  this project, not the foundation. Private keys must live on a cloud HSM or hardware token;
  wire it into the same `build-windows` job with `signtool` (or `osslsigncode` on Linux).
  OV signatures still start with no SmartScreen reputation.
- **Azure Artifact Signing** (formerly Trusted Signing): about $10/month, but individual
  onboarding is limited to the USA and Canada and has been paused at times. Not a practical
  route for a solo developer in the EU.
- **Self-signed certificate**: free, and useless for SmartScreen. Do not ship one.

## Verifying locally

On Windows:

```powershell
Get-AuthenticodeSignature .\DailyPortal.exe | Format-List Status, StatusMessage, SignerCertificate
```

On Linux, with `osslsigncode` installed:

```bash
osslsigncode verify -in DailyPortal.exe
```

`SHA256SUMS.txt` is the integrity check the updater actually uses; the signature protects
the same bytes.

## Before tagging a signed release

1. The repository is public and has at least one earlier release (SignPath requirement).
2. `SIGNPATH_ENABLED` and the organization/project/policy variables are set; the API token
   is a repository secret.
3. The SignPath artifact configuration restricts product name and version; the version
   is the release tag's (the workflow stamps it into the build).
4. Start the release workflow — **Actions → Release → Run workflow** with the tag and
   **draft** on (or push the tag). Approve the signing request in SignPath when it appears;
   the draft release is created only after the signed exe passes verification.
5. Confirm the release job's `Get-AuthenticodeSignature` step passed and that
   `SHA256SUMS.txt` lists the signed exe. Review the draft in the Releases UI and publish.

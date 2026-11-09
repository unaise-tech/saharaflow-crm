# SaharaFlow Local HTTPS (Windows)

This project now supports optional local HTTPS on the existing port 3000.
Normal `npm start` remains HTTP, so production deployment behavior is unchanged.

## 1. Install mkcert
Download the Windows AMD64 release from:
https://github.com/FiloSottile/mkcert/releases

Rename the downloaded executable to `mkcert.exe` and either add it to PATH
or run it from the folder where it is saved.

## 2. Install the local development CA
Open PowerShell and run:
```powershell
mkcert -install
```

## 3. Generate the localhost certificate
In the SaharaFlow project root, run:
```powershell
mkcert -key-file localhost-key.pem -cert-file localhost.pem localhost 127.0.0.1 ::1
```

This creates `localhost-key.pem` and `localhost.pem` in the project root.
Do not upload either certificate file, especially the private key, to GitHub.

## 4. Start SaharaFlow with HTTPS
```powershell
npm run dev:https
```
Open:
https://localhost:3000

For regular HTTP development, use:
```powershell
npm start
```

## Notes
- Port 3000 is unchanged.
- HTTPS is opt-in via `--https`; normal startup remains HTTP.
- The certificate is intentionally not included in this ZIP. Generate it locally
  on each development computer using mkcert.
- If the browser still shows a certificate warning, restart Chrome after `mkcert -install`
  and verify that the certificate files are in the project root.
- `localhost` is only the loopback address on this computer. Other devices cannot
  use this same localhost URL to reach the development server.

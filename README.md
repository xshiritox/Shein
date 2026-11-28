# CuPack

Web app for customer registration, Shein order submission, pickup-point selection, customer order history, and the admin panel.

## Run locally

Requirements: Node.js and npm.

1. Keep the local `.env.local` file with the administrator credential hash. It is intentionally excluded from version control.
2. Run `npm.cmd install` in PowerShell if dependencies are not installed.
3. Run `npm.cmd run dev`.
4. Open `http://127.0.0.1:5173`.
5. To sign in as the administrator, open `http://127.0.0.1:5173/admin`. The public homepage does not show an admin-access button.

The development command starts both the Vite website and the local API. Customer accounts and orders are stored in `.data/cupack.json`, which is also excluded from version control. Passwords are stored as scrypt hashes. Customer sessions use HTTP-only cookies.

Customer registration requires full name, phone number, and a password of at least eight characters. Customers sign in with their phone and password. Orders are associated with the signed-in customer and appear in that customer's profile.

## Administrator credentials

The local API reads `ADMIN_USERNAME`, `ADMIN_PASSWORD_SALT`, and `ADMIN_PASSWORD_HASH` from environment variables or `.env.local`. See `.env.example` for the expected format. Do not commit credentials, hashes, or customer data.

For deployment beyond a local prototype, use HTTPS and a production database with backups and access controls.

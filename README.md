# FashionShop

Web app for customer registration, Shein order submission, pickup-point selection, customer order history, and the admin panel.

## Run locally

Requirements: Node.js and npm.

1. Run `npm.cmd install` in PowerShell if dependencies are not installed.
2. Run `npm.cmd run dev`.
3. Open `http://127.0.0.1:5173`.
4. To sign in as the administrator, open `http://127.0.0.1:5173/admin`. The public homepage does not show an admin-access button.

The development command starts both the Vite website and the local API. Customer accounts are managed by Supabase Auth; orders are stored in `.data/cupack.json`, which is excluded from version control. Customer API requests validate their Supabase access token.

## Supabase customer accounts

1. In Supabase, enable the Email provider and disable **Confirm email** so registration starts a session immediately. The app does not require the Phone provider or an SMS service.
The Supabase URL and publishable key are configured directly in `src/supabase.ts`, so the customer sign-in does not depend on `.env.local` or Netlify environment variables. Only use a publishable/anon key there; never put a `service_role` or secret key in frontend code.

Customer registration collects full name, phone number, and a password of at least eight characters. Customers sign in with their phone and password; phone confirmation and SMS are not used. Eight-digit Cuban numbers are automatically prefixed with `+53`; other numbers should include their country code. Orders are associated with the Supabase user ID and appear in that customer's profile.

Supabase Auth has no password login by phone without an SMS provider, so the app maps each phone number to an internal, non-deliverable email address. Customers do not need an email address. Existing local accounts must register again in Supabase using the same phone number; their previous orders are reassociated with the new Supabase account when they first sign in.

The static Netlify deployment supports Supabase registration and sign-in. Customer profile and order endpoints still require the local API and must be deployed separately for those features to work on Netlify.

## Administrator credentials

The local API reads `ADMIN_USERNAME`, `ADMIN_PASSWORD_SALT`, and `ADMIN_PASSWORD_HASH` from environment variables or `.env.local`. Admin sign-in remains disabled until these are configured; the customer API and Supabase sign-in work without them. Do not commit credentials, hashes, or customer data.

For deployment beyond a local prototype, use HTTPS and a production database with backups and access controls.

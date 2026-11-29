# FashionShop

Web app for customer registration, Shein order submission, pickup-point selection, customer order history, and the admin panel.

## Run locally

Requirements: Node.js and npm.

1. Run `npm.cmd install` in PowerShell if dependencies are not installed.
2. Run `npm.cmd run dev`.
3. Open `http://127.0.0.1:5173`.
4. To sign in as the administrator, open `http://127.0.0.1:5173/admin`. The public homepage does not show an admin-access button.

The development command starts both the Vite website and the local API. Customer accounts, orders, and administrator authentication use Supabase; the database tables and policies are defined in `supabase/schema.sql`.

## Supabase customer accounts

1. In Supabase, enable the Email provider and disable **Confirm email** so registration starts a session immediately. The app does not require the Phone provider or an SMS service.
2. In the Supabase SQL Editor, run `supabase/schema.sql` to create the customer orders table, including Shein product prices and details, administrator allowlist, access policies, protected customer/admin functions, admin-managed payment settings, and the private `transfer-receipts` Storage bucket. The admin panel lists customer accounts in **Clientes**, shows pending-purchase orders in the notification bell, and provides **Transferencias** and **Devoluciones** pages for payment review and refund tracking.
3. In **Authentication → Users**, create an administrator user with email `admin@accounts.cupack.invalid` and a strong password. Then run the SQL below, replacing the email only if you chose a different one:

   ```sql
   insert into public.admin_users (user_id)
   select id from auth.users
   where email = 'admin@accounts.cupack.invalid'
   on conflict (user_id) do nothing;
   ```

The admin login form uses username `Admin` and the password for that Supabase user. The Supabase URL and publishable key are configured directly in `src/supabase.ts`, so customer and administrator sign-in do not depend on `.env.local` or Netlify environment variables. Only use a publishable/anon key there; never put a `service_role` or secret key in frontend code.

Customer registration collects full name, phone number, and a password of at least eight characters. Customers sign in with their phone and password; phone confirmation and SMS are not used. Eight-digit Cuban numbers are automatically prefixed with `+53`; other numbers should include their country code. For each Shein product, customers enter its link, quantity, unit price, and can optionally add product details such as size, color, or model. The total price is calculated as unit price multiplied by quantity.

After running the schema and adding the administrator account, open the admin panel's **Configuración** page and save the CUP transfer card, Cuban phone number, and USD-to-CUP exchange rate (initial rate: 975 CUP per USD). The rate can be changed there at any time. Authenticated customers see these details in checkout. Checkout calculates the transfer using only the listed Shein prices, converted to CUP; the 30% service charge is due when the order is delivered. Customers attach a JPG, PNG, or WebP screenshot of up to 10 MB. The image is stored privately in Supabase Storage, and the order appears in the customer profile as **Pendiente de aprobación**. The **Transferencias** page shows the expected CUP amount using the rate recorded with that receipt, so later rate changes do not alter it. An administrator reviews the screenshot; approval changes the order to **Pendiente de compra**. If it is rejected, the customer can send another screenshot or request a full refund to a card and Cuban phone number. Refund requests appear under **Devoluciones**; an administrator sends the money outside the app, then marks the refund as completed so the order becomes **Devuelto**. The profile shows a one-time notice when the refund is completed; it is automatically removed after the customer sees it.

Orders support the localities Chaparra, Puerto Padre, Delicia, and Lora. The default El Batey pickup point is available for all four localities. Admins can add additional active pickup points for individual localities or for all four.

Orders are associated with the Supabase user ID and appear in that customer's profile, where the USD product total, the 30% service charge, and the complete order total are converted to CUP using the current rate configured by the administrator. The service charge is shown separately and is due at delivery.

The pickup point is open Monday through Friday from 9:00 a.m. to 10:00 p.m. and closed on Saturdays and Sundays.

Supabase Auth has no password login by phone without an SMS provider, so the app maps each phone number to an internal, non-deliverable email address. Customers do not need an email address. Existing local accounts must register again in Supabase using the same phone number; their previous orders are reassociated with the new Supabase account when they first sign in.

Netlify supports customer registration, sign-in, order creation, order history, and administrator sign-in directly through Supabase. The administrator package list and order status changes use customer orders from `customer_orders`; other operational modules, such as pickup-point management, are still local in-memory state.

For deployment beyond a local prototype, use HTTPS and a production database with backups and access controls.

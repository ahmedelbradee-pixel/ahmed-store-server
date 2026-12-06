# Ahmed El-Bradee — Designer Services Store (deployable server)

Public store + password-protected admin panel in one Node.js app.
The public store loads its catalog from `/api/store` on every page load,
so any price / service / rule change you save in the admin panel is
immediately reflected in the public store — they share the same server
and the same data file.

## What is inside

- `server.js` — Express app, no build step. JSON-file data store
  (`data.json`, created on first run).
- `public/index.html` — public store (Arabic RTL by default, EN toggle,
  Noon-style same-page checkout, project-details form, WhatsApp order).
  The header admin button is a real link to `/admin.html`.
- `public/admin.html` — separate admin page (login, Orders, Services/Prices,
  Packages, Settings, Change password).
- `package.json` — `npm start` runs `node server.js`. Node 20+.

## API

- `GET /api/store` — catalog, packages, projects, settings, rules (public)
- `POST /api/orders` — create an order (public; name, phone, project
  description and rules agreement are required)
- `GET /api/orders` — admin only (header `x-admin-token`)
- `POST /api/admin/login` — `{password}` → `{ok, token}` (server-side check)
- `POST /api/admin/settings` — admin only
- `POST /api/admin/services` — admin only (services / packages)
- `POST /api/admin/change-password` — admin only
- `GET /api/admin/logout` — admin only

Admin password is checked server-side against a salted SHA-256 hash.
It is never stored in plaintext. The hash format is `salt$hex`.

## WhatsApp order notifications (Meta WhatsApp Business Cloud API)

Every new order is sent to Ahmed's WhatsApp automatically — once the
integration below is connected. Without it, orders still save normally
in the panel and the panel shows "WhatsApp: not sent yet" on the order.

Setup (free, no card — Meta's WhatsApp Business Cloud API):
1. On https://developers.facebook.com create an app, add the **WhatsApp**
   product, and use the test phone number Meta gives you (or connect a
   business number).
2. Create a message template named **order_notification** (Utility
   category, Arabic), with one body parameter `{{1}}` — the server sends
   the whole order summary as that parameter. Wait for Meta to approve
   the template.
3. Create a **System User** with `whatsapp_business_messaging`
   permission and generate a permanent access token.
4. Add your test number as a recipient if you use Meta's test number.
5. In Vercel → Project → Settings → Environment Variables (Production)
   add:
   - `WHATSAPP_TOKEN` — the permanent access token
   - `WHATSAPP_PHONE_NUMBER_ID` — the sender phone-number ID
   - `WHATSAPP_TEMPLATE` — `order_notification`
   - `WHATSAPP_TO` — optional, defaults to the store WhatsApp number
6. Redeploy. In the admin panel, Orders tab, use "ابعت رسالة تجريبية"
   to confirm a test message reaches your WhatsApp. Each order card
   shows whether its notification was sent, and has a "إعادة إرسال
   واتساب لي" button to resend it.

## Database (real backend)

When the `DATABASE_URL` environment variable is set (Postgres connection
string), the app stores everything in Postgres instead of the JSON file:
one `store_data` row (id=1, JSONB) holds the catalog, orders and settings,
and an `admin_sessions` table keeps admin logins valid across server
instances. Data then survives redeploys and is shared by every instance.

- On Vercel: create a Postgres database from the project dashboard
  (Storage → Postgres, free plan) and link its variables to Production —
  Vercel sets `DATABASE_URL` for you. No code change needed.
- Without `DATABASE_URL` the app falls back to the local `data.json`
  file (handy for local development, but not durable on serverless
  hosting — orders and edits can be lost on redeploy).

## Deploy on Render (recommended)

1. Push this folder to a GitHub repository (see below).
2. In Render: **New → Web Service → Build and deploy from a GitHub
   repository** → select the repo.
3. Settings:
   - **Runtime:** Node
   - **Build Command:** `npm install`
   - **Start Command:** `npm start` (runs `node server.js`)
   - **Instance Type:** Free
4. Environment variables:
   - `PORT` — Render sets this automatically; the app reads it.
   - `NODE_ENV` — `production`
   - `ADMIN_PASSWORD_HASH` — optional. If set, it overrides the built-in
     default. Format: `salt$hex` where `hex = sha256(salt + password)`.
     Generate it with:
     ```bash
     node -e "const c=require('crypto');const salt=c.randomBytes(8).toString('hex');console.log(salt+'$'+c.createHash('sha256').update(salt+process.argv[1]).digest('hex'))" "YOUR_NEW_PASSWORD"
     ```
     (Replace `YOUR_NEW_PASSWORD` with the new password; never commit
     a password or a hash generated from a password you share.)
   - If `ADMIN_PASSWORD_HASH` is not set, the built-in default hash in
     `server.js` applies, and the password can also be changed from the
     admin panel (Change password tab), which stores the new salted hash
     in the data file.
5. Deploy. Render gives you a public URL like
   `https://ahmed-el-bradee-store.onrender.com`.
   - Public store: that URL (`/`)
   - Admin panel: that URL + `/admin.html` — a real link, a new page.
   - The store header's "لوحة التحكم" button links to `/admin.html`.

Notes:
- Render free tier sleeps after inactivity and its disk is ephemeral:
  orders / edits saved in `data.json` may be lost on a redeploy or a
  disk reset. For durable storage set `DATABASE_URL` to a Postgres
  database (see "Database" above) instead of relying on the file.
- The first request after a sleep can take ~30–60 seconds to wake up.

## Deploy on Vercel (alternative, static-only caveat)

Vercel can serve the `public/` folder as a static site, but a static
deployment has no server, so orders would not be saved and the admin
login would not work. Use Render (above) if you need the admin panel
and saved orders with a public link. If you only need a public
read-only store, deploy `public/` to Vercel or Netlify and point the
WhatsApp order button at Ahmed's WhatsApp.

## Run locally

```bash
npm install
npm start
# open http://localhost:3000
# admin: http://localhost:3000/admin.html
```

## GitHub push

Push the contents of this folder (excluding `node_modules/`,
`.env`, and `data.json`) to a repository, e.g.
`ahmed-el-bradee-store-server`, branch `main`. Render then deploys
from that repository and redeploys automatically on every push.

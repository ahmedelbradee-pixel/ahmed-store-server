/**
 * Ahmed El-Bradee — designer-services store (deployable fullstack)
 *
 * Single Express app, no build step.
 * - Public store: GET /  (public/index.html) — loads everything from /api/store
 * - Admin panel: GET /admin.html — separate page, password login, server-side check
 * - Data: Postgres (DATABASE_URL) when available — the real backend.
 *   Orders, catalog edits and settings are stored in one JSONB row
 *   (store_data, id=1) plus a durable admin_sessions table, so data
 *   survives redeploys and is shared across server instances.
 *   Without DATABASE_URL it falls back to a local JSON file (data.json),
 *   which keeps the app runnable anywhere for development.
 *
 * Admin password:
 * - Checked server-side only, against a salted SHA-256 hash.
 * - The hash comes from env ADMIN_PASSWORD_HASH (format "salt$hex"),
 *   else from the stored hash in the database (after a password change),
 *   else from the built-in default hash below.
 * - The plaintext password is NEVER stored in code, in a file, or in logs.
 */
const crypto = require('crypto');
const express = require('express');
const fs = require('fs');
const path = require('path');
const CATALOG_BACKUP = require('./catalog-backup.json');

const app = express();
const PORT = process.env.PORT || 3000;
const DATA_FILE = path.join(__dirname, 'data.json');

// Built-in default admin hash (salted SHA-256, format "salt$hex").
// Set ADMIN_PASSWORD_HASH in the host env to override it.
// To generate your own: salt = random hex, hash = sha256(salt + password).
const DEFAULT_ADMIN_HASH = 'a7f3c9e2b8d14f6a$a2e17e14686d7eefccf8b0f110dee165524dc00cee80eb76153f5edf56aaced5';

app.use(express.json({ limit: '1mb' }));
// Digital Asset Links: proves the Elbradee Store Android app and this site
// belong to the same owner, so the app opens full-screen with no browser bar.
app.get('/.well-known/assetlinks.json', (req, res) => {
  res.json([{
    relation: ['delegate_permission/common.handle_all_urls'],
    target: {
      namespace: 'android_app',
      package_name: 'com.ahmedelbradee.store',
      sha256_cert_fingerprints: ['24:DE:E0:6C:2F:51:2C:DA:59:3F:79:5E:C3:65:78:52:FB:EA:4C:19:26:6B:60:18:7F:3A:77:C7:D8:3C:F1:63'],
    },
  }]);
});
// HTML pages are never cached, so the admin panel (and the store) can never
// show a stale copy after an update.
app.use(express.static(path.join(__dirname, 'public'), {
  setHeaders: (res, filePath) => { if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-store'); },
}));

// API responses are live data (prices, orders) — never let a browser, proxy
// or CDN serve a stale cached copy, or the cart would show old prices.
app.use('/api', (req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
// Every mutating API request first re-reads the latest saved data, so a
// stale serverless instance can never overwrite newer edits (prices,
// packages, orders) with its old in-memory copy when it saves.
app.use('/api', async (req, res, next) => {
  if (req.method !== 'GET') { try { await refreshDb(); } catch (e) {} }
  try { await ensureCatalogRestored(); } catch (e) {}
  next();
});
let catalogRestoreChecked = false;
async function ensureCatalogRestored() {
  if (catalogRestoreChecked || !pool) return;
  catalogRestoreChecked = true;
  await refreshDb();
  if (db.settings.catalogRestored20261212) return;
  db.services = CATALOG_BACKUP.services;
  db.packages = CATALOG_BACKUP.packages;
  if (CATALOG_BACKUP.texts) db.settings.texts = { ...db.settings.texts, ...CATALOG_BACKUP.texts };
  db.settings.catalogRestored20261212 = true;
  await saveDb();
  console.log('Catalog restored from Ahmed backup (one-time).');
}

// ---------- helpers ----------
function normalizePassword(pw) {
  if (pw === undefined || pw === null) return '';
  let s = String(pw);
  // Arabic-Indic digits -> Latin
  s = s.replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
  // Fullwidth digits -> Latin
  s = s.replace(/[０-９]/g, (d) => String(d.charCodeAt(0) - 0xff10));
  // Remove all whitespace (leading, trailing, internal, hidden)
  s = s.replace(/\s+/g, '');
  return s;
}
function hashPassword(pw) {
  const norm = normalizePassword(pw);
  const [salt] = DEFAULT_ADMIN_HASH.split('$');
  return crypto.createHash('sha256').update(salt + norm).digest('hex');
}
function hashWithSalt(salt, pw) {
  return crypto.createHash('sha256').update(salt + normalizePassword(pw)).digest('hex');
}
function verifyPassword(pw) {
  const norm = normalizePassword(pw);
  if (!norm) return false;
  const stored = currentAdminHash();
  if (!stored || !stored.includes('$')) return false;
  const [salt, hex] = stored.split('$');
  const calc = crypto.createHash('sha256').update(salt + norm).digest('hex');
  // timing-safe compare
  try {
    return crypto.timingSafeEqual(Buffer.from(calc), Buffer.from(hex));
  } catch { return false; }
}
function currentAdminHash() {
  if (db.settings && db.settings.adminPasswordHash) return db.settings.adminPasswordHash;
  if (process.env.ADMIN_PASSWORD_HASH) return process.env.ADMIN_PASSWORD_HASH;
  return DEFAULT_ADMIN_HASH;
}

// ---------- default data ----------
const DEFAULT_TEXTS = {
  heroTitle: 'هوية بصرية فاخرة\nتخلي براندك يتشاف ومايتنسيش',
  heroIntro: 'أنا أحمد البرادعي، جرافيك ديزاينر بخبرة 7 سنين في تصميم اللوجوهات والهويات البصرية وحملات السوشيال ميديا. اطلب خدمتك من المتجر، وخلّي شغلك يطلع بالمستوى اللي يستاهله.',
  tagline: 'PREMIUM • EFFECTIVE • UNFORGETTABLE',
  servicesTitle: 'خدمات التصميم بأسعار واضحة',
  servicesIntro: 'اختار الخدمة، ضيفها للسلة، وبعدين دوس «كمّل الطلب» عشان تروح صفحة التفاصيل — بياناتك، أسعار السلة، والتأكيد. الأسعار بالجنيه المصري.',
  packagesTitle: 'باقات جاهزة توفر عليك',
  projectsTitle: 'بعض من المشاريع من البورتفوليو',
  projectsIntro: 'مشاريع حقيقية منشورة على حسابي — دوس على أي مشروع عشان تشوفه كامل على Behance.',
  orderTitle: 'تفاصيل المشروع والطلب',
  stepsTitle: 'من الطلب للتسليم',
  stepsIntro: '01 اختار وأكّد طلبك هنا • 02 نفهم البراند • 03 التصميم والتعديلات • 04 التسليم النهائي بملفات منظمة.',
  behanceTitle: 'شوف كل شغلي على Behance',
  behanceIntro: 'كل المشاريع منشورة بالتفاصيل والتقييمات على حسابي — احكم بنفسك قبل ما تطلب.',
};
const DEFAULT_SERVICES = [
  { id: 'logo-pro', name: 'تصميم لوجو احترافي', nameEn: 'Professional Logo Design', price: 2500, oldPrice: 3500, image: '/assets/project-01.png', category: 'graphic', categoryEn: 'Graphic Design', desc: 'لوجو احترافي بمفاهيم متعددة وملفات جاهزة', descEn: 'Professional logo with multiple concepts and ready files' },
  { id: 'identity-full', name: 'هوية بصرية كاملة', nameEn: 'Full Visual Identity', price: 9900, oldPrice: 15000, image: '/assets/project-02.png', category: 'graphic', categoryEn: 'Graphic Design', desc: 'هوية كاملة: لوجو، ألوان، خطوط، وملفات الطباعة والنشر', descEn: 'Complete identity: logo, colours, fonts, print and digital files' },
  { id: 'social-post', name: 'تصميم بوست سوشيال ميديا', nameEn: 'Social Media Post Design', price: 250, oldPrice: 400, image: '/assets/project-12.png', category: 'social-design', categoryEn: 'Social Media Design', desc: 'بوست سوشيال ميديا مخصص على هوية البراند', descEn: 'Custom social media post on your brand identity' },
  { id: 'social-carousel', name: 'تصميم كاروسيل سوشيال ميديا', nameEn: 'Social Media Carousel Design', price: 800, oldPrice: 1200, image: '/assets/project-10.png', category: 'social-design', categoryEn: 'Social Media Design', desc: 'كاروسيل متعدد الشرائح بأسلوب موحد', descEn: 'Multi-slide carousel in a consistent style' },
  { id: 'social-ad-motion', name: 'تصميم إعلان بموشن بسيط', nameEn: 'Ad Design with Simple Motion', price: 500, oldPrice: 800, image: '/assets/project-11.png', category: 'social-design', categoryEn: 'Social Media Design', desc: 'إعلان سوشيال ميديا بموشن بسيط يجذب الانتباه', descEn: 'Social ad with simple motion' },
  { id: 'social-cover', name: 'تصميم غلاف سوشيال ميديا', nameEn: 'Social Media Cover Design', price: 600, image: '/assets/svc-cover.png', category: 'social-design', categoryEn: 'Social Media Design', desc: 'غلاف احترافي لصفحات السوشيال ميديا', descEn: 'Professional cover for social pages' },
  { id: 'business-card', name: 'تصميم بزنس كارد', nameEn: 'Business Card Design', price: 500, image: '/assets/svc-business-card.jpg', category: 'graphic', categoryEn: 'Graphic Design', desc: 'بزنس كارد بهوية البراند وملفات طباعة', descEn: 'Business card with brand identity and print files' },
  { id: 'flyer', name: 'تصميم فلاير وجهين', nameEn: 'Flyer Design (Front & Back)', price: 1200, image: '/assets/svc-flyer.jpg', category: 'graphic', categoryEn: 'Graphic Design', desc: 'فلاير وجهين جاهز للطباعة', descEn: 'Double-sided flyer, print-ready' },
  { id: 'banner', name: 'تصميم بانر', nameEn: 'Banner Design', price: 800, image: '/assets/svc-banner.jpg', category: 'graphic', categoryEn: 'Graphic Design', desc: 'بانر إعلاني بمقاسات الطباعة والنشر', descEn: 'Advertising banner for print and digital' },
  { id: 'rollup', name: 'تصميم رول أب', nameEn: 'Roll-up Design', price: 1000, image: '/assets/svc-rollup.png', category: 'graphic', categoryEn: 'Graphic Design', desc: 'رول أب جاهز للطباعة والعرض', descEn: 'Roll-up, print-ready' },
  { id: 'catalog', name: 'تصميم كتالوج 10 صفحات', nameEn: 'Catalog Design (10 Pages)', price: 4000, image: '/assets/svc-catalog.jpg', category: 'graphic', categoryEn: 'Graphic Design', desc: 'كتالوج 10 صفحات منظم وجاهز للطباعة', descEn: '10-page catalog, organised and print-ready' },
  { id: 'menu', name: 'تصميم منيو حتى 3 صفحات', nameEn: 'Menu Design (up to 3 Pages)', price: 2000, image: '/assets/svc-menu.jpg', category: 'graphic', categoryEn: 'Graphic Design', desc: 'منيو حتى 3 صفحات بهوية المطعم', descEn: 'Menu up to 3 pages with restaurant identity' },
  { id: 'certificate', name: 'تصميم شهادة فاخرة', nameEn: 'Luxury Certificate Design', price: 700, image: '/assets/project-03.png', category: 'graphic', categoryEn: 'Graphic Design', desc: 'شهادة عربية فاخرة بتصميم مميز', descEn: 'Luxury Arabic certificate design' },
  { id: 'ui-website', name: 'تصميم واجهة موقع (رئيسية + 5 صفحات)', nameEn: 'Website UI Design (Home + 5 Pages)', price: 15000, oldPrice: 25000, image: '/assets/svc-ui.jpg', category: 'web', categoryEn: 'Website Development', desc: 'تصميم واجهة موقع كاملة وجاهزة للتنفيذ', descEn: 'Complete website UI, ready for development' },
  { id: 'motion-1min', name: 'موشن جرافيك دقيقة', nameEn: 'Motion Graphics (1 Minute)', price: 10000, oldPrice: 15000, image: '/assets/project-11.png', category: 'graphic', categoryEn: 'Graphic Design', desc: 'موشن جرافيك دقيقة بأسلوب احترافي', descEn: 'One-minute professional motion graphics' },
  { id: 'website-build', name: 'إنشاء موقع إلكتروني', nameEn: 'Website Development', price: 12000, oldPrice: 18000, image: '/assets/svc-ui.jpg', category: 'web', categoryEn: 'Website Development', desc: 'موقع تعريفي للشركة (5–7 صفحات) بتصميم متجاوب وتهيئة SEO أساسية', descEn: 'Company website (5–7 pages), responsive design with basic SEO' },
  { id: 'ads-management', name: 'إدارة حملات إعلانية ممولة', nameEn: 'Paid Ads Management', price: 3500, oldPrice: 5000, image: '/assets/project-11.png', category: 'social-manage', categoryEn: 'Social Media Management', desc: 'إدارة حملة ممولة على فيسبوك وإنستجرام — رسوم الإدارة شهريًا، وميزانية الإعلان بتتدفع للمنصة مباشرة', descEn: 'Managed Facebook/Instagram ad campaign — monthly management fee, ad budget paid directly to the platform' },
  { id: 'social-management', name: 'إدارة صفحات السوشيال ميديا', nameEn: 'Social Media Page Management', price: 4500, oldPrice: 6000, image: '/assets/project-12.png', category: 'social-manage', categoryEn: 'Social Media Management', desc: 'إدارة صفحة شهريًا: محتوى وتصميمات ونشر ورد على الرسائل والتعليقات', descEn: 'Monthly page management: content, designs, posting, and replying to messages and comments' },
  { id: 'svc-landing', name: 'تصميم صفحة هبوط (Landing Page)', nameEn: 'Landing Page Design', price: 5000, oldPrice: 8000, image: '/assets/project-06.png', category: 'web', categoryEn: 'Website Development', desc: 'صفحة هبوط لحملة أو منتج بتصميم يحوّل الزوار لعملاء', descEn: 'Landing page for a campaign or product, designed to turn visitors into customers' },
  { id: 'svc-store', name: 'إنشاء متجر إلكتروني', nameEn: 'E-commerce Store Development', price: 20000, oldPrice: 30000, image: '/assets/project-05.png', category: 'web', categoryEn: 'Website Development', desc: 'متجر إلكتروني متكامل: عرض منتجات وسلة وبوابة دفع وإدارة طلبات', descEn: 'Complete online store: products, cart, payment gateway and order management' },
  { id: 'svc-website-pro', name: 'موقع احترافي بتصميم مخصص', nameEn: 'Custom Professional Website', price: 18000, oldPrice: 25000, image: '/assets/svc-ui.jpg', category: 'web', categoryEn: 'Website Development', desc: 'موقع شركة بتصميم مخصص بالكامل: صفحات خدمات ومدونة وتهيئة SEO', descEn: 'Company website with fully custom design: service pages, blog and SEO setup' },
];
const DEFAULT_PACKAGES = [
  { id: 'pkg-start', name: 'باقة الانطلاقة', nameEn: 'Launch Package', price: 2500, image: '/assets/project-12.png', unit: '10 بوستات', unitEn: '10 posts', features: ['10 تصاميم سوشيال ميديا بالمحتوى', 'تصميم مخصص على هوية البراند', 'مقاسات جاهزة للنشر على كل المنصات', 'تسليم منظم بملفات جاهزة'], featuresEn: ['10 social designs with content', 'Custom design on brand identity', 'Ready sizes for all platforms', 'Organised delivery with ready files'] },
  { id: 'pkg-identity', name: 'باقة الهوية الاحترافية', nameEn: 'Professional Identity Package', price: 4900, image: '/assets/project-02.png', unit: 'لوجو + أساسيات الهوية', unitEn: 'Logo + identity basics', features: ['لوجو احترافي بمفاهيم متعددة', 'بزنس كارد بهوية البراند', 'ألوان وخطوط معتمدة للبراند', 'ملفات جاهزة للطباعة والنشر الرقمي', 'أولوية في التنفيذ والدعم'], featuresEn: ['Professional logo, multiple concepts', 'Business card with brand identity', 'Approved brand colours and fonts', 'Print and digital ready files', 'Priority execution and support'] },
  { id: 'pkg-month', name: 'باقة الشهر الكاملة', nameEn: 'Full Month Package', price: 3000, image: '/assets/project-04.png', unit: '15 بوست', unitEn: '15 posts', features: ['15 تصميم سوشيال ميديا بالمحتوى', 'تنويع بين بوستات وكاروسيل', 'أسلوب بصري موحّد طول الشهر', 'جدولة تسليم على دفعات'], featuresEn: ['15 social designs with content', 'Mix of posts and carousels', 'Consistent visual style all month', 'Staged delivery schedule'] },
  { id: 'pkg-social-starter', name: 'باقة إدارة السوشيال — البداية', nameEn: 'Social Management — Starter', price: 3000, oldPrice: 4500, image: '/assets/project-12.png', unit: 'شهريًا — منصة واحدة', unitEn: 'Monthly — 1 platform', features: ['إدارة منصة واحدة (فيسبوك أو إنستجرام)', '8 تصميمات شهريًا بالمحتوى', 'الرد على الكومنتات في أوقات العمل', 'خطة نشر شهرية', 'تقرير أداء شهري'], featuresEn: ['Management of 1 platform (Facebook or Instagram)', '8 designs per month with content', 'Replying to comments during working hours', 'Monthly posting plan', 'Monthly performance report'] },
  { id: 'pkg-social-growth', name: 'باقة إدارة السوشيال — النمو', nameEn: 'Social Management — Growth', price: 6000, oldPrice: 8000, image: '/assets/project-04.png', unit: 'شهريًا — منصتان', unitEn: 'Monthly — 2 platforms', features: ['إدارة منصتين (فيسبوك + إنستجرام)', '12 تصميم + 2 ريلز شهريًا', 'الرد على الكومنتات والرسائل يوميًا', 'خطة محتوى شهرية', 'تقرير أداء شهري'], featuresEn: ['Management of 2 platforms (Facebook + Instagram)', '12 designs + 2 reels per month', 'Daily replies to comments and messages', 'Monthly content plan', 'Monthly performance report'] },
  { id: 'pkg-social-pro', name: 'باقة إدارة السوشيال — الاحترافية', nameEn: 'Social Management — Professional', price: 12000, oldPrice: 15000, image: '/assets/project-11.png', unit: 'شهريًا — 3 منصات', unitEn: 'Monthly — 3 platforms', features: ['إدارة 3 منصات (فيسبوك + إنستجرام + تيك توك)', '20 تصميم + 4 ريلز شهريًا', 'الرد على الكومنتات والرسائل على مدار اليوم', 'إدارة الإعلانات الممولة (الميزانية منفصلة)', 'تقارير أداء أسبوعية'], featuresEn: ['Management of 3 platforms (Facebook + Instagram + TikTok)', '20 designs + 4 reels per month', 'Replies to comments and messages around the clock', 'Paid ads management (ad budget separate)', 'Weekly performance reports'] },
];
const DEFAULT_PROJECTS = [
  { title: 'TALKORA | Social Media Campaign', category: 'Social Media', url: 'https://www.behance.net/ahmedelbradee', image: '/assets/project-12.png', featured: false, app: 4, views: 23 },
  { title: 'ONE VISION — 3 Premium Cosmetic Campaigns', category: 'Cosmetics', url: 'https://www.behance.net/ahmedelbradee', image: '/assets/project-11.png', featured: true, app: 7, views: 40 },
  { title: 'DRAGON | Premium Gaming Café Brand Identity', category: 'Brand Identity', url: 'https://www.behance.net/ahmedelbradee', image: '/assets/project-02.png', featured: true, app: 22, views: 77 },
  { title: 'PIZZARO | Modern Pizza Brand Identity', category: 'Brand Identity', url: 'https://www.behance.net/ahmedelbradee', image: '/assets/project-01.png', featured: true, app: 23, views: 109 },
  { title: 'Restaurant Social Media Campaign Case Study', category: 'Social Media', url: 'https://www.behance.net/ahmedelbradee', image: '/assets/project-04.png', featured: true, app: 16, views: 37 },
  { title: 'Luxury Arabic Certificate Design – Blue & Red', category: 'Print', url: 'https://www.behance.net/ahmedelbradee', image: '/assets/project-03.png', featured: true, app: 17, views: 53 },
  { title: 'Arabic Language Academy Branding', category: 'Brand Identity', url: 'https://www.behance.net/ahmedelbradee', image: '/assets/project-07.png', featured: true, app: 14, views: 35 },
  { title: 'Sinbad Supermarket Branding | Visual Identity', category: 'Brand Identity', url: 'https://www.behance.net/ahmedelbradee', image: '/assets/project-05.png', featured: false, app: 15, views: 30 },
  { title: 'Discover Your Next Journey', category: 'Travel', url: 'https://www.behance.net/ahmedelbradee', image: '/assets/project-06.png', featured: false, app: 15, views: 26 },
  { title: 'Educational Instagram Post Design – Economics Teacher', category: 'Social Media', url: 'https://www.behance.net/ahmedelbradee', image: '/assets/project-10.png', featured: false, app: 11, views: 25 },
  { title: 'Al-Sawy | Cinematic Photography Brand Identity', category: 'Brand Identity', url: 'https://www.behance.net/ahmedelbradee', image: '/assets/project-09.png', featured: false, app: 12, views: 22 },
  { title: 'Travel Agency Social Media Designs', category: 'Social Media', url: 'https://www.behance.net/ahmedelbradee', image: '/assets/project-08.png', featured: false, app: 13, views: 30 },
];
function defaultDb() {
  return {
    services: DEFAULT_SERVICES,
    packages: DEFAULT_PACKAGES,
    projects: DEFAULT_PROJECTS,
    orders: [],
    customers: [],
    pushSubscriptions: [],
    vapid: null,
    appAuthCodes: [],
    nextOrderId: 1,
    settings: {
      storeName: 'Ahmed El-Bradee',
      storeNameAr: 'أحمد البرادعي',
      experienceYears: 7,
      behance: 'https://www.behance.net/ahmedelbradee',
      whatsapp: '01033798722',
      whatsappIntl: '201033798722',
      profileImage: '/assets/profile.jpg',
      depositPercent: 50,
      freeRounds: 3,
      extraPercent: 10,
      texts: DEFAULT_TEXTS,
      adminPasswordHash: null,
    },
  };
}
let db = defaultDb();
// ---------- persistence: Postgres when DATABASE_URL is set, JSON file otherwise ----------
let pool = null;
if (process.env.DATABASE_URL) {
  try {
    const { Pool } = require('pg');
    pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
    pool.on('error', (e) => console.error('Postgres pool error:', e.message));
  } catch (e) { console.error('pg module not available, falling back to JSON file:', e.message); pool = null; }
}
function mergeIntoDefaults(raw) {
  const r = raw || {};
  return { ...defaultDb(), ...r, settings: { ...defaultDb().settings, ...(r.settings || {}), texts: { ...defaultDb().settings.texts, ...((r.settings && r.settings.texts) || {}) } } };
}
async function initDb() {
  if (pool) {
    await pool.query('CREATE TABLE IF NOT EXISTS store_data (id INT PRIMARY KEY, data JSONB NOT NULL)');
    await pool.query('CREATE TABLE IF NOT EXISTS admin_sessions (token TEXT PRIMARY KEY, created_at TIMESTAMPTZ NOT NULL DEFAULT now())');
    const r = await pool.query('SELECT data FROM store_data WHERE id = 1');
    if (r.rows.length) {
      db = mergeIntoDefaults(r.rows[0].data);
      console.log('Loaded store data from Postgres.');
    } else {
      await pool.query('INSERT INTO store_data (id, data) VALUES (1, $1)', [JSON.stringify(db)]);
      console.log('Seeded store data into Postgres.');
    }
    return;
  }
  try {
    if (fs.existsSync(DATA_FILE)) {
      const raw = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
      db = mergeIntoDefaults(raw);
    }
  } catch (e) { console.error('Failed to load data.json, using defaults:', e.message); }
}
async function saveDb() {
  if (pool) {
    try {
      await pool.query(
        'INSERT INTO store_data (id, data) VALUES (1, $1) ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data',
        [JSON.stringify(db)]
      );
    } catch (e) { console.error('Failed to save to Postgres:', e.message); throw e; }
    return;
  }
  try { fs.writeFileSync(DATA_FILE, JSON.stringify(db, null, 2), 'utf8'); } catch (e) { console.error('Failed to save data.json:', e.message); }
}
// Serverless instances each hold their own in-memory copy of db, loaded at
// cold start. For cross-instance hand-offs (the native app's one-time
// sign-in code is created by one instance and exchanged on another), the
// receiving side must re-read the latest saved data from Postgres first.
async function refreshDb() {
  if (!pool) return;
  try {
    const r = await pool.query('SELECT data FROM store_data WHERE id = 1');
    if (r.rows.length) db = mergeIntoDefaults(r.rows[0].data);
  } catch (e) { console.error('Failed to refresh db:', e.message); }
}

// ---------- WhatsApp notifications ----------
// Two providers, in order of preference (both configured ONLY via env vars
// set in the Vercel dashboard, never in code):
//   1) CallMeBot (free, no Facebook): CALLMEBOT_APIKEY (+ optional
//      CALLMEBOT_PHONE, defaults to the store WhatsApp number). Get the
//      key by sending "I allow callmebot to send me messages" to the
//      CallMeBot bot number on WhatsApp (see callmebot.com — the bot
//      number is hidden while the bot is full).
//   2) Meta WhatsApp Business Cloud API: WHATSAPP_TOKEN,
//      WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_TEMPLATE (default:
//      order_notification), WHATSAPP_TO.
// Without either, orders still save normally; notification is skipped
// and the failure reason is recorded on the order (visible in the panel).
const WHATSAPP_API_BASE = 'https://graph.facebook.com/v21.0';
function orderSummaryText(o) {
  const items = (o.items || []).map((i) => `${i.name} × ${i.qty}`).join('، ');
  return [
    `طلب جديد #${o.orderNumber}`,
    `العميل: ${o.clientName} — ${o.phone}`,
    items ? `الخدمات: ${items}` : '',
    `الإجمالي: ${Number(o.total || 0).toLocaleString()} جنيه (العربون: ${Number(o.deposit || 0).toLocaleString()} جنيه)`,
    o.projectDesc ? `وصف المشروع: ${o.projectDesc}` : '',
    o.deliveryDate ? `التسليم: ${o.deliveryDate}` : '',
  ].filter(Boolean).join('\n');
}
async function notifyViaCallMeBot(order) {
  const apiKey = process.env.CALLMEBOT_APIKEY;
  if (!apiKey) return { sent: false, reason: 'not_configured' };
  const to = (process.env.CALLMEBOT_PHONE || db.settings.whatsappIntl || '').replace(/[^0-9]/g, '');
  if (!to) return { sent: false, reason: 'no_recipient' };
  const url = `https://api.callmebot.com/whatsapp.php?phone=${encodeURIComponent(to)}&text=${encodeURIComponent(orderSummaryText(order))}&apikey=${encodeURIComponent(apiKey)}`;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    const res = await fetch(url, { signal: ctrl.signal });
    clearTimeout(timer);
    const text = await res.text();
    if (!res.ok) return { sent: false, reason: `CallMeBot HTTP ${res.status}` };
    // CallMeBot answers errors as HTML text (e.g. "APIKey is invalid.") and
    // success as "Message queued...". Only "queued" means it was accepted.
    if (!/queued/i.test(text)) return { sent: false, reason: text.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200) || 'CallMeBot rejected the message' };
    return { sent: true, id: null };
  } catch (e) {
    return { sent: false, reason: e.name === 'AbortError' ? 'CallMeBot timeout' : e.message };
  }
}
async function notifyViaMeta(order) {
  const token = process.env.WHATSAPP_TOKEN;
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  if (!token || !phoneNumberId) return { sent: false, reason: 'not_configured' };
  const to = (process.env.WHATSAPP_TO || db.settings.whatsappIntl || '').replace(/[^0-9]/g, '');
  if (!to) return { sent: false, reason: 'no_recipient' };
  const template = process.env.WHATSAPP_TEMPLATE || 'order_notification';
  const body = {
    messaging_product: 'whatsapp',
    to,
    type: 'template',
    template: {
      name: template,
      language: { code: 'ar' },
      components: [{ type: 'body', parameters: [{ type: 'text', text: orderSummaryText(order) }] }],
    },
  };
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    const res = await fetch(`${WHATSAPP_API_BASE}/${phoneNumberId}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    clearTimeout(timer);
    const j = await res.json().catch(() => ({}));
    if (!res.ok) return { sent: false, reason: (j.error && j.error.message) || `WhatsApp API HTTP ${res.status}` };
    return { sent: true, id: j.messages && j.messages[0] && j.messages[0].id };
  } catch (e) {
    return { sent: false, reason: e.name === 'AbortError' ? 'WhatsApp API timeout' : e.message };
  }
}
// CallMeBot first (Ahmed's choice), Meta second.
async function notifyOrderWhatsApp(order) {
  if (process.env.CALLMEBOT_APIKEY) return notifyViaCallMeBot(order);
  return notifyViaMeta(order);
}

// ---------- sessions ----------
// In-memory cache, backed by the admin_sessions table in Postgres when
// available — so a login stays valid even if the next request hits a
// different server instance (serverless).
const sessions = new Map(); // token -> createdAt
function newToken() { return crypto.randomBytes(32).toString('hex'); }
async function sessionValid(token) {
  if (!token) return false;
  if (sessions.has(token)) return true;
  if (pool) {
    try {
      const r = await pool.query(
        "SELECT 1 FROM admin_sessions WHERE token = $1 AND created_at > now() - interval '7 days'",
        [token]
      );
      if (r.rows.length) { sessions.set(token, Date.now()); return true; }
    } catch (e) { console.error('Session check failed:', e.message); }
  }
  return false;
}
async function storeSession(token) {
  sessions.set(token, Date.now());
  if (pool) {
    try { await pool.query('INSERT INTO admin_sessions (token) VALUES ($1) ON CONFLICT (token) DO NOTHING', [token]); }
    catch (e) { console.error('Failed to store session:', e.message); }
  }
}
async function dropSession(token) {
  sessions.delete(token);
  if (pool) {
    try { await pool.query('DELETE FROM admin_sessions WHERE token = $1', [token]); }
    catch (e) { console.error('Failed to drop session:', e.message); }
  }
}
async function requireAdmin(req, res, next) {
  const token = req.headers['x-admin-token'] || (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (await sessionValid(token)) return next();
  return res.status(401).json({ ok: false, error: 'غير مصرّح — سجّل دخول لوحة التحكم أولاً' });
}

// ---------- push notifications (Web Push / VAPID) ----------
// The owner gets a notification for every new order and new registered
// customer. A customer who enabled notifications in the app/browser gets
// one when his order starts, is delivered, is cancelled, or gets a new
// revision round. VAPID keys are generated once and kept in the database;
// only the public key ever leaves the server.
let webpush = null;
try { webpush = require('web-push'); } catch (e) { console.error('web-push not available:', e.message); }
async function ensureVapid() {
  if (!webpush) return null;
  if (!db.vapid || !db.vapid.publicKey || !db.vapid.privateKey) {
    db.vapid = webpush.generateVAPIDKeys();
    try { await saveDb(); } catch (e) { console.error('Failed to save VAPID keys:', e.message); }
  }
  webpush.setVapidDetails('mailto:ahmedelbradee@gmail.com', db.vapid.publicKey, db.vapid.privateKey);
  return db.vapid;
}
async function sendPush(filterFn, title, body, url) {
  try {
    if (!await ensureVapid()) return;
    if (!Array.isArray(db.pushSubscriptions)) db.pushSubscriptions = [];
    const payload = JSON.stringify({ title, body, url: url || '/' });
    let changed = false;
    for (const sub of [...db.pushSubscriptions]) {
      if (!filterFn(sub)) continue;
      try {
        await webpush.sendNotification({ endpoint: sub.endpoint, keys: sub.keys }, payload);
      } catch (e) {
        if (e.statusCode === 404 || e.statusCode === 410) {
          db.pushSubscriptions = db.pushSubscriptions.filter((s) => s.endpoint !== sub.endpoint);
          changed = true;
        } else {
          console.error('Push send failed:', e.statusCode || e.message);
        }
      }
    }
    if (changed) { try { await saveDb(); } catch (e) {} }
  } catch (e) { console.error('Push failed:', e.message); }
}
function notifyOwnerPush(title, body, url) {
  return Promise.all([
    sendPush((s) => s.role === 'owner', title, body, url || '/admin.html'),
    sendFcm((t) => t.role === 'owner', title, body, url || '/admin.html'),
  ]);
}
function notifyCustomerPush(email, title, body, url) {
  const em = String(email || '').trim().toLowerCase();
  if (!em) return Promise.resolve();
  return Promise.all([
    sendPush((s) => s.email === em, title, body, url || '/'),
    sendFcm((t) => t.email === em, title, body, url || '/'),
  ]);
}
// ---------- Native app push (Firebase Cloud Messaging) ----------
// Service-account JSON lives only in the FCM_SERVICE_ACCOUNT env var.
// Each app install registers its FCM token with a role (owner/customer)
// and email; badge counts ride along so the app icon shows a number
// like WhatsApp until the app is opened.
let fcmAccess = { token: null, expires: 0, projectId: null };
async function fcmToken() {
  if (fcmAccess.token && Date.now() < fcmAccess.expires - 60000) return fcmAccess;
  const raw = process.env.FCM_SERVICE_ACCOUNT;
  if (!raw) return null;
  let sa;
  try { sa = JSON.parse(raw); } catch (e) { console.error('FCM_SERVICE_ACCOUNT is not valid JSON'); return null; }
  const now = Math.floor(Date.now() / 1000);
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const unsigned = b64({ alg: 'RS256', typ: 'JWT' }) + '.' + b64({
    iss: sa.client_email,
    scope: 'https://www.googleapis.com/auth/firebase.messaging',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now, exp: now + 3600,
  });
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(unsigned);
  const jwt = unsigned + '.' + signer.sign(sa.private_key).toString('base64url');
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: jwt }),
  });
  const j = await r.json().catch(() => ({}));
  if (!j.access_token) { console.error('FCM auth failed:', r.status); return null; }
  fcmAccess = { token: j.access_token, expires: Date.now() + (j.expires_in || 3600) * 1000, projectId: sa.project_id };
  return fcmAccess;
}
async function sendFcm(filterFn, title, body, url) {
  try {
    if (!Array.isArray(db.fcmTokens) || !db.fcmTokens.length) return;
    const auth = await fcmToken();
    if (!auth) return;
    let changed = false;
    for (const t of [...db.fcmTokens]) {
      if (!filterFn(t)) continue;
      t.badge = (t.badge || 0) + 1;
      changed = true;
      try {
        const r = await fetch(`https://fcm.googleapis.com/v1/projects/${auth.projectId}/messages:send`, {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + auth.token, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            message: {
              token: t.token,
              notification: { title, body },
              data: { url: url || '/' },
              android: { priority: 'high', notification: { notification_count: t.badge, channel_id: 'elbradee_default', default_sound: true } },
            },
          }),
        });
        if (r.status === 404 || r.status === 400) {
          const j = await r.json().catch(() => ({}));
          const code = j && j.error && j.error.status;
          if (code === 'UNREGISTERED' || code === 'INVALID_ARGUMENT') {
            db.fcmTokens = db.fcmTokens.filter((x) => x.token !== t.token);
          }
        }
      } catch (e) { console.error('FCM send failed:', e.message); }
    }
    if (changed) { try { await saveDb(); } catch (e) {} }
  } catch (e) { console.error('FCM failed:', e.message); }
}
app.post('/api/push/fcm-register', async (req, res) => {
  const b = req.body || {};
  const token = String(b.token || '').trim();
  if (!token) return res.status(400).json({ ok: false, error: 'التوكن ناقص' });
  const email = String(b.email || '').trim().toLowerCase();
  const adminToken = req.headers['x-admin-token'] || String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const isOwner = adminToken ? !!(await sessionValid(adminToken)) : email === OWNER_EMAIL;
  if (!Array.isArray(db.fcmTokens)) db.fcmTokens = [];
  const now = new Date().toISOString();
  const existing = db.fcmTokens.find((t) => t.token === token);
  if (existing) {
    existing.email = email || existing.email;
    existing.role = isOwner ? 'owner' : 'customer';
    existing.lastSeen = now;
  } else {
    db.fcmTokens.push({ token, email, role: isOwner ? 'owner' : 'customer', badge: 0, createdAt: now, lastSeen: now });
  }
  await saveDb();
  res.json({ ok: true, role: isOwner ? 'owner' : 'customer' });
});
app.post('/api/push/badge-clear', async (req, res) => {
  const token = String((req.body || {}).token || '').trim();
  if (token && Array.isArray(db.fcmTokens)) {
    const t = db.fcmTokens.find((x) => x.token === token);
    if (t && t.badge) { t.badge = 0; await saveDb(); }
  }
  res.json({ ok: true });
});
app.get('/api/push/public-key', async (req, res) => {
  const v = await ensureVapid();
  if (!v) return res.status(503).json({ ok: false, error: 'الإشعارات غير متاحة حالياً' });
  res.json({ ok: true, publicKey: v.publicKey });
});
app.post('/api/push/subscribe', async (req, res) => {
  const b = req.body || {};
  const sub = b.subscription || {};
  if (!sub.endpoint || !sub.keys || !sub.keys.p256dh || !sub.keys.auth) {
    return res.status(400).json({ ok: false, error: 'بيانات الاشتراك ناقصة' });
  }
  const token = req.headers['x-admin-token'] || '';
  const isOwner = token ? await sessionValid(token) : false;
  const email = String(b.email || '').trim().toLowerCase();
  if (!Array.isArray(db.pushSubscriptions)) db.pushSubscriptions = [];
  const now = new Date().toISOString();
  const existing = db.pushSubscriptions.find((s) => s.endpoint === sub.endpoint);
  if (existing) {
    existing.keys = sub.keys;
    if (email) existing.email = email;
    if (isOwner) existing.role = 'owner';
    else if (!existing.role) existing.role = 'customer';
    existing.lastSeen = now;
  } else {
    db.pushSubscriptions.push({
      endpoint: sub.endpoint, keys: sub.keys, email,
      role: isOwner ? 'owner' : 'customer', createdAt: now, lastSeen: now,
    });
  }
  try { await saveDb(); } catch (e) { return res.status(500).json({ ok: false, error: 'تعذر حفظ الاشتراك' }); }
  res.json({ ok: true, role: isOwner ? 'owner' : 'customer' });
});
app.post('/api/push/unsubscribe', async (req, res) => {
  const endpoint = (req.body || {}).endpoint;
  if (endpoint && Array.isArray(db.pushSubscriptions)) {
    db.pushSubscriptions = db.pushSubscriptions.filter((s) => s.endpoint !== endpoint);
    try { await saveDb(); } catch (e) {}
  }
  res.json({ ok: true });
});

// ---------- API ----------
// Public store data — the single source of truth. Frontend loads this on every page load.
app.get('/api/store', (req, res) => {
  const s = db.settings;
  res.json({
    ok: true,
    name: s.storeName,
    nameAr: s.storeNameAr,
    experienceYears: s.experienceYears,
    behance: s.behance,
    whatsapp: s.whatsapp,
    whatsappIntl: s.whatsappIntl,
    profileImage: s.profileImage || '/assets/profile.jpg',
    depositPercent: s.depositPercent,
    freeRounds: s.freeRounds,
    extraPercent: s.extraPercent,
    texts: s.texts || {},
    services: db.services,
    packages: db.packages,
    projects: db.projects,
  });
});

// Create an order (public). Only basic fields are required.
app.post('/api/orders', async (req, res) => {
  const b = req.body || {};
  const clientName = String(b.clientName || b.name || '').trim();
  const phone = String(b.phone || '').trim();
  const projectDesc = String(b.projectDesc || b.description || '').trim();
  if (!clientName) return res.status(400).json({ ok: false, error: 'الاسم الكامل مطلوب' });
  if (!phone) return res.status(400).json({ ok: false, error: 'رقم الهاتف مطلوب' });
  if (projectDesc.length < 3) return res.status(400).json({ ok: false, error: 'وصف المشروع مطلوب (سطر واحد على الأقل)' });
  if (!b.agreeRules) return res.status(400).json({ ok: false, error: 'لازم توافق على قواعد الشغل قبل التأكيد' });

  // Price items from the server catalog (never trust client prices).
  const items = [];
  let total = 0;
  const byId = new Map([...db.services, ...db.packages].map((x) => [x.id, x]));
  for (const it of Array.isArray(b.items) ? b.items : []) {
    const found = byId.get(it && it.id);
    if (!found) continue;
    const qty = Math.max(1, parseInt(it.qty || 1, 10) || 1);
    items.push({ id: found.id, name: found.name, nameEn: found.nameEn || '', price: found.price, qty });
    total += found.price * qty;
  }
  const deposit = Math.round((total * db.settings.depositPercent) / 100);
  const order = {
    id: db.nextOrderId++,
    orderNumber: db.nextOrderId - 1,
    clientName, phone,
    whatsapp: String(b.whatsapp || phone),
    email: String(b.email || ''),
    city: String(b.city || ''),
    brandName: String(b.brandName || ''),
    brandActivity: String(b.brandActivity || ''),
    projectDesc,
    goal: String(b.goal || ''),
    audience: String(b.audience || ''),
    colorsWanted: String(b.colorsWanted || ''),
    colorsAvoid: String(b.colorsAvoid || ''),
    referenceLinks: String(b.referenceLinks || ''),
    deliveryDate: String(b.deliveryDate || ''),
    notes: String(b.notes || ''),
    items, total, deposit,
    remaining: total - deposit,
    status: 'new',
    revisions: 0,
    createdAt: new Date().toISOString(),
  };
  db.orders.push(order);
  try { await saveDb(); } catch (e) { return res.status(500).json({ ok: false, error: 'تعذر حفظ الطلب — حاول تاني' }); }
  // WhatsApp notification to Ahmed — never fails the order.
  const notify = await notifyOrderWhatsApp(order);
  order.notified = !!notify.sent;
  order.notifiedAt = notify.sent ? new Date().toISOString() : null;
  if (!notify.sent) order.notifyError = notify.reason;
  try { await saveDb(); } catch (e) { console.error('Failed to save notification status:', e.message); }
  // Push notification to the owner's phone/app — never fails the order.
  await notifyOwnerPush(
    'طلب جديد #' + order.orderNumber + ' 🛒',
    order.clientName + ' — الإجمالي ' + total.toLocaleString('en-US') + ' جنيه، العربون ' + deposit.toLocaleString('en-US') + ' جنيه',
    '/admin.html'
  );
  res.json({ ok: true, id: order.id, orderNumber: order.orderNumber, total, deposit, remaining: order.remaining, notified: order.notified });
});

// Admin: login (server-side password check only)
app.post('/api/admin/login', async (req, res) => {
  const pw = (req.body || {}).password;
  if (verifyPassword(pw)) {
    const token = newToken();
    await storeSession(token);
    return res.json({ ok: true, token });
  }
  return res.status(401).json({ ok: false, error: 'كلمة السر غير صحيحة — تأكد إن الكيبورد إنجليزي وCaps Lock مقفول' });
});
// Google sign-in: anyone can register/sign in with Google (their name and
// email auto-fill the order form). The Google ID token is verified
// server-side with Google. Only the owner's verified email additionally
// gets an admin session, so the control panel appears for him alone.
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '682080997570-0v9ng10vi9h045tts0k1i9rb7mp1h65u.apps.googleusercontent.com';
const OWNER_EMAIL = (process.env.OWNER_EMAIL || 'ahmedelbradee@gmail.com').toLowerCase();
async function verifyGoogleCredential(credential) {
  const r = await fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(credential));
  const info = await r.json().catch(() => ({}));
  if (!r.ok || info.aud !== GOOGLE_CLIENT_ID) {
    const e = new Error('تعذر التحقق من حساب جوجل'); e.status = 401; throw e;
  }
  if (info.email_verified !== 'true' && info.email_verified !== true) {
    const e = new Error('الإيميل غير مؤكد'); e.status = 401; throw e;
  }
  return info;
}
app.post('/api/auth/google-login', async (req, res) => {
  const credential = (req.body || {}).credential;
  if (!credential) return res.status(400).json({ ok: false, error: 'بيانات تسجيل الدخول ناقصة' });
  try {
    const info = await verifyGoogleCredential(credential);
    const email = String(info.email || '').toLowerCase();
    const user = { name: info.name || '', email, picture: info.picture || '' };
    const isOwner = email === OWNER_EMAIL;
    // Remember registered customers so the owner can see who signed up.
    if (!Array.isArray(db.customers)) db.customers = [];
    const now = new Date().toISOString();
    const existing = db.customers.find((c) => c.email === email);
    const isNewCustomer = !existing;
    if (existing) {
      existing.name = user.name || existing.name;
      existing.picture = user.picture || existing.picture;
      existing.lastSeen = now;
      existing.logins = (existing.logins || 1) + 1;
    } else {
      db.customers.push({ ...user, firstSeen: now, lastSeen: now, logins: 1 });
    }
    try { await saveDb(); } catch (e) { console.error('Failed to save customer:', e.message); }
    if (isNewCustomer && !isOwner) {
      await notifyOwnerPush('عميل جديد سجّل في المتجر 👤', (user.name || email) + ' — ' + email, '/admin.html');
    }
    const out = { ok: true, user, isOwner };
    if (isOwner) {
      out.token = newToken();
      await storeSession(out.token);
    }
    return res.json(out);
  } catch (e) {
    console.error('Google login failed:', e.message);
    return res.status(e.status || 500).json({ ok: false, error: e.status ? e.message : 'تعذر تسجيل الدخول بجوجل — حاول تاني' });
  }
});
// Native app sign-in: Google blocks OAuth inside embedded WebViews, so the
// app opens the sign-in page in the system browser; after Google sign-in
// the page gets a one-time code (5 minutes, single use, stored hashed)
// and deep-links back into the app, which exchanges it for the profile
// (and an admin session for the owner).
app.post('/api/auth/app-code', async (req, res) => {
  const credential = (req.body || {}).credential;
  if (!credential) return res.status(400).json({ ok: false, error: 'بيانات تسجيل الدخول ناقصة' });
  try {
    const info = await verifyGoogleCredential(credential);
    await refreshDb();
    const email = String(info.email || '').toLowerCase();
    const user = { name: info.name || '', email, picture: info.picture || '' };
    const isOwner = email === OWNER_EMAIL;
    if (!Array.isArray(db.customers)) db.customers = [];
    const now = new Date().toISOString();
    const existing = db.customers.find((c) => c.email === email);
    const isNewCustomer = !existing;
    if (existing) {
      existing.name = user.name || existing.name;
      existing.picture = user.picture || existing.picture;
      existing.lastSeen = now;
      existing.logins = (existing.logins || 1) + 1;
    } else {
      db.customers.push({ ...user, firstSeen: now, lastSeen: now, logins: 1 });
    }
    if (!Array.isArray(db.appAuthCodes)) db.appAuthCodes = [];
    const cutoff = Date.now() - 10 * 60 * 1000;
    db.appAuthCodes = db.appAuthCodes.filter((c) => !c.used && c.createdAt > cutoff);
    const code = crypto.randomBytes(24).toString('hex');
    db.appAuthCodes.push({
      codeHash: crypto.createHash('sha256').update(code).digest('hex'),
      ...user, isOwner, used: false, createdAt: Date.now(),
    });
    try { await saveDb(); } catch (e) { console.error('Failed to save app auth code:', e.message); }
    if (isNewCustomer && !isOwner) {
      await notifyOwnerPush('عميل جديد سجّل في المتجر 👤', (user.name || email) + ' — ' + email, '/admin.html');
    }
    return res.json({ ok: true, code });
  } catch (e) {
    console.error('App code failed:', e.message);
    return res.status(e.status || 500).json({ ok: false, error: e.status ? e.message : 'تعذر تسجيل الدخول بجوجل — حاول تاني' });
  }
});
app.post('/api/auth/app-exchange', async (req, res) => {
  const code = String((req.body || {}).code || '');
  if (!code) return res.status(400).json({ ok: false, error: 'الكود ناقص' });
  await refreshDb();
  const hash = crypto.createHash('sha256').update(code).digest('hex');
  if (!Array.isArray(db.appAuthCodes)) db.appAuthCodes = [];
  const entry = db.appAuthCodes.find((c) => c.codeHash === hash);
  if (!entry || entry.used || Date.now() - entry.createdAt > 5 * 60 * 1000) {
    return res.status(401).json({ ok: false, error: 'الكود انتهت صلاحيته — سجّل دخولك تاني' });
  }
  entry.used = true;
  try { await saveDb(); } catch (e) {}
  const out = {
    ok: true,
    user: { name: entry.name || '', email: entry.email, picture: entry.picture || '' },
    isOwner: !!entry.isOwner,
  };
  if (entry.isOwner) {
    out.token = newToken();
    await storeSession(out.token);
  }
  return res.json(out);
});
app.post('/api/admin/google-login', async (req, res) => {
  const credential = (req.body || {}).credential;
  if (!credential) return res.status(400).json({ ok: false, error: 'بيانات تسجيل الدخول ناقصة' });
  try {
    const info = await verifyGoogleCredential(credential);
    if (String(info.email || '').toLowerCase() !== OWNER_EMAIL) {
      return res.status(403).json({ ok: false, error: 'الحساب ده مش حساب صاحب المتجر' });
    }
    const token = newToken();
    await storeSession(token);
    return res.json({ ok: true, token });
  } catch (e) {
    console.error('Google login failed:', e.message);
    return res.status(e.status || 500).json({ ok: false, error: e.status ? e.message : 'تعذر تسجيل الدخول بجوجل — حاول تاني' });
  }
});
// Admin: registered customers (people who signed in with Google)
app.get('/api/admin/customers', requireAdmin, (req, res) => {
  res.json({ ok: true, customers: [...(db.customers || [])].reverse() });
});
// Admin: is the saved session still valid? (store page checks before
// showing the owner his control-panel button)
app.get('/api/admin/me', requireAdmin, (req, res) => res.json({ ok: true }));
app.get('/api/admin/logout', async (req, res) => {
  const token = req.headers['x-admin-token'] || (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (token) await dropSession(token);
  res.json({ ok: true });
});

// Admin: list orders
app.get('/api/orders', requireAdmin, (req, res) => {
  res.json({ ok: true, orders: [...db.orders].reverse() });
});
// Admin: WhatsApp notification status + test
app.get('/api/admin/whatsapp', requireAdmin, (req, res) => {
  const provider = process.env.CALLMEBOT_APIKEY
    ? 'callmebot'
    : (process.env.WHATSAPP_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID ? 'meta' : 'none');
  res.json({
    ok: true,
    provider,
    configured: provider !== 'none',
    template: process.env.WHATSAPP_TEMPLATE || 'order_notification',
    to: process.env.CALLMEBOT_PHONE || process.env.WHATSAPP_TO || db.settings.whatsappIntl || '',
  });
});
app.post('/api/admin/whatsapp-test', requireAdmin, async (req, res) => {
  const testOrder = {
    orderNumber: 'تجريبي', clientName: 'اختبار إشعار الواتساب', phone: db.settings.whatsapp || '',
    items: [{ name: 'تصميم لوجو احترافي', qty: 1, price: 2500 }],
    total: 2500, deposit: 1250, projectDesc: 'دي رسالة تجريبية من لوحة تحكم المتجر.', deliveryDate: '',
  };
  const r = await notifyOrderWhatsApp(testOrder);
  res.json({ ok: r.sent, notified: r.sent, reason: r.reason || null });
});
// Admin: resend the WhatsApp notification for one order
app.post('/api/admin/orders/:id/notify', requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const order = db.orders.find((o) => o.id === id);
  if (!order) return res.status(404).json({ ok: false, error: 'الطلب غير موجود' });
  const r = await notifyOrderWhatsApp(order);
  order.notified = !!r.sent;
  order.notifiedAt = r.sent ? new Date().toISOString() : order.notifiedAt;
  if (!r.sent) order.notifyError = r.reason; else delete order.notifyError;
  try { await saveDb(); } catch (e) { return res.status(500).json({ ok: false, error: 'تعذر الحفظ — حاول تاني' }); }
  res.json({ ok: true, notified: r.sent, reason: r.reason || null });
});
// Admin: update an order (status / revisions)
app.post('/api/admin/orders/:id', requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const order = db.orders.find((o) => o.id === id);
  if (!order) return res.status(404).json({ ok: false, error: 'الطلب غير موجود' });
  const b = req.body || {};
  const oldStatus = order.status;
  const oldRevisions = order.revisions || 0;
  if (typeof b.status === 'string') order.status = b.status;
  if (Number.isInteger(b.revisions)) order.revisions = b.revisions;
  try { await saveDb(); } catch (e) { return res.status(500).json({ ok: false, error: 'تعذر الحفظ — حاول تاني' }); }
  // Notify the customer in the app/browser when his order moves.
  if (order.status !== oldStatus) {
    const msgs = {
      in_progress: ['بدأنا الشغل في طلبك #' + order.orderNumber + ' 🔧', 'طلبك دخل مرحلة التنفيذ، وهنبلغك أول ما يجهز.'],
      delivered: ['طلبك #' + order.orderNumber + ' جاهز ✅', 'تم تسليم طلبك بنجاح. شكراً لثقتك في Elbradee Store.'],
      cancelled: ['تم إلغاء طلبك #' + order.orderNumber, 'لو عندك أي استفسار، تواصل معانا على واتساب.'],
      new: ['طلبك #' + order.orderNumber + ' قيد المراجعة', 'هنبدأ الشغل فيه قريباً إن شاء الله.'],
    };
    const m = msgs[order.status];
    if (m) await notifyCustomerPush(order.email, m[0], m[1], '/');
  } else if (order.revisions !== oldRevisions) {
    await notifyCustomerPush(
      order.email,
      'تحديث على طلبك #' + order.orderNumber,
      'تم تسجيل جولة تعديلات رقم ' + order.revisions + ' على طلبك.',
      '/'
    );
  }
  res.json({ ok: true, order });
});
// Admin: delete an order permanently (only the owner, from the panel)
app.delete('/api/admin/orders/:id', requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const idx = db.orders.findIndex((o) => o.id === id);
  if (idx === -1) return res.status(404).json({ ok: false, error: 'الطلب غير موجود' });
  db.orders.splice(idx, 1);
  try { await saveDb(); } catch (e) { return res.status(500).json({ ok: false, error: 'تعذر الحفظ — حاول تاني' }); }
  res.json({ ok: true, deleted: id });
});
// Admin: delete one service / package. The panel's delete button calls these directly.
// Saving services/packages now merges instead of replacing the whole catalog,
// so a save from a panel that was opened earlier can no longer wipe items
// or revert prices that changed after the panel loaded.
app.delete('/api/admin/services/:id', requireAdmin, async (req, res) => {
  const id = req.params.id;
  const idx = db.services.findIndex((s) => s.id === id);
  if (idx === -1) return res.status(404).json({ ok: false, error: 'الخدمة غير موجودة' });
  db.services.splice(idx, 1);
  try { await saveDb(); } catch (e) { return res.status(500).json({ ok: false, error: 'تعذر الحفظ — حاول تاني' }); }
  res.json({ ok: true, deleted: id });
});
app.delete('/api/admin/packages/:id', requireAdmin, async (req, res) => {
  const id = req.params.id;
  const idx = db.packages.findIndex((p) => p.id === id);
  if (idx === -1) return res.status(404).json({ ok: false, error: 'الباقة غير موجودة' });
  db.packages.splice(idx, 1);
  try { await saveDb(); } catch (e) { return res.status(500).json({ ok: false, error: 'تعذر الحفظ — حاول تاني' }); }
  res.json({ ok: true, deleted: id });
});
// Admin: update settings (WhatsApp, rules, deposit, rounds, etc.)
app.post('/api/admin/settings', requireAdmin, async (req, res) => {
  const b = req.body || {};
  const s = db.settings;
  if (typeof b.whatsapp === 'string' && b.whatsapp.trim()) {
    s.whatsapp = b.whatsapp.trim();
    s.whatsappIntl = b.whatsapp.trim().replace(/^0/, '20').replace(/[^0-9]/g, '');
  }
  if (typeof b.whatsappIntl === 'string' && b.whatsappIntl.trim()) s.whatsappIntl = b.whatsappIntl.trim();
  if (Number.isFinite(Number(b.depositPercent))) s.depositPercent = Number(b.depositPercent);
  if (Number.isFinite(Number(b.freeRounds))) s.freeRounds = Number(b.freeRounds);
  if (Number.isFinite(Number(b.extraPercent))) s.extraPercent = Number(b.extraPercent);
  if (typeof b.behance === 'string' && b.behance.trim()) s.behance = b.behance.trim();
  if (typeof b.storeName === 'string' && b.storeName.trim()) s.storeName = b.storeName.trim();
  if (typeof b.profileImage === 'string' && b.profileImage.trim()) s.profileImage = b.profileImage.trim();
  if (b.texts && typeof b.texts === 'object' && !Array.isArray(b.texts)) {
    s.texts = s.texts || {};
    Object.keys(DEFAULT_TEXTS).forEach((k) => {
      if (typeof b.texts[k] === 'string') s.texts[k] = b.texts[k].slice(0, 500);
    });
  }
  try { await saveDb(); } catch (e) { return res.status(500).json({ ok: false, error: 'تعذر الحفظ — حاول تاني' }); }
  res.json({ ok: true, settings: s });
});
// Admin: update services and packages (merges by id; immediately reflected in GET /api/store)
app.post('/api/admin/services', requireAdmin, async (req, res) => {
  const b = req.body || {};
  function newId(prefix) { return prefix + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }
  function mergeList(current, incoming, mapFn) {
    const byId = new Map(current.map((x) => [x.id, x]));
    incoming.forEach((x, idx) => {
      const mapped = mapFn(x, idx);
      if (!mapped || !mapped.name) return;
      byId.set(mapped.id, { ...(byId.get(mapped.id) || {}), ...mapped });
    });
    return [...byId.values()];
  }
  // Full replace (used by the admin panel when adding or deleting items):
  // the sent list becomes the whole catalog, new items get a fresh id.
  function replaceList(incoming, mapFn) {
    return incoming.map((x, idx) => mapFn(x, idx)).filter((m) => m && m.name);
  }
  if (Array.isArray(b.services)) {
    const mapSvc = (x, i) => {
      const m = {
        id: String(x.id || newId('svc')),
        name: String(x.name || ''),
        nameEn: String(x.nameEn || ''),
        price: Math.max(0, Number(x.price) || 0),
        oldPrice: x.oldPrice !== undefined && x.oldPrice !== '' && x.oldPrice !== null ? Math.max(0, Number(x.oldPrice) || 0) : undefined,
        category: String(x.category || 'identity'),
        categoryEn: String(x.categoryEn || ''),
        desc: String(x.desc || ''),
        descEn: String(x.descEn || ''),
        image: String(x.image || ''),
      };
      if (m.oldPrice === undefined) delete m.oldPrice;
      return m;
    };
    db.services = b.replaceServices ? replaceList(b.services, mapSvc) : mergeList(db.services, b.services, mapSvc);
  }
  if (Array.isArray(b.packages)) {
    const mapPkg = (x, i) => {
      const m = {
        id: String(x.id || newId('pkg')),
        name: String(x.name || ''),
        nameEn: String(x.nameEn || ''),
        price: Math.max(0, Number(x.price) || 0),
        oldPrice: x.oldPrice !== undefined && x.oldPrice !== '' && x.oldPrice !== null ? Math.max(0, Number(x.oldPrice) || 0) : undefined,
        unit: String(x.unit || ''),
        unitEn: String(x.unitEn || ''),
        features: Array.isArray(x.features) ? x.features.map(String) : [],
        featuresEn: Array.isArray(x.featuresEn) ? x.featuresEn.map(String) : [],
        image: String(x.image || ''),
      };
      if (m.oldPrice === undefined) delete m.oldPrice;
      return m;
    };
    db.packages = b.replacePackages ? replaceList(b.packages, mapPkg) : mergeList(db.packages, b.packages, mapPkg);
  }
  if (Array.isArray(b.projects)) {
    db.projects = b.projects.filter((p) => p && p.title).map((p) => ({
      title: String(p.title || ''),
      category: String(p.category || ''),
      url: String(p.url || 'https://www.behance.net/ahmedelbradee'),
      image: String(p.image || ''),
      featured: !!p.featured,
      app: Number(p.app) || 0,
      views: Number(p.views) || 0,
    }));
  }
  try { await saveDb(); } catch (e) { return res.status(500).json({ ok: false, error: 'تعذر الحفظ — حاول تاني' }); }
  res.json({ ok: true, services: db.services, packages: db.packages, projects: db.projects });
});
// Admin: change password (server-side, stored as salted hash only)
app.post('/api/admin/change-password', requireAdmin, async (req, res) => {
  const b = req.body || {};
  if (!verifyPassword(b.oldPassword)) return res.status(401).json({ ok: false, error: 'كلمة السر الحالية غير صحيحة' });
  const next = normalizePassword(b.newPassword);
  if (next.length < 4) return res.status(400).json({ ok: false, error: 'كلمة السر الجديدة قصيرة جداً (4 أحرف على الأقل)' });
  const salt = crypto.randomBytes(8).toString('hex');
  const hex = hashWithSalt(salt, next);
  db.settings.adminPasswordHash = `${salt}$${hex}`;
  try { await saveDb(); } catch (e) { return res.status(500).json({ ok: false, error: 'تعذر الحفظ — حاول تاني' }); }
  res.json({ ok: true });
});

// Admin page + store page routes (explicit, in addition to static serving)
app.get('/admin', (req, res) => res.sendFile(path.join(__dirname, 'public', 'admin.html')));
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

// Start only after the database is loaded, so no request ever sees empty defaults.
initDb()
  .then(async () => {
    // One-time restore (2026-12-12): a stale serverless instance overwrote
    // Ahmed's own catalog edits with defaults. Restore his saved catalog
    // (services, packages, texts) once, then never again.
    if (pool && !db.settings.catalogRestored20261212) {
      try {
        const backup = CATALOG_BACKUP;
        db.services = backup.services;
        db.packages = backup.packages;
        if (backup.texts) db.settings.texts = { ...db.settings.texts, ...backup.texts };
        db.settings.catalogRestored20261212 = true;
        await saveDb();
        console.log('Catalog restored from Ahmed backup (one-time).');
      } catch (e) { console.error('Catalog restore failed:', e.message); }
    }
    app.listen(PORT, () => console.log(`Ahmed El-Bradee store listening on port ${PORT} (db: ${pool ? 'Postgres' : 'JSON file'})`));
  })
  .catch((e) => { console.error('Failed to initialise database:', e.message); process.exit(1); });
module.exports = app;

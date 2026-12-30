# إعداد whatsi Z-ray بدون Docker

يستخدم whatsi Z-ray PostgreSQL لتخزين الرسائل والتقارير، ويستخدم Redis مع BullMQ لمعالجة الرسائل الصوتية. لا يستورد هذا الإعداد أي بيانات قديمة.

## الإعداد على الـVPS

ملف `.env` يتضمن إعداد الاتصالين المحليين:

- PostgreSQL: `127.0.0.1:5432`، قاعدة البيانات `whatsi_app`، المستخدم `postgres`.
- Redis: `127.0.0.1:6379`، قاعدة Redis رقم `0`، دون كلمة مرور.

ثبّت PostgreSQL وRedis مباشرة على الـVPS وشغّل خدمتيهما دون Docker. أنشئ قاعدة PostgreSQL فارغة باسم `whatsi_app` واجعل بيانات الدخول مطابقة لـ`DATABASE_URL`. لا تستخدم قاعدة بيانات مشروع آخر. اترك Redis يستمع محليًا على `127.0.0.1` ولا تعرض منافذ الخدمات للإنترنت.

بعد ضبط `.env` وتشغيل الخدمتين، طبّق مخطط قاعدة البيانات باستخدام `npm run db:migrate`، ثم شغّل whatsi Z-ray. عند تعديل مخطط Prisma في بيئة التطوير، أنشئ migration باستخدام `npm run db:migrate:dev -- --name وصف-التغيير` وراجع ملف SQL الناتج قبل نشره. إذا غيّرت كلمة مرور PostgreSQL أو منافذ الخدمتين، حدّث رابط الاتصال المقابل في `.env`. خذ نسخًا احتياطية منتظمة من قاعدة PostgreSQL.

## تحديث الموقع

الواجهة في `web/` والسيرفر بيعرض النسخة المبنية من `web/dist` (مش موجودة في git)، فـ `git pull` لوحده مش كفاية:

```bash
git pull --ff-only
npm run build:web          # Node 20.19+ أو 22.12+، أو ابنيها على جهازك وانقل web/dist
pm2 restart whatsi-dashboard
```

`pm2 restart whatsi` بيقفل برنامج الواتساب ويفتحه تاني، فمتعملوش غير لو `main.js` أو `preload.js` أو `renderer.js` اتغيروا.

## QC بنظام المنحة الممولة بالكامل + إعدادات Gemini

- المرجع الحاكم للتقييم موجود في `sales-playbook.js` (مراحل البيع، المحاور وأوزانها، أكواد المخالفات V01–V15).
  أي تعديل في السياسة يتم هناك فقط. التقارير القديمة لا يُعاد توليدها؛ التعديل يسري على الجديد فقط.
- بعد التحديث نفّذ: `npm run db:migrate` (يضيف أعمدة تقييم QC لكل شات في `customer_profiles`).
- تقييم QC لكل شات يعمل تلقائيًا على السيرفر كل 15 دقيقة للشاتات اللي هديت وفيها جديد فقط.
  النتيجة تظهر في لوحة "تقييم QC لكل شات" أسفل التقرير، وعبر `GET /api/qc-summary?days=7`.

متغيرات اختيارية في `.env`:

```
# ترتيب الموديلات (الأرخص أولًا). لو موديل وقع أو اتقفل يتحول تلقائيًا للي بعده.
GEMINI_MODELS=gemini-3.1-flash-lite,gemini-3.5-flash-lite,gemini-3.6-flash
# أو لكل مهمة: GEMINI_REPORT_MODELS / GEMINI_DELTA_MODELS / GEMINI_QC_MODELS / GEMINI_AUDIO_MODELS
# أسعار تقديرية لحساب التكلفة (USD لكل مليون توكن) لو Google غيّرت الأسعار:
# GEMINI_PRICES={"gemini-3.1-flash-lite":{"textInput":0.25,"audioInput":0.5,"output":1.5}}
QC_SWEEP_MINUTES=15      # 0 = إيقاف التقييم التلقائي لكل شات
QC_IDLE_MINUTES=45       # لا يُقيَّم الشات إلا بعد هدوئه المدة دي (يمنع إعادة التقييم وسط المحادثة)
QC_BATCH_SIZE=40         # أقصى عدد شاتات في الدورة الواحدة
```

حالة الموديلات (متاح / في فترة راحة): `GET /api/model-status` (مجلس الإدارة فقط).

### سحب السجل والفويسات والتصدير
- أول ما حساب واتساب يفتح في تطبيق الديسكتوب، التطبيق بيسحب كل الرسايل والفويسات القديمة من كل الشاتات (مرة واحدة لكل حساب، بهدوء عشان ميضغطش على واتساب). زرار «سحب السجل القديم» في الشريط الجانبي يعيد السحب للحساب المفتوح.
- مدى السحب = `DATA_RETENTION_DAYS` (36500 = كل السجل).
- كل الفويسات (حتى اللي جت من المزامنة) بتتفرّغ. الفويس اللي يفشل بيتعاد `AUDIO_MAX_ROUNDS` جولات (الافتراضي 3) وبعدها يتسجل سبب الفشل بدل ما يتعاد للأبد.
- تقييم كل شات بيقرا سجل الشات كله بحد أقصى `QC_MAX_MESSAGES` رسالة (الافتراضي 400)، وبيستنى تفريغ الفويسات الحديثة قبل ما يقيّم.
- تصدير Excel من الداشبورد: كل الرسايل والفويسات، وتقييم كل شات (`/api/export/messages` و`/api/export/qc`).
- «تقييم كل الشاتات القديمة» (أعضاء مجلس الإدارة): `POST /api/qc-backfill`.

## الأمان على السيرفر (لازم)

البرنامج عليه شاتات وأرقام الطلاب وفويساتهم، فكل خطوة هنا مطلوبة. بعد ما تخلص شغّل الفحص:

```bash
sudo bash scripts/security-check.sh     # قراءة بس، بيطلع ❌ لكل حاجة لسه مفتوحة
```

### 1. الموقع وراه Nginx بـ HTTPS بس

الموقع بيسمع على `127.0.0.1:3050`، ومحدش يوصله من برة غير من Nginx.

```nginx
# /etc/nginx/conf.d/whatsi-limits.conf
limit_req_zone $binary_remote_addr zone=whatsi_login:10m rate=10r/m;
limit_req_zone $binary_remote_addr zone=whatsi_api:10m rate=30r/s;
server_tokens off;
```

```nginx
# /etc/nginx/sites-available/whatsi
server {
    listen 443 ssl http2;
    server_name whatsi.khatwa-study.com;
    ssl_certificate     /etc/letsencrypt/live/whatsi.khatwa-study.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/whatsi.khatwa-study.com/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    client_max_body_size 2m;

    add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;

    location ~ /\. { deny all; }          # .env و .git وأي ملف مخفي

    location = /api/auth/login {
        limit_req zone=whatsi_login burst=5 nodelay;
        proxy_pass http://127.0.0.1:3050;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto https;
    }
    location /api/live-stream {
        proxy_pass http://127.0.0.1:3050;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto https;
        proxy_buffering off;
        proxy_read_timeout 1h;
    }
    location / {
        limit_req zone=whatsi_api burst=60 nodelay;
        proxy_pass http://127.0.0.1:3050;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto https;
    }
}
server { listen 80; server_name whatsi.khatwa-study.com; return 301 https://$host$request_uri; }
```

الشهادة: `sudo certbot --nginx -d whatsi.khatwa-study.com`، وبعدها `sudo nginx -t && sudo systemctl reload nginx`.

لو المديرين بيدخلوا من مكتب ثابت، الأقوى إنك تقفل الموقع على عناوين الـ IP بتاعتهم: `allow 1.2.3.4; deny all;` جوه `server`.

### 2. الجدار الناري: SSH وHTTPS بس

```bash
sudo ufw default deny incoming
sudo ufw allow OpenSSH && sudo ufw allow 'Nginx Full'
sudo ufw enable
```

بورتات الموقع (3050) والداتابيز (5432) وRedis (6379) والـ VNC (5900–5910 و6080) متتفتحش أبدًا.

### 3. الـ VNC (أخطر نقطة: اللي يدخله يشوف واتساب كل السيلز)

- يسمع على localhost بس: `x11vnc -localhost -rfbauth ~/.vnc/passwd` أو `vncserver -localhost yes`، ولو noVNC: `websockify 127.0.0.1:6080 127.0.0.1:5900`.
- كلمة سر للـ VNC: `x11vnc -storepasswd` (أو `vncpasswd`)، طويلة ومختلفة عن أي كلمة سر تانية.
- تفتحه من جهازك بنفق SSH بس:
  `ssh -L 6080:127.0.0.1:6080 user@server` وبعدها `http://localhost:6080`.
- لو لازم يتفتح من المتصفح من غير SSH: حطه ورا Nginx بـ HTTPS وكلمة سر (`auth_basic`) و`allow`/`deny` على IP المكتب. متفتحوش مباشرة أبدًا.

### 4. SSH

```bash
# بعد ما تتأكد إن مفتاحك شغال (ssh-copy-id user@server)
sudo sed -i 's/^#\?PermitRootLogin.*/PermitRootLogin no/; s/^#\?PasswordAuthentication.*/PasswordAuthentication no/' /etc/ssh/sshd_config
sudo systemctl reload ssh
sudo apt install -y fail2ban unattended-upgrades
sudo systemctl enable --now fail2ban
sudo dpkg-reconfigure -plow unattended-upgrades
```

افتح جلسة SSH تانية وجرب الدخول قبل ما تقفل الأولى، عشان متقفلش نفسك بره السيرفر.

### 5. الداتابيز وRedis

- PostgreSQL: `listen_addresses = 'localhost'` في `postgresql.conf`، و`scram-sha-256` في `pg_hba.conf`.
- مستخدم خاص للبرنامج بدل `postgres` (الأدمن):

```sql
CREATE USER whatsi WITH PASSWORD 'كلمة-سر-طويلة-عشوائية';
GRANT CONNECT ON DATABASE whatsi_app TO whatsi;
\c whatsi_app
GRANT USAGE, CREATE ON SCHEMA public TO whatsi;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO whatsi;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO whatsi;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO whatsi;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO whatsi;
```

  وغيّر `DATABASE_URL` في `.env`. (الـ migrations ممكن تفضل تتعمل بمستخدم الأدمن.)
- Redis: في `/etc/redis/redis.conf`: `bind 127.0.0.1 ::1` و`protected-mode yes` و`requirepass كلمة-سر-طويلة`، وبعدها `REDIS_URL=redis://:كلمة-السر@127.0.0.1:6379/0`.

### 6. الملفات والتشغيل

```bash
chmod 600 .env                     # محدش غير صاحب البرنامج يقرا المفاتيح وكلمات السر
chmod -R go-rwx audio_messages 2>/dev/null
```

- شغّل pm2 بمستخدم عادي مش `root`.
- النسخ الاحتياطي: `pg_dump` كل يوم، متشفر (`gpg -c`)، ونسخة بره السيرفر. وجرّب ترجّع منها مرة.
- لو `GEMINI_API_KEY` أو كلمة سر الداتابيز اتبعتوا لأي حد أو اتحطوا في مكان مكشوف: غيّرهم فورًا.

### 7. تطبيق إعداد الـ HOST

`pm2 restart` مش بيقرا `ecosystem.config.js` تاني، فبعد ما Nginx يشتغل:
`pm2 delete whatsi-dashboard && pm2 start ecosystem.config.js && pm2 save`

### الحماية اللي جوه البرنامج نفسه

- **الدخول:** 5 محاولات غلط لنفس الاسم أو 20 من نفس الجهاز = قفل 15 دقيقة، وتنبيه على `ALERT_WEBHOOK_URL`. كل دخول ناجح أو فاشل بيتسجل في `pm2 logs` بالـ IP (ابحث عن `[Security]`).
- **الجلسات:** التوكن مش بيتخزن في الداتابيز (بصمته بس)، ومدته 7 أيام (`SESSION_DAYS` في `.env`، أقصى 30). تغيير كلمة السر أو الصلاحيات بيخرّج المستخدم من كل الأجهزة.
- **لو حساب اتسرق:** غيّر كلمة سره من الإعدادات (بيخرج من كل مكان فورًا)، أو `DELETE /api/users/:id/sessions`. المستخدم نفسه: `POST /api/auth/logout-all`.
- **كلمات السر:** 10 حروف على الأقل وفيها حروف وأرقام. أي كلمة سر اتكتبت نص صريح في pgAdmin بتتشفر أول ما السيرفر يقوم.
- **الطلبات:** 1200 طلب في الدقيقة لكل جهاز (`API_RATE_LIMIT_PER_MIN`)، وحجم الطلب 1 ميجا بالكتير.
- **المتصفح:** CSP بيمنع أي سكريبت أو اتصال بره السيرفر، والموقع متتفتحش جوه iframe، وبيانات الـ API متتخزنش في الكاش.
- **أخطاء السيرفر:** التفاصيل في الـ log بس، والمستخدم يشوف رسالة عامة.
- **برنامج الواتساب (VNC):**
  - أي لينك في شات بيتمنع يفتح نافذة جوه البرنامج.
  - نوافذ واتساب متقدرش تروح لأي موقع غير واتساب.
  - صلاحياتها الإشعارات والميكروفون والنسخ بس.
  - أوامر الإدارة (مسح الرسايل، حفظ الحسابات) بتتقبل من الشاشة الرئيسية بس، ورسايل التسجيل لازم تكون من نافذة واتساب الحساب نفسه.
  - المحاولات الممنوعة بتتسجل في `pm2 logs whatsi` تحت `[Security]`.

## تنبيهات فصل واتساب

- الموقع بيعرض شريط أحمر لو واتساب أي سيلز مش متصل 15 دقيقة جوه مواعيد شغله.
- اختياري: `ALERT_WEBHOOK_URL=` في `.env` (Slack / Discord / Google Chat) عشان التنبيه يوصل على الموبايل.
- برنامج Electron نفسه (pm2 id 3) لازم يفضل في pm2 مع `pm2 save` عشان يقوم لوحده لو وقع.

## تنبيهات المدير الفورية (🔔 في الموقع + نفس الـ webhook)

- 💰 طالب قال هيدفع، وآخر رسالة منه ومحدش رد من 20 دقيقة جوه مواعيد السيلز. تغيير المدة: `DEAL_WAIT_ALERT_MINUTES=` في `.env`.
- 💸 سعر أو باقة غلط، و🚨 فلوس أو اتفاق برة الشركة: بيطلعوا من تقييم الشات (شاتات آخر 24 ساعة بس).
- 🗑️ السيلز مسح رسالة بعد ما بعتها أو عدّلها: النص الأصلي بيفضل في الشات وعليه علامة.
- كل تنبيه بيتبعت مرة واحدة بس.

## ملفات جديدة على جهاز البرنامج

- `pending-saves.json` في مجلد بيانات البرنامج: رسايل فشل حفظها ومستنية إعادة (بتتعاد كل 15 ثانية لوحدها).
- `failed-saves.jsonl`: اللي فضل يفشل يوم كامل (نادر). لو لقيته، ابعته للمطور.

## الاختبارات

`npm test`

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

الموقع بقى بيسمع على `127.0.0.1:3050` بس، والدخول من برة لازم يكون عن طريق Nginx بـ HTTPS.

1. **Nginx** (مثال `/etc/nginx/sites-available/whatsi`):

```nginx
server {
    listen 443 ssl http2;
    server_name whatsi.khatwa-study.com;
    ssl_certificate     /etc/letsencrypt/live/whatsi.khatwa-study.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/whatsi.khatwa-study.com/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:3050;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto https;
    }
    location /api/live-stream {
        proxy_pass http://127.0.0.1:3050;
        proxy_buffering off;
        proxy_read_timeout 1h;
    }
}
server { listen 80; server_name whatsi.khatwa-study.com; return 301 https://$host$request_uri; }
```

   الشهادة: `sudo certbot --nginx -d whatsi.khatwa-study.com`

2. **الجدار الناري**: افتح SSH وHTTPS بس، واقفل 3050 وبورتات الـ VNC:

```bash
sudo ufw allow OpenSSH && sudo ufw allow 'Nginx Full'
sudo ufw deny 3050 && sudo ufw deny 5900:5910/tcp && sudo ufw deny 6080
sudo ufw enable
```

3. **الـ VNC**: يسمع على localhost بس (مثلاً `x11vnc -localhost` أو `websockify 127.0.0.1:6080`)، وتفتحه من جهازك بنفق SSH:
   `ssh -L 6080:127.0.0.1:6080 user@server` وبعدها افتح `http://localhost:6080`.

4. **تطبيق إعداد الـ HOST الجديد**: `pm2 restart` مش بيقرا `ecosystem.config.js` تاني، فبعد ما Nginx يشتغل:
   `pm2 delete whatsi-dashboard && pm2 start ecosystem.config.js && pm2 save`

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

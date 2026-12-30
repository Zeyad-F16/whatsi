#!/usr/bin/env bash
# فحص أمان سيرفر واتسي — قراءة بس، مش بيغيّر أي حاجة.
# التشغيل على السيرفر:  sudo bash scripts/security-check.sh
# كل سطر ❌ لازم يتصلح، و⚠️ يستاهل مراجعة.

APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
bad=0; warn=0
ok()   { echo "✅ $1"; }
fail() { echo "❌ $1"; bad=$((bad+1)); }
note() { echo "⚠️  $1"; warn=$((warn+1)); }

echo "== البورتات المفتوحة للإنترنت"
if command -v ss >/dev/null; then
  exposed=$(ss -ltnH | awk '{print $4}' | grep -vE '^(127\.[0-9.]+(%[[:alnum:]]+)?|\[::1\]|::1):' | sed 's/.*://' | sort -un | tr '\n' ' ')
  for p in $exposed; do
    case "$p" in
      22|80|443) ok "بورت $p مفتوح (طبيعي)";;
      3050) fail "بورت الموقع 3050 مفتوح للإنترنت. لازم يسمع على 127.0.0.1 بس (HOST=127.0.0.1) والدخول من Nginx";;
      5432) fail "PostgreSQL (5432) مفتوح للإنترنت. خليه listen_addresses = 'localhost'";;
      6379) fail "Redis (6379) مفتوح للإنترنت. خليه bind 127.0.0.1";;
      59[0-9][0-9]|6080|6081) fail "بورت VNC ($p) مفتوح للإنترنت. خليه على localhost وادخل بنفق SSH";;
      *) note "بورت $p مفتوح للإنترنت. اتأكد إنه مطلوب";;
    esac
  done
else
  note "أمر ss مش موجود، مقدرتش أفحص البورتات"
fi

echo "== الجدار الناري"
if command -v ufw >/dev/null && ufw status 2>/dev/null | grep -q "Status: active"; then ok "ufw شغال"; else fail "الجدار الناري (ufw) مش شغال"; fi

echo "== SSH"
SSHD=$(sshd -T 2>/dev/null)
if [ -n "$SSHD" ]; then
  echo "$SSHD" | grep -qi '^permitrootlogin no' && ok "الدخول بـ root مقفول" || fail "الدخول بـ root على SSH مفتوح (PermitRootLogin no)"
  echo "$SSHD" | grep -qi '^passwordauthentication no' && ok "SSH بالمفاتيح بس" || fail "SSH بيقبل كلمة سر (PasswordAuthentication no بعد ما تضيف مفتاحك)"
else
  note "مقدرتش أقرا إعدادات SSH (شغّل السكريبت بـ sudo)"
fi
systemctl is-active --quiet fail2ban 2>/dev/null && ok "fail2ban شغال" || note "fail2ban مش متسطب أو مش شغال"
systemctl is-enabled --quiet unattended-upgrades 2>/dev/null && ok "التحديثات الأمنية التلقائية شغالة" || note "التحديثات الأمنية التلقائية مش شغالة (unattended-upgrades)"

echo "== ملف .env"
ENV="$APP_DIR/.env"
if [ -f "$ENV" ]; then
  perm=$(stat -c %a "$ENV")
  [ "$perm" = "600" ] || [ "$perm" = "400" ] && ok ".env صلاحياته $perm" || fail ".env صلاحياته $perm (لازم chmod 600)"
  grep -qE '^DATABASE_URL=.*://postgres:' "$ENV" && note "الداتابيز بتستخدم مستخدم postgres (الأدمن). الأفضل مستخدم خاص للبرنامج"
  grep -qE '^REDIS_URL="?redis://(127\.0\.0\.1|localhost)' "$ENV" && note "Redis من غير كلمة سر. ضيف requirepass وحطها في REDIS_URL"
  grep -qE '^(DASHBOARD_HOST|HOST)=0\.0\.0\.0' "$ENV" && fail "HOST=0.0.0.0 في .env: الموقع بيسمع على كل الشبكات"
else
  note "مفيش .env في $APP_DIR"
fi
[ -d "$APP_DIR/.git" ] && [ "$(stat -c %a "$APP_DIR")" -gt 755 ] 2>/dev/null && note "مجلد البرنامج صلاحياته واسعة"

echo "== Nginx"
if command -v nginx >/dev/null; then
  conf=$(nginx -T 2>/dev/null)
  echo "$conf" | grep -q "ssl_certificate" && ok "HTTPS متظبط" || fail "مفيش شهادة HTTPS في Nginx"
  echo "$conf" | grep -qE "server_tokens\s+off" && ok "Nginx مش بيكشف نسخته" || note "ضيف server_tokens off;"
  echo "$conf" | grep -q "limit_req_zone" && ok "فيه حد للطلبات في Nginx" || note "مفيش limit_req على صفحة الدخول في Nginx"
else
  fail "Nginx مش متسطب: الموقع لازم يتفتح بـ HTTPS من وراه"
fi

echo "== التشغيل"
if command -v pm2 >/dev/null; then
  pm2 jlist 2>/dev/null | grep -q '"username":"root"' && note "pm2 شغال بـ root. الأفضل مستخدم عادي" || true
fi
pgrep -u root -f "node .*server.js" >/dev/null && note "سيرفر الموقع شغال بـ root"

echo
echo "النتيجة: $bad مشكلة لازم تتصلح، و$warn للمراجعة."
[ "$bad" -eq 0 ]

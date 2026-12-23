/**
 * إنشاء حساب "عضو مجلس إدارة" في قاعدة البيانات الحالية (المحددة في DATABASE_URL).
 * الاستخدام:  node scripts/create-admin.js <username> <password> [الاسم]
 */
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });
const db = require('../database');
const auth = require('../auth-service');

(async () => {
  const [username, password, ...nameParts] = process.argv.slice(2);
  if (!username || !password) {
    console.error('الاستخدام: node scripts/create-admin.js <username> <password> [الاسم]');
    process.exit(1);
  }
  await db.initialize();
  const user = await auth.createUser({ username, password, name: nameParts.join(' ') || username, role: 'BOARD_MEMBER' });
  console.log(`تم إنشاء الحساب: ${user.username} (${user.role})`);
  await db.close();
})().catch(async err => {
  console.error('تعذر إنشاء الحساب:', err.message);
  await db.close().catch(() => {});
  process.exit(1);
});

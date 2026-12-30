import { Check, Eye, EyeOff, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Avatar, Box } from '../../components/Box';
import { Button, IconButton } from '../../components/Button';
import { useFeedback } from '../../components/Feedback';
import { FormDrawer, FormError } from '../../components/FormDrawer';
import { Segmented } from '../../components/Motion';
import { TextField } from '../../components/TextField';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { cairoDay, dayShort, num } from '../../lib/format';
import type { Account } from './RepsTab';

export type SystemUser = { id: number | string; username: string; name: string; role: 'BOARD_MEMBER' | 'SALES_MANAGER_QC'; allAccounts: boolean; allowedAccounts: string[]; createdAt: string };
const ROLES = [{ value: 'SALES_MANAGER_QC', label: 'مدير مبيعات' }, { value: 'BOARD_MEMBER', label: 'مجلس الإدارة' }] as const;
const isBoard = (u: { role: string }) => u.role === 'BOARD_MEMBER';
/** المسموح بيهم محفوظين بالـ id، والقديم منهم ممكن يبقى بالاسم. */
const allowedIds = (u: SystemUser, accounts: Account[]) => accounts.filter((a) => u.allowedAccounts.includes(a.id) || u.allowedAccounts.includes(a.name)).map((a) => a.id);

export function UsersTab({ users, accounts, onEdit }: { users: SystemUser[]; accounts: Account[]; onEdit: (id: string) => void }) {
  const { user: me } = useAuth();
  const scope = (u: SystemUser) => {
    if (isBoard(u)) return 'بيشوف كل حاجة ويعدل الإعدادات';
    if (u.allAccounts) return 'بيشوف كل السيلز';
    const names = accounts.filter((a) => allowedIds(u, accounts).includes(a.id)).map((a) => a.name);
    return names.length ? `بيشوف ${names.join('، ')}` : null;
  };
  return (
    <Box title={`المستخدمين (${num(users.length)})`} note="اللي يقدروا يدخلوا على واتسي" action={<Button onClick={() => onEdit('new')}><Plus size={17} aria-hidden="true" />إضافة مستخدم</Button>}>
      <ul className="-mx-3">
        {users.map((u) => (
          <li key={u.id}>
            <button type="button" onClick={() => onEdit(String(u.id))} className="grid w-full items-center gap-x-8 gap-y-2 rounded-md px-3 py-3 text-start transition-colors hover:bg-subtle md:grid-cols-[minmax(0,1.1fr)_8rem_minmax(0,2fr)_auto]">
              <span className="flex min-w-0 items-center gap-3"><Avatar name={u.name} className="size-10" /><span className="min-w-0"><span className="block truncate font-medium">{u.name}{String(me?.id) === String(u.id) && <span className="font-normal text-muted"> (انت)</span>}</span><bdi dir="ltr" className="block truncate text-start text-xs text-muted">{u.username}</bdi></span></span>
              <span className="max-md:ps-13">{isBoard(u) ? 'مجلس الإدارة' : 'مدير مبيعات'}</span>
              <span className={`max-md:ps-13 ${scope(u) ? 'text-muted' : 'text-warning'}`}>{scope(u) ?? 'مش هيشوف أي سيلز. حددله سيلز.'}</span>
              <span className="text-xs text-muted max-md:ps-13">من {dayShort(cairoDay(u.createdAt))}</span>
            </button>
          </li>
        ))}
      </ul>
    </Box>
  );
}

export function UserForm({ user, accounts, onClose, onSaved }: { user: SystemUser | null; accounts: Account[]; onClose: () => void; onSaved: () => void }) {
  const { user: me } = useAuth();
  const { toast, ask } = useFeedback();
  const [first] = useState(() => ({ username: user?.username ?? '', name: user?.name ?? '', password: '', role: user?.role ?? 'SALES_MANAGER_QC' as SystemUser['role'], all: user ? user.allAccounts : true, allowed: user ? allowedIds(user, accounts) : [] as string[] }));
  const [form, setForm] = useState(first);
  const [visible, setVisible] = useState(false);
  const [removeError, setRemoveError] = useState('');
  const set = (changes: Partial<typeof form>) => setForm((f) => ({ ...f, ...changes }));
  const self = !!user && String(me?.id) === String(user.id);
  const board = form.role === 'BOARD_MEMBER';

  const save = async () => {
    if (!form.username.trim()) throw new Error('اكتب اسم المستخدم.');
    if (!user && !form.password) throw new Error('اكتب كلمة سر للمستخدم.');
    if (form.password && (form.password.length < 10 || !/\p{L}/u.test(form.password) || !/\d/.test(form.password))) throw new Error('كلمة السر لازم تبقى 10 حروف أو أكتر، وفيها حروف وأرقام.');
    if (!board && !form.all && !form.allowed.length) throw new Error('اختار سيلز واحد على الأقل، أو خليه يشوف الكل.');
    const body = { username: form.username.trim(), name: form.name.trim() || form.username.trim(), role: form.role, allAccounts: board || form.all, allowedAccounts: board || form.all ? [] : form.allowed, ...(form.password ? { password: form.password } : {}) };
    await api(user ? `/users/${user.id}` : '/users', { method: user ? 'PUT' : 'POST', body });
    toast(user ? `اتحفظت بيانات ${body.name}.` : `${body.name} اتضاف ويقدر يدخل دلوقتي.`);
    onSaved();
  };
  const remove = async () => {
    if (!user || !(await ask({ title: `تحذف ${user.name}؟`, text: 'مش هيقدر يدخل على واتسي تاني. الشاتات والتقييمات مش هتتأثر.', confirm: 'حذف المستخدم' }))) return;
    try { await api(`/users/${user.id}`, { method: 'DELETE' }); toast(`${user.name} اتحذف.`); onSaved(); } catch (err) { setRemoveError((err as Error).message); }
  };

  return (
    <FormDrawer title={user ? `تعديل ${user.name}` : 'إضافة مستخدم'} save={user ? 'حفظ التعديلات' : 'إضافة المستخدم'} dirty={JSON.stringify(form) !== JSON.stringify(first)} onSave={save} onClose={onClose}
      footer={user && !self && <Button variant="ghost" className="h-12 text-danger" onClick={() => void remove()}><Trash2 size={17} aria-hidden="true" />حذف المستخدم</Button>}>
      <TextField label="الاسم" placeholder="الاسم اللي هيظهر" autoFocus={!user} value={form.name} onChange={(e) => set({ name: e.target.value })} />
      <div>
        <TextField label="اسم المستخدم" placeholder="بيدخل بيه" dir={form.username ? 'ltr' : undefined} autoComplete="off" disabled={!!user} value={form.username} onChange={(e) => set({ username: e.target.value })} />
        {user && <p className="mt-1.5 text-xs text-muted">اسم المستخدم مبيتغيرش بعد الإضافة.</p>}
      </div>
      <TextField label={user ? 'كلمة سر جديدة' : 'كلمة السر'} placeholder={user ? 'سيبها فاضية لو مش هتغيرها' : '8 أو أكتر، حروف وأرقام'} type={visible ? 'text' : 'password'} autoComplete="new-password" value={form.password} onChange={(e) => set({ password: e.target.value })}
        action={<IconButton label={visible ? 'إخفاء كلمة السر' : 'إظهار كلمة السر'} onClick={() => setVisible((v) => !v)}>{visible ? <EyeOff size={18} /> : <Eye size={18} />}</IconButton>} />
      <div>
        <p className="mb-2 font-medium">الدور</p>
        {self ? <p className="text-muted">مجلس الإدارة. دورك بيغيره عضو تاني من المجلس.</p> : <Segmented label="الدور" value={form.role} options={ROLES} onChange={(role) => set({ role })} className="flex w-fit bg-subtle" />}
        {!self && <p className="mt-2 text-xs text-muted">{board ? 'بيشوف كل السيلز، ويعدل الإعدادات والمستخدمين.' : 'بيشوف التقارير بس، من غير الإعدادات.'}</p>}
      </div>
      {!board && (
        <div>
          <p className="mb-2 font-medium">يشوف مين</p>
          <Segmented label="يشوف مين" value={form.all ? 'all' : 'some'} options={[{ value: 'all', label: 'كل السيلز' }, { value: 'some', label: 'سيلز محددين' }]} onChange={(v) => set({ all: v === 'all' })} className="flex w-fit bg-subtle" />
          {!form.all && (accounts.length ? (
            <ul className="mt-3 grid gap-1 sm:grid-cols-2">
              {accounts.map((a) => {
                const on = form.allowed.includes(a.id);
                return <li key={a.id}><button type="button" role="checkbox" aria-checked={on} onClick={() => set({ allowed: accounts.map((x) => x.id).filter((id) => (id === a.id ? !on : form.allowed.includes(id))) })} className="flex w-full items-center gap-3 rounded-md px-3 py-2.5 text-start transition-colors hover:bg-subtle"><span aria-hidden="true" className={`flex size-5 shrink-0 items-center justify-center rounded-sm transition-colors ${on ? 'bg-action text-on-action' : 'border border-field'}`}>{on && <Check size={14} />}</span><span className="truncate">{a.name}</span></button></li>;
              })}
            </ul>
          ) : <p className="mt-3 text-muted">مفيش سيلز لسه. ضيف سيلز الأول.</p>)}
        </div>
      )}
      {removeError && <FormError>{removeError}</FormError>}
    </FormDrawer>
  );
}

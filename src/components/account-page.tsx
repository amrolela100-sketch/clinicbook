'use client';
import Link from 'next/link';
import { LogOut } from 'lucide-react';
import { useApp } from './app-provider';
import { Avatar, Loading, PageHeading } from './shared';
import { Button } from './ui/button';

const ROLE_LABELS: Record<string, string> = {
  patient: 'مريض',
  doctor: 'طبيب',
  receptionist: 'موظف استقبال',
  clinic_owner: 'مدير المركز',
  super_admin: 'مدير المنصة',
};

export function AccountPage() {
  const { data, logout } = useApp();
  const user = data?.user;
  if (!user) return <Loading />;
  const roleLabel = ROLE_LABELS[user.role] ?? user.role;
  return (
    <div className="public-container my-appointments">
      <PageHeading
        eyebrow="حسابك"
        title="بيانات حسابك."
        description="ما تراه هنا هو ما يعرفه كلينك بوك عن حسابك."
      />
      <section className="card" style={{ padding: 24, maxWidth: 640 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
          <Avatar name={user.name} size="lg" />
          <div>
            <strong style={{ display: 'block', fontSize: 20 }}>{user.name}</strong>
            <small className="muted">{roleLabel}</small>
          </div>
        </div>
        <dl style={{ display: 'grid', gap: 14, marginTop: 24 }}>
          <div>
            <dt className="muted" style={{ fontSize: 12 }}>
              البريد الإلكتروني
            </dt>
            <dd dir="ltr" style={{ margin: 0 }}>
              {user.email}
            </dd>
          </div>
          <div>
            <dt className="muted" style={{ fontSize: 12 }}>
              نوع الحساب
            </dt>
            <dd style={{ margin: 0 }}>{roleLabel}</dd>
          </div>
        </dl>
        <p className="muted" style={{ marginTop: 22, fontSize: 12 }}>
          تعديل الاسم أو البريد الإلكتروني غير متاح من هنا بعد. راسل إدارة المنصة إن احتجت تغييره.
        </p>
        <div style={{ display: 'flex', gap: 10, marginTop: 18, flexWrap: 'wrap' }}>
          {user.role === 'patient' && (
            <Link href="/my-appointments" className="btn btn-outline">
              مواعيدي
            </Link>
          )}
          <Button variant="outline" onClick={logout}>
            <LogOut size={16} /> تسجيل الخروج
          </Button>
        </div>
      </section>
    </div>
  );
}

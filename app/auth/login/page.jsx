import { CalendarDays } from "lucide-react";
import { redirect } from "next/navigation";
import { getServices } from "../../../lib/context.mjs";
import { safeReturn } from "../../../lib/tickets.mjs";
import LoginForm from "./LoginForm";
import "./login.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "成员登录 · 会务台" };

export default async function Login({ searchParams }) {
  const next = safeReturn((await searchParams)?.next);
  if (getServices().wecom) redirect("/auth/start?next=" + encodeURIComponent(next));
  return (
    <main className="login-shell">
      <section className="login-panel" aria-labelledby="login-title">
        <div className="brand">
          <span className="mark"><CalendarDays size={19} aria-hidden="true" /></span>会务台
        </div>
        <h1 id="login-title">成员登录</h1>
        <p>使用管理员为你开通的邮箱账号，查看会议室或处理预约。</p>
        <LoginForm next={next} />
      </section>
    </main>
  );
}

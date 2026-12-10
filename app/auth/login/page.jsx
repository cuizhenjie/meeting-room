import { ChevronRight, UserRound } from "lucide-react";
import Mark, { PRODUCT_NAME, ProductName } from "../../../components/Mark";
import { getServices } from "../../../lib/context.mjs";
import { safeReturn } from "../../../lib/tickets.mjs";
import LoginForm from "./LoginForm";
import "./login.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "成员登录 · " + PRODUCT_NAME };

export default async function Login({ searchParams }) {
  const next = safeReturn((await searchParams)?.next);
  const { wecom } = getServices();
  return (
    <main className="login-shell">
      <section className="login-panel" aria-labelledby="login-title">
        <div className="brand">
          <Mark size={32} />
          <ProductName />
        </div>
        <h1 id="login-title">成员登录</h1>
        {wecom ? (
          <>
            <p>使用已登记的企业微信身份进入{PRODUCT_NAME}。</p>
            <a className="primary btn wecom-login" href={"/auth/start?next=" + encodeURIComponent(next)}>企业微信登录</a>
          </>
        ) : (
          <>
            <p>使用管理员为你开通的邮箱账号，查看会议室或处理预约。</p>
            <LoginForm next={next} />
          </>
        )}
        <a className="guest-cell" href="/guest">
          <span className="guest-avatar"><UserRound size={20} aria-hidden="true" /></span>
          <span><strong>访客预约</strong><small>填写预约人信息即可申请会议室</small></span>
          <ChevronRight size={17} aria-hidden="true" />
        </a>
      </section>
    </main>
  );
}

"use client";

import { useState } from "react";

export default function LoginForm({ next }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    const values = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/auth/password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: values.get("email"), password: values.get("password"), next }),
      });
      const result = await response.json();
      if (!response.ok) {
        setError(result.error || "登录失败，请稍后重试");
        setBusy(false);
        return;
      }
      window.location.assign(result.next);
    } catch {
      setError("暂时无法连接，请重试");
      setBusy(false);
    }
  }

  return (
    <form action="/auth/password" method="post" onSubmit={submit}>
      <label htmlFor="email">邮箱</label>
      <input id="email" name="email" type="email" autoComplete="username" maxLength={320} required />
      <label htmlFor="password">密码</label>
      <input id="password" name="password" type="password" autoComplete="current-password" maxLength={4096} required />
      {error && <p className="login-error" role="alert">{error}</p>}
      <button type="submit" className="primary" disabled={busy}>{busy ? "正在登录…" : "登录"}</button>
    </form>
  );
}
